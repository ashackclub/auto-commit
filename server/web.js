// Dashboard: server-rendered HTML + a little vanilla JS. No build step.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { recentActivity, logActivity, setSetting, getSetting } from './db.js'
import { repoName, baseTitle } from './format.js'

const THEME = `
:root{
  --bg:#0c1016; --panel:#151b24; --line:#262c36; --ink:#f6f2e9; --muted:#8b949e;
  --red:#ec3750; --green:#2ea043; --amber:#d29922; --blue:#58a6ff; --purple:#bc8cff;
  --mono:ui-monospace,SFMono-Regular,Menlo,monospace;
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
a{color:var(--blue);text-decoration:none}
a:hover{text-decoration:underline}
.wrap{max-width:1080px;margin:0 auto;padding:28px 20px 80px}
.kicker{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--red);font-weight:700;margin:0 0 6px}
h1{font-size:30px;margin:0 0 4px;letter-spacing:-.02em}
h2{font-size:17px;margin:34px 0 12px}
.sub{color:var(--muted);margin:0 0 24px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px 18px}
.grid{display:grid;gap:14px}
.people{grid-template-columns:repeat(auto-fill,minmax(230px,1fr))}
.folders{grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.spread{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.mono{font-family:var(--mono);font-size:13px}
.chip{display:inline-block;background:#0b0f14;border:1px solid var(--line);border-radius:6px;padding:3px 8px;font-family:var(--mono);font-size:12.5px;color:#c9d1d9}
.pill{display:inline-block;border-radius:999px;padding:2px 10px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.pill.new{background:rgba(210,153,34,.15);color:var(--amber);border:1px solid rgba(210,153,34,.4)}
.pill.tracked{background:rgba(46,160,67,.15);color:#3fb950;border:1px solid rgba(46,160,67,.4)}
.pill.paused{background:rgba(139,148,158,.15);color:var(--muted);border:1px solid rgba(139,148,158,.4)}
.pill.conflict{background:rgba(236,55,80,.15);color:var(--red);border:1px solid rgba(236,55,80,.4)}
.pill.gone{background:rgba(139,148,158,.1);color:#6e7681;border:1px solid var(--line)}
.btn{display:inline-block;background:var(--red);color:#fff;border:0;border-radius:8px;padding:8px 14px;font-size:13.5px;font-weight:600;cursor:pointer}
.btn:hover{background:#ff4a63;text-decoration:none}
.btn.ghost{background:transparent;border:1px solid var(--line);color:var(--ink)}
.btn.ghost:hover{border-color:var(--muted);background:rgba(255,255,255,.03)}
.btn.sm{padding:5px 10px;font-size:12.5px}
.btn:disabled{opacity:.5;cursor:not-allowed}
input,select{background:#0b0f14;border:1px solid var(--line);border-radius:8px;color:var(--ink);padding:8px 10px;font-size:14px;width:100%}
input:focus,select:focus{outline:none;border-color:var(--red)}
label{display:block;font-size:12.5px;color:var(--muted);margin:14px 0 5px;font-weight:600}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th{text-align:left;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.1em;padding:8px 10px;border-bottom:1px solid var(--line)}
td{padding:9px 10px;border-bottom:1px solid rgba(38,44,54,.6);vertical-align:top}
tr:last-child td{border-bottom:0}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px}
.dot.ok{background:#3fb950}.dot.warn{background:var(--amber)}.dot.bad{background:var(--red)}
.stat{display:flex;gap:26px;flex-wrap:wrap}
.stat div b{display:block;font-size:24px;letter-spacing:-.02em}
.stat div span{color:var(--muted);font-size:12px}
.note{background:rgba(88,166,255,.08);border:1px solid rgba(88,166,255,.3);border-radius:10px;padding:12px 14px;font-size:13.5px;color:#c9d1d9}
.muted{color:var(--muted)}
.small{font-size:12.5px}
.log{max-height:420px;overflow:auto}
.flash{background:rgba(46,160,67,.12);border:1px solid rgba(46,160,67,.4);border-radius:10px;padding:11px 14px;margin-bottom:18px;font-size:13.5px}
.flash.err{background:rgba(236,55,80,.1);border-color:rgba(236,55,80,.4)}
.empty{color:var(--muted);padding:26px;text-align:center;border:1px dashed var(--line);border-radius:12px}
`

