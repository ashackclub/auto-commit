// The commit engine.
//
// A "save" is a cluster of file changes whose mtimes sit within saveGapSeconds
// of each other. Pending saves accumulate; when the cadence is met we release
// them as individual commits, each stamped with its own real edit time. That is
// how a Mac that was offline for 3 changes releases them later while GitHub
// still shows the time each edit was made.
import path from 'node:path'
import { stat, readdir, readFile } from 'node:fs/promises'
import * as G from './git.js'
import { pushEvent } from './notify.js'
import {
  baseTitle,
  uniqueTitle,
  bulkTitle,
  fmtDateTime,
  commitInfo,
  commitBody,
  initialInfo,
  londonIso,
  ukParts,
  repoName
} from './format.js'
import { logActivity } from './db.js'

// ---- clustering -------------------------------------------------------------

// files: [{path, mtimeMs}] -> [{time, paths}] where time = latest mtime in group
export function clusterByMtime(files, gapSeconds) {
  const gapMs = gapSeconds * 1000
  const sorted = [...files].sort((a, b) => a.mtimeMs - b.mtimeMs)
  const out = []
  for (const f of sorted) {
    const last = out[out.length - 1]
    if (!last || f.mtimeMs - last.time > gapMs) {
      out.push({ time: f.mtimeMs, paths: [f.path] })
    } else {
      last.paths.push(f.path)
      if (f.mtimeMs > last.time) last.time = f.mtimeMs
    }
  }
  return out
}

// ---- decisions --------------------------------------------------------------

export function shouldRelease({ pending, cfg, now, lastChangeAt, manual = false }) {
  if (manual) return { release: true, why: 'manual' }
  if (pending.length === 0) return { release: false }
  if (cfg.cadenceMode === 'quiet') {
    const idle = now - lastChangeAt
    if (idle >= cfg.quietSeconds * 1000) return { release: true, why: 'quiet period' }
    return { release: false }
  }
  if (pending.length >= cfg.cadence) return { release: true, why: `${pending.length} saves (cadence ${cfg.cadence})` }
  const oldest = Math.min(...pending.map((p) => p.time))
  if (now - oldest >= cfg.flushAfterMinutes * 60000) {
    return { release: true, why: `oldest save older than ${cfg.flushAfterMinutes}m` }
  }
  return { release: false }
}

// Offline catch-up: pending saves spanning `spanMinutes` (default 240) collapse
// into ONE bulk entry whose body can name the offline window. Short windows and
// single saves pass through untouched.
export function collapseForBulk(entries, spanMinutes) {
  const spanMs = (spanMinutes || 240) * 60000
  if (entries.length <= 1 || entries[entries.length - 1].time - entries[0].time < spanMs) {
    return entries
  }
  const first = entries[0]
  const lastEntry = entries[entries.length - 1]
  return [
    {
      kind: 'bulk',
      time: lastEntry.time,
      paths: [...new Set(entries.flatMap((e) => e.paths))],
      deletePaths: entries.filter((e) => e.kind === 'delete').flatMap((e) => e.paths),
      window: `${fmtDateTime(first.time)} to ${fmtDateTime(lastEntry.time)}`
    }
  ]
}

// ---- mirror scanning --------------------------------------------------------

export async function scanMirror(incomingDir) {
  // Returns {people: [{name, folders: [{name, fileCount, mtimeMs, files:[...]}]}]}
  const people = []
  let entries
  try {
    entries = await readdir(incomingDir, { withFileTypes: true })
  } catch {
    return { people }
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue
    const personDir = path.join(incomingDir, e.name)
    const folders = []
    let sub
    try {
      sub = await readdir(personDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const s of sub) {
      if (!s.isDirectory() || s.name.startsWith('.')) continue
      const info = await walk(path.join(personDir, s.name))
      folders.push({ name: s.name, ...info })
    }
    folders.sort((a, b) => a.name.localeCompare(b.name))
    people.push({ name: e.name, folders, fileCount: folders.reduce((n, f) => n + f.fileCount, 0) })
  }
  people.sort((a, b) => a.name.localeCompare(b.name))
  return { people }
}

async function walk(dir) {
  let fileCount = 0
  let newest = 0
  const files = []
  async function rec(d, prefix) {
    let ents
    try {
      ents = await readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name === '.git') continue
        await rec(path.join(d, e.name), rel)
      } else {
        if (e.name === '.DS_Store' || e.name.startsWith('~$')) continue
        let st
        try {
          st = await stat(path.join(d, e.name))
        } catch {
          continue
        }
        fileCount++
        files.push({ path: rel, mtimeMs: st.mtimeMs })
        if (st.mtimeMs > newest) newest = st.mtimeMs
      }
    }
  }
  await rec(dir, '')
  return { fileCount, newest, files }
}

