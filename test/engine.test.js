// Integration: bare repo + work-tree + backdated commits.
// Proves the core promise: a commit released now is dated when the edit was made.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, utimes, readFile, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import os from 'node:os'
import * as G from '../server/git.js'
import { clusterByMtime, tickFolder, createAndTrack, collapseForBulk } from '../server/engine.js'
import { openDb } from '../server/db.js'

const pexec = promisify(execFile)

let root, worktree, gitdir, db, cfg

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'autocommit-'))
  worktree = path.join(root, 'incoming', 'Fiona B', 'Test Project')
  gitdir = path.join(root, 'repos', 'fiona-b-test-project.git')
  await mkdir(worktree, { recursive: true })
  await mkdir(path.dirname(gitdir), { recursive: true })

  db = openDb(root)
  cfg = {
    dataDir: root,
    github: { org: 'ashackclub', token: '' },
    githubToken: '',
    cadenceMode: 'saves',
    cadence: 2,
    saveGapSeconds: 30,
    flushAfterMinutes: 10,
    quietSeconds: 60,
    settleSeconds: 0,
    commitBodyPrefix: "Auto-Commited by AS Hack Club's Auto-Commit software.",
    repoVisibility: 'public',
    authorName: 'AS Hack Club Auto-Commit',
    authorEmail: 'autocommit@ashack.club',
    timeZone: 'Europe/London'
  }

  const excludes = path.join(root, 'git-excludes')
  await writeFile(excludes, '.git\n.DS_Store\n~$*\n')
  await G.initBare(gitdir, worktree, excludes)

  db.prepare(
    `INSERT INTO folders (person, folder, status, gitdir, created_at, updated_at)
     VALUES ('Fiona B', 'Test Project', 'tracked', ?, ?, ?)`
  ).run(gitdir, Date.now(), Date.now())
})

after(async () => {
  await rm(root, { recursive: true, force: true }).catch(() => {})
})

function folderRow() {
  return db.prepare('SELECT * FROM folders WHERE person = ? AND folder = ?').get('Fiona B', 'Test Project')
}