const JS = `
async function poll(){
  try{
    const r=await fetch('/api/status'); if(!r.ok) return; const s=await r.json();
    const el=document.getElementById('agent'); if(el){
      el.innerHTML='<span class="dot '+(s.agentAge<60000?'ok':s.agentAge<600000?'warn':'bad')+'"></span>'+
        (s.agentAge? 'Agent seen '+fmtAge(s.agentAge)+' ago' : 'Agent never seen');
    }
    const g=document.getElementById('gh'); if(g){
      g.innerHTML='<span class="dot '+(s.githubOk?'ok':'bad')+'"></span>'+(s.githubOk? 'GitHub connected as '+s.githubLogin : 'GitHub not connected');
    }
    document.querySelectorAll('[data-pending]').forEach(el=>{
      const n=s.pending[el.dataset.pending]; if(n===undefined) return;
      el.textContent = n===0 ? 'up to date' : n+' save'+(n>1?'s':'')+' waiting';
    });
  }catch(e){}
}
function fmtAge(ms){ const s=Math.floor(ms/1000); if(s<60)return s+'s'; const m=Math.floor(s/60); if(m<60)return m+'m'; return Math.floor(m/60)+'h'; }
setInterval(poll,4000); poll();
`

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function layout(title, body, { cfg } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Auto-Commit</title><style>${THEME}</style></head>
<body><div class="wrap">
<div class="spread" style="margin-bottom:26px">
  <div class="row"><a href="/" style="font-weight:800;font-size:16px;color:var(--ink)">.Auto-Commit</a>
  <span class="muted small">AS Hack Club</span></div>
  <div class="row small">
    <span id="agent" class="muted">…</span><span class="muted">·</span>
    <span id="gh" class="muted">…</span><span class="muted">·</span>
    <a href="/activity">Activity</a><a href="/settings">Settings</a>
    <form method="post" action="/logout" style="margin:0"><button class="btn ghost sm">Sign out</button></form>
  </div>
</div>
${body}
</div><script>${JS}</script></body></html>`
}

function loginPage({ error, cfg }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Auto-Commit</title>
<style>${THEME}
body{display:grid;place-items:center;min-height:100vh}
.box{width:min(380px,92vw)}
</style></head><body><div class="box">
<p class="kicker">AS Hack Club</p><h1>Auto-Commit</h1>
<p class="sub">Admin dashboard</p>
${error ? `<div class="flash err">${esc(error)}</div>` : ''}
<form method="post" action="/login">
<label>Password</label><input type="password" name="password" autofocus autocomplete="current-password">
<button class="btn" style="margin-top:16px;width:100%">Sign in</button>
</form></div></body></html>`
}

// ---- routes ----------------------------------------------------------------