// ---- per-folder tick --------------------------------------------------------

// Returns {pending, released: [...], error}
export async function tickFolder({ db, cfg, folder, now = Date.now(), manual = false }) {
  const worktree = path.join(cfg.dataDir, 'incoming', folder.person, folder.folder)
  const gitdir = folder.gitdir
  const result = { pending: [], released: [], error: null, status: folder.status }

  if (folder.status === 'paused') return result

  let statusRows
  try {
    statusRows = await G.status(gitdir, worktree)
  } catch (e) {
    result.error = e.message
    return result
  }

  const changed = []
  const deletedPaths = []
  for (const row of statusRows) {
    if (row.code.includes('D')) deletedPaths.push(row.path)
    else changed.push(row.path)
  }

  // mtime for each changed file; skip files still settling (may be mid-sync)
  const withMtime = []
  for (const rel of changed) {
    let st
    try {
      st = await stat(path.join(worktree, rel))
    } catch {
      continue
    }
    if (now - st.mtimeMs < cfg.settleSeconds * 1000) continue
    withMtime.push({ path: rel, mtimeMs: st.mtimeMs })
  }

  const clusters = clusterByMtime(withMtime, cfg.saveGapSeconds)

  // Deletions have no mtime; we date them when first observed.
  const pendingDeletions = []
  for (const p of deletedPaths) {
    let row = db
      .prepare('SELECT id, observed_at FROM deletions WHERE folder_id = ? AND path = ?')
      .get(folder.id, p)
    if (!row) {
      db.prepare('INSERT INTO deletions (folder_id, path, observed_at) VALUES (?, ?, ?)').run(
        folder.id,
        p,
        now
      )
      row = { observed_at: now }
    }
    pendingDeletions.push({ path: p, time: row.observed_at })
  }
  // drop deletion records for paths that came back
  cleanupDeletions(db, folder.id, new Set(deletedPaths))

  // Build the pending timeline: edit clusters + deletion groups.
  let entries = []
  for (const c of clusters) {
    entries.push({ kind: 'edit', time: c.time, paths: c.paths })
  }
  const delByTime = new Map()
  for (const d of pendingDeletions) {
    if (!delByTime.has(d.time)) delByTime.set(d.time, [])
    delByTime.get(d.time).push(d.path)
  }
  for (const [time, paths] of delByTime) {
    entries.push({ kind: 'delete', time, paths })
  }
  entries.sort((a, b) => a.time - b.time)

  // Clamp so history never goes backwards relative to the last commit.
  const floor = folder.last_commit_at ? folder.last_commit_at + 60000 : 0
  for (const e of entries) {
    if (floor && e.time < floor) e.time = floor
  }
  entries.sort((a, b) => a.time - b.time)

  result.pending = entries

  const lastChangeAt = entries.length ? Math.max(...entries.map((e) => e.time)) : folder.last_commit_at || now
  const decision = shouldRelease({ pending: entries, cfg, now, lastChangeAt, manual })
  if (!decision.release) return result

  // Offline catch-up: when the pending window spans hours (the Mac was away),
  // collapse every save into ONE Bulk Commit whose body names the window.
  entries = collapseForBulk(entries, cfg.bulkSpanMinutes)

  // Release each pending save as its own backdated commit.
  const subjects = await G.recentSubjects(gitdir, worktree)
  const seenTitles = new Set(subjects)
  const hostingTxt = await readHostingTxt(worktree)
  for (const e of entries) {
    try {
      await G.addAll(gitdir, worktree, e.paths)
      if (!(await G.hasStagedChanges(gitdir, worktree))) {
        await G.resetWorktree(gitdir, worktree)
        continue
      }
      const info = e.kind === 'delete'
        ? commitInfo(e.paths.map((p) => ({ name: path.basename(p), kind: 'deleted' })))
        : await describeChanges(gitdir, worktree, e.paths)
      let title
      if (e.kind === 'bulk') {
        // Bulk Commit - 03/12/2026 (+ (2) if that day already has one)
        title = bulkTitle(e.time)
        let n = 2
        while (seenTitles.has(title)) {
          title = `${bulkTitle(e.time)} (${n})`
          n++
        }
      } else {
        title = uniqueTitle(e.time, [...seenTitles])
      }
      seenTitles.add(title)
      const body = commitBody(
        cfg.commitBodyPrefix,
        e.kind === 'bulk' ? `Bulk catch-up after being offline: ${e.window}. ${info}` : info
      )
      const iso = londonIso(e.time)
      const sha = await G.commitBackdated(gitdir, worktree, {
        title,
        body,
        epochMs: e.time,
        authorName: cfg.authorName,
        authorEmail: cfg.authorEmail,
        isoDate: iso
      })
      const info2 = ukParts(e.time)
      db.prepare(
        `INSERT OR IGNORE INTO commits (folder_id, sha, title, body, commit_time, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(folder.id, sha, title, body, e.time, now)
      result.released.push({ sha, title, body, time: e.time, info: `${info2.hour}:${info2.minute}` })
      logActivity(db, {
        level: 'info',
        message: `Committed "${title}" to ${folder.repo}`,
        person: folder.person,
        folder: folder.folder
      })
      // tell as-hosting (Auto-Commits tab + hosting.txt auto-create + auto-deploy)
      pushEvent(
        cfg,
        {
          repo: folder.repo,
          kind: 'commit',
          sha,
          title,
          body,
          person: folder.person,
          folder: folder.folder,
          files: e.paths,
          committedAt: e.time,
          hostingTxt
        },
        db
      )
      const gone = e.kind === 'delete' ? e.paths : e.deletePaths || []
      for (const p of gone) {
        db.prepare('DELETE FROM deletions WHERE folder_id = ? AND path = ?').run(folder.id, p)
      }
    } catch (err) {
      await G.resetWorktree(gitdir, worktree).catch(() => {})
      result.error = err.message
      logActivity(db, {
        level: 'error',
        message: `Commit failed for ${folder.repo}: ${err.message}`,
        person: folder.person,
        folder: folder.folder
      })
      break
    }
  }

  // Push whatever we have (including commits from earlier failed pushes).
  try {
    const unpushed = await G.unpushedCount(gitdir, worktree)
    if (unpushed > 0) {
      await G.push(gitdir, worktree)
      db.prepare('UPDATE commits SET pushed = 1 WHERE folder_id = ?').run(folder.id)
    }
    if (folder.status === 'conflict') {
      db.prepare("UPDATE folders SET status = 'tracked', updated_at = ? WHERE id = ?").run(now, folder.id)
      result.status = 'tracked'
    }
  } catch (err) {
    result.error = `push failed: ${err.message}`
    logActivity(db, {
      level: 'error',
      message: `Push failed for ${folder.repo}: ${err.message}`,
      person: folder.person,
      folder: folder.folder
    })
  }

  // refresh last-commit bookkeeping
  const last = db
    .prepare('SELECT sha, title, commit_time FROM commits WHERE folder_id = ? ORDER BY commit_time DESC, id DESC LIMIT 1')
    .get(folder.id)
  if (last && result.released.length) {
    db.prepare('UPDATE folders SET last_commit_sha = ?, last_commit_at = ?, last_commit_title = ?, updated_at = ? WHERE id = ?')
      .run(last.sha, last.commit_time, last.title, now, folder.id)
  }

  return result
}

function cleanupDeletions(db, folderId, stillDeleted) {
  const rows = db.prepare('SELECT path FROM deletions WHERE folder_id = ?').all(folderId)
  for (const r of rows) {
    if (!stillDeleted.has(r.path)) {
      db.prepare('DELETE FROM deletions WHERE folder_id = ? AND path = ?').run(folderId, r.path)
    }
  }
}

// Raw contents of the folder's hosting.txt (the site auto-create hint), if any.
async function readHostingTxt(worktree) {
  try {
    const t = await readFile(path.join(worktree, 'hosting.txt'), 'utf8')
    return t.length <= 20000 ? t : null
  } catch {
    return null
  }
}

// Describe what changed in an edit save: counts + names by kind.
async function describeChanges(gitdir, worktree, paths) {
  // -z again: porcelain quotes spaced paths, which would garble the body
  const out = await G.git(gitdir, worktree, ['status', '--porcelain=v1', '-z', '-uall', '--', ...paths])
  const entries = []
  for (const line of out.split('\0').filter(Boolean)) {
    const code = line.slice(0, 2)
    const p = line.slice(3)
    const name = path.basename(p)
    if (code.includes('D')) entries.push({ name, kind: 'deleted' })
    else if (code.includes('?') || code.includes('A')) entries.push({ name, kind: 'added' })
    else entries.push({ name, kind: 'modified' })
  }
  return commitInfo(entries)
}

// ---- repo creation ----------------------------------------------------------

export async function createAndTrack({ db, cfg, folder, repoOverride, now = Date.now() }) {
  // an admin may propose a different repo name (dashboard or as-hosting tab)
  const repo =
    repoOverride && /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/.test(repoOverride)
      ? repoOverride
      : repoName(folder.person, folder.folder)
  const gitdir = path.join(cfg.dataDir, 'repos', `${repo}.git`)
  const worktree = path.join(cfg.dataDir, 'incoming', folder.person, folder.folder)

  // 1. create the repo on GitHub
  const { createGithubRepo } = await import('./github.js')
  await createGithubRepo(cfg, repo, `Auto-tracked from User Profiles!/${folder.person}/${folder.folder} by AS Hack Club's Auto-Commit.`)

  // 2. local bare repo + excludes file
  const excludesPath = path.join(cfg.dataDir, 'git-excludes')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  mkdirSync(path.dirname(excludesPath), { recursive: true })
  const { excludesFileContents } = await import('./format.js')
  writeFileSync(excludesPath, excludesFileContents())
  await G.initBare(gitdir, worktree, excludesPath)
  await G.setRemote(gitdir, G.repoUrl(cfg.github.org, repo, cfg.githubToken || cfg.github.token))

  // 3. initial snapshot commit, dated now (creation event)
  const { scanFolderFiles } = await import('./scanfiles.js')
  const files = await scanFolderFiles(worktree)
  await G.addAll(gitdir, worktree)
  let sha = null
  if (await G.hasStagedChanges(gitdir, worktree)) {
    const title = baseTitle(now)
    const body = commitBody(cfg.commitBodyPrefix, initialInfo(files.length))
    sha = await G.commitBackdated(gitdir, worktree, {
      title,
      body,
      epochMs: now,
      authorName: cfg.authorName,
      authorEmail: cfg.authorEmail,
      isoDate: londonIso(now)
    })
    await G.push(gitdir, worktree)
  } else {
    // empty folder: still need a first commit so upstream exists
    const { writeFileSync } = await import('node:fs')
    const seed = path.join(gitdir, 'SEED')
    writeFileSync(seed, '')
    await G.git(gitdir, worktree, ['hash-object', '-w', seed]).catch(() => {})
    await G.git(gitdir, worktree, ['commit', '--allow-empty', '-m', baseTitle(now), '-m', commitBody(cfg.commitBodyPrefix, initialInfo(0))], {
      env: {
        GIT_AUTHOR_NAME: cfg.authorName,
        GIT_AUTHOR_EMAIL: cfg.authorEmail,
        GIT_AUTHOR_DATE: londonIso(now),
        GIT_COMMITTER_NAME: cfg.authorName,
        GIT_COMMITTER_EMAIL: cfg.authorEmail,
        GIT_COMMITTER_DATE: londonIso(now)
      }
    })
    sha = (await G.git(gitdir, worktree, ['rev-parse', 'HEAD'])).trim()
    await G.push(gitdir, worktree)
  }

  db.prepare(
    `UPDATE folders SET status = 'tracked', repo = ?, gitdir = ?, last_commit_sha = ?,
     last_commit_at = ?, last_commit_title = ?, updated_at = ? WHERE id = ?`
  ).run(repo, gitdir, sha, now, baseTitle(now), now, folder.id)

  logActivity(db, {
    level: 'info',
    message: `Created repo ${cfg.github.org}/${repo} and started tracking`,
    person: folder.person,
    folder: folder.folder
  })

  // let as-hosting know this repo is ours even before its first change
  pushEvent(
    cfg,
    {
      repo,
      kind: 'tracked',
      sha,
      title: baseTitle(now),
      body: commitBody(cfg.commitBodyPrefix, initialInfo(files.length)),
      person: folder.person,
      folder: folder.folder,
      files: [],
      committedAt: now,
      hostingTxt: await readHostingTxt(worktree)
    },
    db
  )

  return { repo, gitdir, sha }
}
