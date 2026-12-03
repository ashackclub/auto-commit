import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  baseTitle,
  uniqueTitle,
  commitInfo,
  commitBody,
  londonIso,
  repoName
} from '../server/format.js'
import { clusterByMtime, shouldRelease } from '../server/engine.js'

// ---- clustering: the heart of offline catch-up ------------------------------

test('clusterByMtime groups changes within the gap', () => {
  const files = [
    { path: 'a.html', mtimeMs: 1000000 },
    { path: 'b.html', mtimeMs: 1010000 }, // +10s -> same save
    { path: 'c.html', mtimeMs: 1090000 } // +90s -> new save
  ]
  const out = clusterByMtime(files, 30)
  assert.equal(out.length, 2)
  assert.deepEqual(out[0].paths, ['a.html', 'b.html'])
  assert.deepEqual(out[1].paths, ['c.html'])
})

test('clusterByMtime takes the latest mtime as the save time', () => {
  const out = clusterByMtime(
    [
      { path: 'a', mtimeMs: 1000000 },
      { path: 'b', mtimeMs: 1015000 }
    ],
    30
  )
  assert.equal(out.length, 1)
  assert.equal(out[0].time, 1015000)
})

test('clusterByMtime splits an offline catch-up into separate saves', () => {
  // 3 changes made hours apart while the Mac was off, all delivered at once
  const base = Date.UTC(2026, 11, 3, 14, 32)
  const files = [
    { path: '1.html', mtimeMs: base },
    { path: '2.html', mtimeMs: base + 15 * 60000 },
    { path: '3.html', mtimeMs: base + 38 * 60000 }
  ]
  const out = clusterByMtime(files, 30)
  assert.equal(out.length, 3)
  assert.deepEqual(out.map((o) => o.time), [base, base + 15 * 60000, base + 38 * 60000])
})

test('clusterByMtime handles empty input', () => {
  assert.deepEqual(clusterByMtime([], 30), [])
})

test('clusterByMtime sorts out-of-order mtimes', () => {
  const out = clusterByMtime(
    [
      { path: 'late', mtimeMs: 3000000 },
      { path: 'early', mtimeMs: 1000000 }
    ],
    30
  )
  assert.equal(out.length, 2)
  assert.equal(out[0].paths[0], 'early')
})

// ---- cadence decisions -----------------------------------------------------

const cfg = {
  cadenceMode: 'saves',
  cadence: 2,
  quietSeconds: 60,
  flushAfterMinutes: 10,
  saveGapSeconds: 30
}

test('shouldRelease: below cadence, not yet', () => {
  const r = shouldRelease({ pending: [{ time: Date.now() }], cfg, now: Date.now(), lastChangeAt: Date.now() })
  assert.equal(r.release, false)
})

test('shouldRelease: at cadence, release', () => {
  const now = Date.now()
  const r = shouldRelease({
    pending: [{ time: now - 1000 }, { time: now }],
    cfg,
    now,
    lastChangeAt: now
  })
  assert.equal(r.release, true)
  assert.match(r.why, /cadence/)
})

test('shouldRelease: manual always releases', () => {
  const r = shouldRelease({ pending: [{ time: Date.now() }], cfg, now: Date.now(), lastChangeAt: Date.now(), manual: true })
  assert.equal(r.release, true)
  assert.equal(r.why, 'manual')
})

test('shouldRelease: flushes a lone old save', () => {
  const now = Date.now()
  const r = shouldRelease({
    pending: [{ time: now - 11 * 60000 }],
    cfg,
    now,
    lastChangeAt: now - 11 * 60000
  })
  assert.equal(r.release, true)
  assert.match(r.why, /older than/)
})

test('shouldRelease: quiet mode waits, then fires', () => {
  const now = Date.now()
  const qcfg = { ...cfg, cadenceMode: 'quiet' }
  assert.equal(shouldRelease({ pending: [{ time: now - 5000 }], cfg: qcfg, now, lastChangeAt: now - 5000 }).release, false)
  const r = shouldRelease({ pending: [{ time: now - 90000 }], cfg: qcfg, now, lastChangeAt: now - 90000 })
  assert.equal(r.release, true)
  assert.match(r.why, /quiet/)
})