export function buildRouter({ cfg, db, state, runTick, createAndTrack }) {
  const sessions = new Map() // token -> expires

  function hashPassword(pw) {
    return scryptSync(pw, 'auto-commit-salt', 32).toString('hex')
  }

  function checkPassword(pw) {
    const expected = getSetting(db, 'password_hash') || (cfg.password ? hashPassword(cfg.password) : '')
    if (!expected) return false
    const a = Buffer.from(expected, 'hex')
    const b = Buffer.from(hashPassword(pw), 'hex')
    return a.length === b.length && timingSafeEqual(a, b)
  }

  function issueSession() {
    const token = randomBytes(32).toString('hex')
    const exp = Date.now() + 7 * 86400000
    sessions.set(token, exp)
    db.prepare('INSERT OR REPLACE INTO sessions (token, expires_at) VALUES (?, ?)').run(token, exp)
    return token
  }

  function authed(req) {
    const cookie = req.headers.cookie || ''
    const m = cookie.match(/(?:^|;\s*)ac_session=([a-f0-9]+)/)
    if (!m) return false
    const exp = sessions.get(m[1])
    if (exp && exp > Date.now()) return true
    const row = db.prepare('SELECT expires_at FROM sessions WHERE token = ?').get(m[1])
    if (row && row.expires_at > Date.now()) {
      sessions.set(m[1], row.expires_at)
      return true
    }
    return false
  }

  async function readRaw(req) {
    const chunks = []
    for await (const c of req) chunks.push(c)
    return Buffer.concat(chunks).toString('utf8')
  }

  async function readBody(req) {
    return Object.fromEntries(new URLSearchParams(await readRaw(req)))
  }

  // shared-secret check for the machine API used by as-hosting
  function keyOk(given) {
    if (!cfg.apiKey || !given) return false
    const a = Buffer.from(String(given))
    const b = Buffer.from(cfg.apiKey)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  function redirect(res, to, headers = {}) {
    res.writeHead(303, { Location: to, ...headers })
    res.end()
  }

  function html(res, content, status = 200) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(content)
  }

  function json(res, data, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }

  // ---- pages ----

  async function overview(req, res, flash) {
    const people = db.prepare('SELECT * FROM people ORDER BY name').all()
    const counts = db.prepare(
      "SELECT status, COUNT(*) n FROM folders GROUP BY status"
    ).all()
    const byStatus = Object.fromEntries(counts.map((c) => [c.status, c.n]))
    const recent = db.prepare(
      `SELECT c.*, f.person, f.folder, f.repo FROM commits c
       JOIN folders f ON f.id = c.folder_id ORDER BY c.created_at DESC, c.id DESC LIMIT 12`
    ).all()
    const pendingCounts = {}
    for (const f of db.prepare("SELECT id FROM folders WHERE status = 'tracked'").all()) {
      pendingCounts[f.id] = 0
    }

    const body = `
${flash ? `<div class="flash ${flash.err ? 'err' : ''}">${esc(flash.msg)}</div>` : ''}
<p class="kicker">Overview</p><h1>User Profiles</h1>
<p class="sub">New folders become repo proposals. Track one and its changes auto-commit to GitHub.</p>

<div class="card" style="margin-bottom:22px">
  <div class="stat">
    <div><b>${people.length}</b><span>people</span></div>
    <div><b>${byStatus.new || 0}</b><span>awaiting approval</span></div>
    <div><b>${byStatus.tracked || 0}</b><span>tracking</span></div>
    <div><b>${byStatus.paused || 0}</b><span>paused</span></div>
    <div><b>${recent.length}</b><span>recent commits</span></div>
  </div>
</div>

<div class="note" style="margin-bottom:22px">
  Commit cadence: <b>${cfg.cadenceMode === 'quiet' ? `quiet period of ${cfg.quietSeconds}s` : `every ${cfg.cadence} saves`}</b>
  · flush after ${cfg.flushAfterMinutes}m · repos are <b>${esc(cfg.repoVisibility)}</b>
  · <a href="/settings">change</a>
</div>

<h2>People</h2>
<div class="grid people">
${people
  .map((p) => {
    const folders = db.prepare('SELECT * FROM folders WHERE person = ? ORDER BY folder').all(p.name)
    const tracked = folders.filter((f) => f.status === 'tracked').length
    const fresh = folders.filter((f) => f.status === 'new').length
    return `<a class="card" href="/p/${encodeURIComponent(p.name)}" style="display:block;color:inherit">
      <div class="spread"><b>${esc(p.name)}</b>
      ${fresh ? `<span class="pill new">${fresh} new</span>` : tracked ? `<span class="pill tracked">${tracked} tracked</span>` : ''}
      </div>
      <div class="muted small" style="margin-top:6px">${folders.length} folder${folders.length === 1 ? '' : 's'} · ${p.last_seen ? 'seen ' + fmtAgeShort(Date.now() - p.last_seen) + ' ago' : 'not seen'}</div>
    </a>`
  })
  .join('')}
</div>

<h2>Latest commits</h2>
<div class="card" style="padding:6px 4px">
${
  recent.length
    ? `<table><thead><tr><th>When</th><th>Repo</th><th>Title</th></tr></thead><tbody>
${recent
  .map(
    (c) => `<tr><td class="mono muted">${esc(fmtWhen(c.commit_time))}</td>
<td class="mono"><a href="https://github.com/${cfg.github.org}/${esc(c.repo)}" target="_blank" rel="noopener">${esc(c.repo)}</a></td>
<td class="mono">${esc(c.title)}</td></tr>`
  )
  .join('')}
</tbody></table>`
    : `<div class="empty">No commits yet</div>`
}
</div>`

    html(res, layout('Overview', body, { cfg }))
  }

  async function personPage(req, res, name, flash) {
    const folders = db.prepare('SELECT * FROM folders WHERE person = ? ORDER BY folder').all(name)
    const body = `
${flash ? `<div class="flash ${flash.err ? 'err' : ''}">${esc(flash.msg)}</div>` : ''}
<p class="kicker"><a href="/">Overview</a> / People</p>
<h1>${esc(name)}</h1>
<p class="sub">${folders.length} folder${folders.length === 1 ? '' : 's'}</p>
<div class="grid folders">
${folders.map((f) => folderCard(f, cfg)).join('') || `<div class="empty">No folders yet</div>`}
</div>`
    html(res, layout(name, body, { cfg }))
  }

  function folderCard(f, cfg) {
    const proposed = repoName(f.person, f.folder)
    const pill =
      f.status === 'tracked'
        ? '<span class="pill tracked">tracking</span>'
        : f.status === 'paused'
          ? '<span class="pill paused">paused</span>'
          : f.status === 'conflict'
            ? '<span class="pill conflict">needs attention</span>'
            : f.status === 'gone'
              ? '<span class="pill gone">removed</span>'
              : '<span class="pill new">new</span>'

    let actions = ''
    if (f.status === 'new') {
      actions = `
      <form method="post" action="/track/${f.id}" style="margin-top:10px">
        <label style="margin-top:0">Repo name under ${cfg.github.org}</label>
        <input name="repo" value="${esc(proposed)}" pattern="[a-z0-9][a-z0-9-]*" required style="font-family:var(--mono)">
        <button class="btn" style="margin-top:12px">Make repo and track changes</button>
      </form>`
    } else if (f.status === 'tracked' || f.status === 'conflict') {
      const pending = '<span data-pending="' + f.id + '" class="muted small">…</span>'
      actions = `
      <div class="row small" style="margin-top:10px">
        <a href="https://github.com/${cfg.github.org}/${esc(f.repo)}" target="_blank" rel="noopener" class="mono">${esc(f.repo)}</a>
      </div>
      <div class="small muted" style="margin-top:6px">
        ${f.last_commit_title ? `last: <span class="mono">${esc(f.last_commit_title)}</span>` : 'no commits yet'}
        · ${pending}
      </div>
      <div class="row" style="margin-top:12px">
        <form method="post" action="/commit/${f.id}"><button class="btn sm">Commit now</button></form>
        <form method="post" action="/pause/${f.id}"><button class="btn ghost sm">Pause</button></form>
        <form method="post" action="/untrack/${f.id}" onsubmit="return confirm('Stop tracking ${esc(f.folder)}? The GitHub repo stays.')">
          <button class="btn ghost sm">Untrack</button></form>
      </div>`
    } else if (f.status === 'paused') {
      actions = `<div class="row" style="margin-top:12px">
        <form method="post" action="/resume/${f.id}"><button class="btn sm">Resume</button></form>
        <form method="post" action="/untrack/${f.id}"><button class="btn ghost sm">Untrack</button></form></div>`
    } else if (f.status === 'gone') {
      actions = `<div class="small muted" style="margin-top:10px">Folder no longer exists in OneDrive</div>`
    }

    return `<div class="card">
      <div class="spread"><b>${esc(f.folder)}</b>${pill}</div>
      ${actions}
    </div>`
  }
  async function activityPage(req, res) {
    const rows = recentActivity(db, 200)
    const body = `
<p class="kicker"><a href="/">Overview</a> / Activity</p>
<h1>Activity</h1><p class="sub">Last ${rows.length} events</p>
<div class="card log" style="padding:6px 4px">
<table><thead><tr><th>Time</th><th>Level</th><th>Message</th></tr></thead><tbody>
${rows
  .map(
    (r) => `<tr><td class="mono muted" style="white-space:nowrap">${esc(fmtWhen(r.ts))}</td>
<td><span class="dot ${r.level === 'error' ? 'bad' : r.level === 'warn' ? 'warn' : 'ok'}"></span>${esc(r.level)}</td>
<td>${esc(r.message)}</td></tr>`
  )
  .join('')}
</tbody></table></div>`
    html(res, layout('Activity', body, { cfg }))
  }

  async function settingsPage(req, res, flash) {
    const body = `
${flash ? `<div class="flash ${flash.err ? 'err' : ''}">${esc(flash.msg)}</div>` : ''}
<p class="kicker"><a href="/">Overview</a> / Settings</p>
<h1>Settings</h1><p class="sub">Saved to config.json on the nest</p>

<form method="post" action="/settings" class="card" style="max-width:640px">
  <b>Commit cadence</b>
  <label>Mode</label>
  <select name="cadenceMode">
    <option value="saves" ${cfg.cadenceMode === 'saves' ? 'selected' : ''}>Every N saves</option>
    <option value="quiet" ${cfg.cadenceMode === 'quiet' ? 'selected' : ''}>After a quiet period</option>
  </select>
  <label>Saves before committing (every-N mode)</label>
  <input type="number" name="cadence" min="1" max="50" value="${cfg.cadence}">
  <label>Quiet period in seconds (quiet mode)</label>
  <input type="number" name="quietSeconds" min="5" max="3600" value="${cfg.quietSeconds}">
  <label>Flush a lone save after (minutes)</label>
  <input type="number" name="flushAfterMinutes" min="1" max="1440" value="${cfg.flushAfterMinutes}">
  <label>Group changes into one save if within (seconds)</label>
  <input type="number" name="saveGapSeconds" min="5" max="600" value="${cfg.saveGapSeconds}">
  <label>Collapse an offline gap into one Bulk Commit when pending spans over (minutes)</label>
  <input type="number" name="bulkSpanMinutes" min="5" max="10080" value="${cfg.bulkSpanMinutes}">

  <b style="display:block;margin-top:24px">Commits</b>
  <label>Body prefix</label>
  <input name="commitBodyPrefix" value="${esc(cfg.commitBodyPrefix)}">
  <label>Repo visibility</label>
  <select name="repoVisibility">
    <option value="public" ${cfg.repoVisibility === 'public' ? 'selected' : ''}>Public</option>
    <option value="private" ${cfg.repoVisibility === 'private' ? 'selected' : ''}>Private</option>
  </select>

  <b style="display:block;margin-top:24px">GitHub</b>
  <label>Personal access token (needs repo + admin:org on ${esc(cfg.github.org)})</label>
  <input name="githubToken" type="password" placeholder="${cfg.githubToken || cfg.github.token ? '•••••••• (set)' : 'ghp_…'}" autocomplete="off">
  <div class="row" style="margin-top:10px">
    <button class="btn ghost sm" formaction="/test-token" formnovalidate>Test connection</button>
  </div>

  <b style="display:block;margin-top:24px">Dashboard</b>
  <label>New password (leave blank to keep)</label>
  <input name="password" type="password" autocomplete="new-password">

  <div style="margin-top:22px"><button class="btn">Save settings</button></div>
</form>

<form method="post" action="/rescan" style="margin-top:18px">
  <button class="btn ghost">Rescan mirror now</button>
</form>`
    html(res, layout('Settings', body, { cfg }))
  }

  // ---- api ----

  async function buildStatus() {
    const folders = db.prepare("SELECT id FROM folders WHERE status = 'tracked'").all()
    const pending = {}
    // cheap approximation: files differing from HEAD, grouped by folder
    const { status } = await import('./git.js')
    const { clusterByMtime } = await import('./engine.js')
    const { stat } = await import('node:fs/promises')
    const path = await import('node:path')
    for (const f of folders) {
      const row = db.prepare('SELECT * FROM folders WHERE id = ?').get(f.id)
      try {
        const rows = await status(row.gitdir, path.join(cfg.dataDir, 'incoming', row.person, row.folder))
        const changed = rows.filter((r) => !r.code.includes('D'))
        const withMtime = []
        for (const r of changed) {
          try {
            const st = await stat(path.join(cfg.dataDir, 'incoming', row.person, row.folder, r.path))
            if (Date.now() - st.mtimeMs >= cfg.settleSeconds * 1000) withMtime.push({ path: r.path, mtimeMs: st.mtimeMs })
          } catch {}
        }
        const dels = rows.filter((r) => r.code.includes('D')).length
        pending[f.id] = clusterByMtime(withMtime, cfg.saveGapSeconds).length + dels
      } catch {
        pending[f.id] = 0
      }
    }
    const ghOk = !!(cfg.githubToken || cfg.github.token)
    // GitHub identity is cached so the 4s dashboard poll doesn't burn API quota
    if (!state.githubInfo || Date.now() - (state.githubInfoAt || 0) > 60000) {
      try {
        const { checkToken } = await import('./github.js')
        state.githubInfo = await checkToken(cfg)
      } catch (e) {
        state.githubInfo = { error: e.message }
      }
      state.githubInfoAt = Date.now()
    }
    const info = state.githubInfo || {}
    return {
      agentAge: state.agentLastSeen ? Date.now() - state.agentLastSeen : 0,
      githubOk: ghOk && !info.error,
      githubLogin: info.login ? `${info.login} @ ${info.org}` : cfg.github.org,
      pending,
      lastScan: state.lastScan,
      lastScanError: state.lastScanError
    }
  }

  async function apiStatus(req, res) {
    json(res, await buildStatus())
  }

  // full state for as-hosting's Auto-Commits tab
  async function apiState(req, res) {
    const status = await buildStatus()
    const folders = db
      .prepare(
        'SELECT id, person, folder, status, repo, last_commit_title, last_commit_at, updated_at FROM folders ORDER BY person, folder'
      )
      .all()
    for (const f of folders) f.proposedRepo = repoName(f.person, f.folder)
    json(res, { ...status, folders, activity: recentActivity(db, 40) })
  }

  // control API: as-hosting (or any holder of the key) drives the engine
  async function apiAction(req, res) {
    let body
    try {
      body = JSON.parse((await readRaw(req)) || '{}')
    } catch {
      return json(res, { ok: false, error: 'Invalid JSON' }, 400)
    }
    const action = String(body.action || '')
    const folderId = Number(body.folderId) || null
    const folder = folderId ? db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) : null
    if (folderId && !folder) return json(res, { ok: false, error: 'Unknown folder' }, 404)

    try {
      if (action === 'track') {
        if (!folder) return json(res, { ok: false, error: 'folderId is required' }, 400)
        if (folder.status !== 'new') {
          return json(res, { ok: false, error: 'Folder is not awaiting approval' }, 409)
        }
        const repo = String(body.repo || '').trim().toLowerCase()
        if (repo && !/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/.test(repo)) {
          return json(res, { ok: false, error: 'Repo name: lowercase letters, numbers and dashes only' }, 400)
        }
        const { repo: made } = await createAndTrack({ db, cfg, folder, repoOverride: repo || null })
        return json(res, { ok: true, repo: made })
      }
      if (action === 'commit') {
        await runTick(folderId ? { manualFolderId: folderId } : { manualAll: true })
        return json(res, { ok: true })
      }
      if (action === 'pause' || action === 'resume' || action === 'untrack') {
        if (!folder) return json(res, { ok: false, error: 'folderId is required' }, 400)
        if (action === 'pause') {
          db.prepare("UPDATE folders SET status = 'paused', updated_at = ? WHERE id = ?").run(Date.now(), folder.id)
          logActivity(db, { level: 'info', message: `Paused ${folder.repo || folder.folder}`, person: folder.person, folder: folder.folder })
        } else if (action === 'resume') {
          db.prepare("UPDATE folders SET status = 'tracked', updated_at = ? WHERE id = ?").run(Date.now(), folder.id)
          logActivity(db, { level: 'info', message: `Resumed ${folder.repo || folder.folder}`, person: folder.person, folder: folder.folder })
        } else {
          db.prepare("UPDATE folders SET status = 'new', repo = NULL, gitdir = NULL, updated_at = ? WHERE id = ?").run(Date.now(), folder.id)
          logActivity(db, { level: 'info', message: `Untracked ${folder.folder}`, person: folder.person, folder: folder.folder })
        }
        return json(res, { ok: true })
      }
      if (action === 'rescan') {
        await runTick()
        return json(res, { ok: true })
      }
      return json(res, { ok: false, error: 'Unknown action' }, 400)
    } catch (e) {
      if (folder) logActivity(db, { level: 'error', message: `${action} failed: ${e.message}`, person: folder.person, folder: folder.folder })
      return json(res, { ok: false, error: e.message }, 500)
    }
  }

  // ---- handlers ----

  return async function router(req, res) {
    const url = new URL(req.url, 'http://x')
    const p = url.pathname

    if (p === '/login') {
      if (req.method === 'GET') return html(res, loginPage({ cfg }))
      const body = await readBody(req)
      if (!checkPassword(body.password || '')) {
        logActivity(db, { level: 'warn', message: 'Failed sign-in attempt' })
        return html(res, loginPage({ cfg, error: 'Wrong password' }), 401)
      }
      const token = issueSession()
      logActivity(db, { level: 'info', message: 'Signed in' })
      return redirect(res, '/', { 'Set-Cookie': `ac_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` })
    }

    if (p === '/logout' && req.method === 'POST') {
      return redirect(res, '/login', { 'Set-Cookie': 'ac_session=; Path=/; HttpOnly; Max-Age=0' })
    }

    // machine API shared with as-hosting: x-api-key instead of a session
    if (p === '/api/state' || p === '/api/action') {
      if (!keyOk(req.headers['x-api-key'])) return json(res, { error: 'unauthorized' }, 401)
      if (p === '/api/state') {
        if (req.method !== 'GET') return json(res, { error: 'method not allowed' }, 405)
        return apiState(req, res)
      }
      if (req.method !== 'POST') return json(res, { error: 'method not allowed' }, 405)
      return apiAction(req, res)
    }

    if (!authed(req)) {
      if (p.startsWith('/api/')) return json(res, { error: 'unauthorized' }, 401)
      return redirect(res, '/login')
    }

    if (p === '/' && req.method === 'GET') return overview(req, res, flashOf(url))
    if (p === '/activity') return activityPage(req, res)
    if (p === '/settings' && req.method === 'GET') return settingsPage(req, res, flashOf(url))
    if (p === '/api/status') return apiStatus(req, res)

    if (p.startsWith('/p/')) {
      const name = decodeURIComponent(p.slice(3))
      return personPage(req, res, name, flashOf(url))
    }

    // actions
    const m = p.match(/^\/(track|commit|pause|resume|untrack)\/(\d+)$/)
    if (m && req.method === 'POST') {
      const [, action, idRaw] = m
      const id = parseInt(idRaw, 10)
      const body = await readBody(req)
      const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(id)
      if (!folder) return redirect(res, '/?err=' + encodeURIComponent('Unknown folder'))
      try {
        if (action === 'track') {
          const repoOverride = String(body.repo || '').trim().toLowerCase()
          if (repoOverride && !/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/.test(repoOverride)) {
            return redirect(res, `/p/${encodeURIComponent(folder.person)}?err=${encodeURIComponent('Repo name: lowercase letters, numbers and dashes only')}`)
          }
          const { repo } = await createAndTrack({ db, cfg, folder, repoOverride: repoOverride || null })
          return redirect(res, `/p/${encodeURIComponent(folder.person)}?ok=${encodeURIComponent('Created ' + cfg.github.org + '/' + repo)}`)
        }
        if (action === 'commit') {
          await runTick({ manualFolderId: id })
          return redirect(res, `/p/${encodeURIComponent(folder.person)}?ok=${encodeURIComponent('Committed pending changes')}`)
        }
        if (action === 'pause') {
          db.prepare("UPDATE folders SET status = 'paused', updated_at = ? WHERE id = ?").run(Date.now(), id)
          logActivity(db, { level: 'info', message: `Paused ${folder.repo || folder.folder}`, person: folder.person, folder: folder.folder })
          return redirect(res, `/p/${encodeURIComponent(folder.person)}?ok=Paused`)
        }
        if (action === 'resume') {
          db.prepare("UPDATE folders SET status = 'tracked', updated_at = ? WHERE id = ?").run(Date.now(), id)
          return redirect(res, `/p/${encodeURIComponent(folder.person)}?ok=Resumed`)
        }
        if (action === 'untrack') {
          db.prepare("UPDATE folders SET status = 'new', repo = NULL, gitdir = NULL, updated_at = ? WHERE id = ?").run(Date.now(), id)
          logActivity(db, { level: 'info', message: `Untracked ${folder.folder}`, person: folder.person, folder: folder.folder })
          return redirect(res, `/p/${encodeURIComponent(folder.person)}?ok=Untracked`)
        }
      } catch (e) {
        logActivity(db, { level: 'error', message: `${action} failed: ${e.message}`, person: folder.person, folder: folder.folder })
        return redirect(res, `/p/${encodeURIComponent(folder.person)}?err=${encodeURIComponent(e.message)}`)
      }
    }

    if (p === '/settings' && req.method === 'POST') {
      const body = await readBody(req)
      const { saveConfig } = await import('./config.js')
      const num = (k, min, max) => {
        const v = parseInt(body[k], 10)
        return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : cfg[k]
      }
      cfg.cadenceMode = body.cadenceMode === 'quiet' ? 'quiet' : 'saves'
      cfg.cadence = num('cadence', 1, 50)
      cfg.quietSeconds = num('quietSeconds', 5, 3600)
      cfg.flushAfterMinutes = num('flushAfterMinutes', 1, 1440)
      cfg.saveGapSeconds = num('saveGapSeconds', 5, 600)
      cfg.bulkSpanMinutes = num('bulkSpanMinutes', 5, 10080)
      cfg.commitBodyPrefix = body.commitBodyPrefix || cfg.commitBodyPrefix
      cfg.repoVisibility = body.repoVisibility === 'private' ? 'private' : 'public'
      if (body.githubToken) cfg.githubToken = body.githubToken
      if (body.password) {
        cfg.password = body.password
        db.prepare(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        ).run('password_hash', scryptSync(body.password, 'auto-commit-salt', 32).toString('hex'))
      }
      saveConfig(cfg)
      logActivity(db, { level: 'info', message: 'Settings updated' })
      return redirect(res, '/settings?ok=Saved')
    }

    if (p === '/test-token' && req.method === 'POST') {
      try {
        const { checkToken } = await import('./github.js')
        const info = await checkToken(cfg)
        const { saveConfig } = await import('./config.js')
        saveConfig(cfg)
        return redirect(
          res,
          '/settings?ok=' + encodeURIComponent(`OK: ${info.login} is active in ${info.org}`)
        )
      } catch (e) {
        return redirect(res, '/settings?err=' + encodeURIComponent(e.message))
      }
    }

    if (p === '/rescan' && req.method === 'POST') {
      await runTick()
      return redirect(res, '/?ok=' + encodeURIComponent('Mirror rescanned'))
    }

    return false
  }
}

function flashOf(url) {
  if (url.searchParams.get('ok')) return { msg: url.searchParams.get('ok') }
  if (url.searchParams.get('err')) return { msg: url.searchParams.get('err'), err: true }
  return null
}

function fmtWhen(ms) {
  if (!ms) return '—'
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function fmtAgeShort(ms) {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}
