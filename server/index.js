// AS Hack Club Auto-Commit — nest brain.
// Scans the mirror, tracks proposals, runs the commit engine, serves the dashboard.
import { createServer } from 'node:http'
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { loadConfig } from './config.js'
import { openDb, logActivity, recentActivity } from './db.js'
import { scanMirror, tickFolder, createAndTrack } from './engine.js'
import { buildRouter } from './web.js'

const cfg = loadConfig()
const db = openDb(cfg.dataDir)
await mkdir(path.join(cfg.dataDir, 'incoming'), { recursive: true })
await mkdir(path.join(cfg.dataDir, 'repos'), { recursive: true })

const state = {
  lastScan: 0,
  lastScanError: null,
  agentLastSeen: 0,
  scanning: false
}

// ---- proposals: mirror -> people/folders rows -------------------------------

async function syncProposals() {
  const { people } = await scanMirror(path.join(cfg.dataDir, 'incoming'))
  const now = Date.now()
  for (const p of people) {
    db.prepare(
      `INSERT INTO people (name, first_seen, last_seen) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen`
    ).run(p.name, now, now)
    for (const f of p.folders) {
      db.prepare(
        `INSERT INTO folders (person, folder, status, created_at, updated_at)
         VALUES (?, ?, 'new', ?, ?)
         ON CONFLICT(person, folder) DO UPDATE SET updated_at = excluded.updated_at`
      ).run(p.name, f.name, now, now)
    }
    // folder deleted upstream? mark, don't drop history
    const rows = db.prepare('SELECT id, folder, status FROM folders WHERE person = ?').all(p.name)
    const live = new Set(p.folders.map((f) => f.name))
    for (const r of rows) {
      if (!live.has(r.folder) && r.status !== 'gone') {
        db.prepare("UPDATE folders SET status = 'gone', updated_at = ? WHERE id = ?").run(now, r.id)
        logActivity(db, {
          level: 'warn',
          message: `Folder ${p.name}/${r.folder} disappeared from OneDrive`,
          person: p.name,
          folder: r.folder
        })
      } else if (live.has(r.folder) && r.status === 'gone') {
        db.prepare("UPDATE folders SET status = 'new', updated_at = ? WHERE id = ?").run(now, r.id)
      }
    }
  }
  // person removed upstream?
  const prows = db.prepare('SELECT name FROM people').all()
  const livePeople = new Set(people.map((p) => p.name))
  for (const r of prows) {
    if (!livePeople.has(r.name)) {
      db.prepare('UPDATE people SET last_seen = ? WHERE name = ?').run(0, r.name)
    }
  }
  state.lastScan = now
}

async function readHeartbeat() {
  try {
    const st = await stat(path.join(cfg.dataDir, 'heartbeat'))
    state.agentLastSeen = (await readFile(path.join(cfg.dataDir, 'heartbeat'), 'utf8')).trim() * 1000 || st.mtimeMs
  } catch {
    state.agentLastSeen = 0
  }
}

// ---- main loop --------------------------------------------------------------

async function runTick({ manualFolderId = null, manualAll = false } = {}) {
  if (state.scanning) {
    // scheduled ticks just skip (the next one in 10s will catch up), but a
    // manual "Commit now" must never silently no-op - wait for the in-flight
    // tick, then run.
    if (manualFolderId == null && !manualAll) return
    while (state.scanning) await new Promise((r) => setTimeout(r, 50))
  }
  state.scanning = true
  try {
    await syncProposals()
    await readHeartbeat()
    const folders = db.prepare("SELECT * FROM folders WHERE status IN ('tracked','paused','conflict')").all()
    for (const f of folders) {
      if (f.status === 'conflict') continue // needs human attention
      await tickFolder({ db, cfg, folder: f, manual: manualAll || manualFolderId === f.id })
    }
  } catch (e) {
    state.lastScanError = e.message
    logActivity(db, { level: 'error', message: `Tick failed: ${e.message}` })
  } finally {
    state.scanning = false
  }
}

// ---- HTTP ------------------------------------------------------------------

const router = buildRouter({ cfg, db, state, runTick, createAndTrack })
const server = createServer(async (req, res) => {
  try {
    await router(req, res)
    // routes write their own responses; only 404 if nothing was sent
    if (!res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('not found')
    }
  } catch (e) {
    console.error(e)
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      res.end('internal error')
    } else {
      res.destroy()
    }
  }
})

server.listen(cfg.port, cfg.host, () => {
  console.log(`auto-commit dashboard on http://${cfg.host}:${cfg.port}`)
  logActivity(db, { level: 'info', message: 'Service started' })
})

// first scan immediately, then every 10s
await runTick()
setInterval(() => runTick().catch((e) => console.error(e)), 10000)

// graceful shutdown
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 2000)
  })
}