test('a backdated commit shows the edit time, not the release time', async () => {
  // Simulate: edit made yesterday at 14:32, released now.
  const editMs = Date.now() - 26 * 3600000 // ~yesterday
  const p = path.join(worktree, 'index.html')
  await writeFile(p, '<h1>hello</h1>')
  await utimes(p, new Date(editMs), new Date(editMs))

  const res = await tickFolder({ db, cfg, folder: folderRow(), now: Date.now(), manual: true })
  assert.equal(res.error, null)
  assert.equal(res.released.length, 1)

  // git must record the edit time in BOTH author and committer dates
  const { stdout } = await pexec('git', [
    '--git-dir=' + gitdir, '--work-tree=' + worktree,
    'log', '--format=%at|%ct|%s', '-1'
  ])
  const [authorAt, committerAt, subject] = stdout.trim().split('|')
  const expected = Math.floor(editMs / 1000)
  assert.ok(Math.abs(+authorAt - expected) <= 2, `author date ${authorAt} should be ~${expected}`)
  assert.ok(Math.abs(+committerAt - expected) <= 2, `committer date ${committerAt} should be ~${expected}`)

  // title carries the UK-formatted edit time
  const d = new Date(editMs)
  const p2 = (n) => String(n).padStart(2, '0')
  const want = `${p2(d.getHours())}:${p2(d.getMinutes())} - ${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`
  assert.equal(subject, want)

  // body has the required prefix
  const body = await pexec('git', ['--git-dir=' + gitdir, '--work-tree=' + worktree, 'log', '--format=%b', '-1'])
  assert.match(body.stdout.trim(), /^Auto-Commited by AS Hack Club's Auto-Commit software\./)
})

test('offline catch-up releases 3 edits as 3 commits at their own times', async () => {
  const base = Date.now() - 3 * 3600000
  const times = [base, base + 15 * 60000, base + 38 * 60000]
  const names = ['one.html', 'two.html', 'three.html']
  for (let i = 0; i < 3; i++) {
    const p = path.join(worktree, names[i])
    await writeFile(p, `content ${i}`)
    await utimes(p, new Date(times[i]), new Date(times[i]))
  }

  const res = await tickFolder({ db, cfg, folder: folderRow(), now: Date.now(), manual: true })
  assert.equal(res.error, null)
  assert.equal(res.released.length, 3, `expected 3 commits, got ${res.released.length}`)

  const { stdout } = await pexec('git', [
    '--git-dir=' + gitdir, '--work-tree=' + worktree,
    'log', '--format=%at %s', '--reverse'
  ])
  const lines = stdout.trim().split('\n').filter(Boolean)
  const last3 = lines.slice(-3)
  // chronological order, each stamped with its own edit time
  for (let i = 0; i < 3; i++) {
    const at = parseInt(last3[i].split(' ')[0], 10)
    assert.ok(Math.abs(at - Math.floor(times[i] / 1000)) <= 2, `commit ${i} at ${at} vs edit ${Math.floor(times[i] / 1000)}`)
  }
})

test('same-minute edits get the (2) title suffix', async () => {
  // snap to :10 of a fixed minute so both edits land in the same clock minute
  const base = Math.floor((Date.now() - 2 * 3600000) / 60000) * 60000 + 10000
  const a = path.join(worktree, 'same1.txt')
  const b = path.join(worktree, 'same2.txt')
  await writeFile(a, '1')
  await writeFile(b, '2')
  // 40s apart (>saveGap, so two saves) but within the same clock minute
  await utimes(a, new Date(base), new Date(base))
  await utimes(b, new Date(base + 40000), new Date(base + 40000))

  const res = await tickFolder({ db, cfg, folder: folderRow(), now: Date.now(), manual: true })
  assert.equal(res.error, null)
  const titles = res.released.map((r) => r.title)
  assert.equal(titles.length, 2)
  assert.match(titles[0], /^\d{2}:\d{2} - \d{2}\/\d{2}\/\d{4}$/)
  assert.match(titles[1], /^\d{2}:\d{2} \(\d+\) - \d{2}\/\d{2}\/\d{4}$/)
})

test('a deletion is recorded as a delete commit', async () => {
  const doomed = path.join(worktree, 'doomed.txt')
  await writeFile(doomed, 'bye')
  const old = Date.now() - 60000
  await utimes(doomed, new Date(old), new Date(old))
  // first tick commits it as an edit (manual), so there is something to delete
  await tickFolder({ db, cfg, folder: folderRow(), now: Date.now(), manual: true })
  // now delete it
  await rm(doomed)
  const res = await tickFolder({ db, cfg, folder: folderRow(), now: Date.now(), manual: true })
  assert.equal(res.error, null)
  const dels = res.released.filter((r) => /deleted/.test(r.body))
  assert.ok(dels.length >= 1, `expected a delete commit, released: ${JSON.stringify(res.released)}`)
})

test('cadence keeps a lone save pending', async () => {
  const p = path.join(worktree, 'lone.txt')
  await writeFile(p, 'x')
  const old = Date.now() - 120000
  await utimes(p, new Date(old), new Date(old))
  const res = await tickFolder({ db, cfg, folder: folderRow(), now: Date.now() })
  assert.equal(res.error, null)
  assert.equal(res.released.length, 0, 'lone save must stay pending below cadence')
  assert.equal(res.pending.length, 1)
  // and the second save trips the cadence -> both release
  const p2 = path.join(worktree, 'lone2.txt')
  await writeFile(p2, 'y')
  await utimes(p2, new Date(old + 120000), new Date(old + 120000))
  const res2 = await tickFolder({ db, cfg, folder: folderRow(), now: Date.now() })
  assert.equal(res2.released.length, 2)
})

test('files with spaces and unicode in their names are committed', async () => {
  // regression: porcelain v1 QUOTES such paths ("my file.txt"), which used to
  // make stat() miss and the file silently never commit
  const spaced = path.join(worktree, 'New Text Document.txt')
  const uni = path.join(worktree, '皇帝.jpg')
  await writeFile(spaced, 'spaced name content')
  await writeFile(uni, 'unicode name content')
  const old = Date.now() - 180000
  await utimes(spaced, new Date(old), new Date(old))
  await utimes(uni, new Date(old), new Date(old))

  const res = await tickFolder({ db, cfg, folder: folderRow(), now: Date.now(), manual: true })
  assert.equal(res.error, null)
  assert.equal(res.released.length, 1, `expected 1 commit, got ${res.released.length}`)
  assert.match(res.released[0].body, /New Text Document\.txt/)
  assert.match(res.released[0].body, /皇帝\.jpg/)

  // both files are actually clean in git afterwards
  const rows = await G.status(gitdir, worktree)
  assert.deepEqual(rows, [], `expected clean worktree, got ${JSON.stringify(rows)}`)
})

test('collapseForBulk leaves short windows and single saves alone', () => {
  const short = [
    { kind: 'edit', time: 1000, paths: ['a.txt'] },
    { kind: 'edit', time: 2000, paths: ['b.txt'] }
  ]
  assert.equal(collapseForBulk(short, 240), short)
  const single = [{ kind: 'edit', time: 1000, paths: ['a.txt'] }]
  assert.equal(collapseForBulk(single, 240), single)
})

test('collapseForBulk merges a long offline window into one bulk entry', () => {
  const hour = 3600000
  const t0 = Date.parse('2026-12-03T09:15:00Z')
  const entries = [
    { kind: 'edit', time: t0, paths: ['a.txt'] },
    { kind: 'edit', time: t0 + hour, paths: ['b.txt', 'a.txt'] },
    { kind: 'delete', time: t0 + 6 * hour, paths: ['old.txt'] }
  ]
  const out = collapseForBulk(entries, 240)
  assert.equal(out.length, 1)
  assert.equal(out[0].kind, 'bulk')
  assert.equal(out[0].time, t0 + 6 * hour, 'bulk is dated at the last edit')
  assert.deepEqual([...out[0].paths].sort(), ['a.txt', 'b.txt', 'old.txt'])
  assert.deepEqual(out[0].deletePaths, ['old.txt'])
  // window describes date+time -> date+time (DD/MM/YYYY HH:MM)
  assert.match(out[0].window, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2} to \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/)
  assert.match(out[0].window, / to /)
})