test('shouldRelease: nothing pending never releases', () => {
  assert.equal(shouldRelease({ pending: [], cfg, now: Date.now(), lastChangeAt: Date.now() }).release, false)
})

// ---- titles and dates ------------------------------------------------------

test('baseTitle is 24h time and UK date', () => {
  // 2026-12-03 14:32 London (GMT)
  const ms = Date.UTC(2026, 11, 3, 14, 32)
  assert.equal(baseTitle(ms), '14:32 - 03/12/2026')
})

test('baseTitle handles a duplicate minute with (2) suffix', () => {
  const ms = Date.UTC(2026, 11, 3, 14, 32)
  const existing = ['14:32 - 03/12/2026']
  assert.equal(uniqueTitle(ms, existing), '14:32 (2) - 03/12/2026')
  existing.push('14:32 (2) - 03/12/2026')
  assert.equal(uniqueTitle(ms, existing), '14:32 (3) - 03/12/2026')
})

test('uniqueTitle returns the plain title when unused', () => {
  const ms = Date.UTC(2026, 11, 3, 14, 32)
  assert.equal(uniqueTitle(ms, []), '14:32 - 03/12/2026')
  assert.equal(uniqueTitle(ms, ['09:01 - 01/01/2026']), '14:32 - 03/12/2026')
})

test('baseTitle uses Europe/London wall clock (BST in summer)', () => {
  // 2026-07-03 14:32 BST = 13:32 UTC
  const ms = Date.UTC(2026, 6, 3, 13, 32)
  assert.equal(baseTitle(ms), '14:32 - 03/07/2026')
})

test('londonIso carries the right offset', () => {
  const winter = londonIso(Date.UTC(2026, 11, 3, 14, 32))
  assert.match(winter, /^2026-12-03T14:32:00\+00:00$/)
  const summer = londonIso(Date.UTC(2026, 6, 3, 13, 32))
  assert.match(summer, /^2026-07-03T14:32:00\+01:00$/)
})

// ---- commit body ------------------------------------------------------------

test('commitInfo describes modified + added', () => {
  const info = commitInfo([
    { name: 'index.html', kind: 'modified' },
    { name: 'style.css', kind: 'modified' },
    { name: 'script.js', kind: 'added' }
  ])
  assert.equal(info, '3 files changed (2 modified, 1 added): index.html, style.css, script.js.')
})

test('commitInfo describes a single deletion', () => {
  assert.equal(commitInfo([{ name: 'old.png', kind: 'deleted' }]), '1 file deleted: old.png.')
})

test('commitInfo caps long file lists', () => {
  const entries = Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.html`, kind: 'modified' }))
  const info = commitInfo(entries)
  assert.match(info, /\+4 more\.$/)
  assert.ok(!info.includes('f8.html'))
})

test('commitInfo handles only-added', () => {
  assert.equal(commitInfo([{ name: 'a.txt', kind: 'added' }]), '1 file added: a.txt.')
})

test('commitBody joins prefix and info', () => {
  const body = commitBody("Auto-Commited by AS Hack Club's Auto-Commit software.", '1 file deleted: x.png.')
  assert.equal(body, "Auto-Commited by AS Hack Club's Auto-Commit software. 1 file deleted: x.png.")
})

// ---- repo naming ------------------------------------------------------------

test('repoName dashes spaces and lowercases', () => {
  assert.equal(repoName('Fiona B', 'Personal Art Website'), 'fiona-b-personal-art-website')
  assert.equal(repoName('JACOB - EXAMPLE', 'ALL THE AI CODE'), 'jacob-example-all-the-ai-code')
  assert.equal(repoName("Japheth S", "Japheth's Random Site"), 'japheth-s-japheths-random-site')
})

test('repoName strips odd characters', () => {
  assert.equal(repoName('Felix M', 'index.html'), 'felix-m-index-html')
  assert.ok(!repoName('Zachary W', 'THE backpack').includes('--'))
})
