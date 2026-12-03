// Push Auto-Commit events to as-hosting (POST /api/auto-commit with x-api-key).
// as-hosting stores them for its Auto-Commits tab, auto-creates a site from a
// folder's hosting.txt and redeploys sites with auto_deploy on.
// Fire-and-forget: a failure is logged but never blocks or fails a commit.
import { logActivity } from './db.js'

export function pushEvent(cfg, payload, db) {
  const h = cfg.asHosting || {}
  const base = String(h.url || '').replace(/\/+$/, '')
  const key = h.key || cfg.apiKey || ''
  if (!base || !key) return Promise.resolve()
  return fetch(`${base}/api/auto-commit`, {
    method: 'POST',
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      if (db) {
        logActivity(db, {
          level: 'info',
          message: `Sent ${payload.kind} event for ${payload.repo} to as-hosting`
        })
      }
    })
    .catch((e) => {
      if (db) {
        logActivity(db, {
          level: 'warn',
          message: `as-hosting push failed for ${payload.repo}: ${e.message}`
        })
      }
    })
}
