// node:sqlite wrapper. All state for the nest brain lives here.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

export function openDb(dataDir) {
  mkdirSync(dataDir, { recursive: true })
  const db = new DatabaseSync(path.join(dataDir, 'state.db'))
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS people (
      name TEXT PRIMARY KEY,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      person TEXT NOT NULL,
      folder TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new', -- new | tracked | paused | conflict
      repo TEXT,                          -- github repo name when tracked
      gitdir TEXT,                        -- path to bare repo
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_commit_sha TEXT,
      last_commit_at INTEGER,
      last_commit_title TEXT,
      UNIQUE(person, folder)
    );

    CREATE TABLE IF NOT EXISTS deletions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder_id INTEGER NOT NULL,
      path TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      UNIQUE(folder_id, path)
    );

    CREATE TABLE IF NOT EXISTS commits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder_id INTEGER NOT NULL,
      sha TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      commit_time INTEGER NOT NULL,  -- the backdated edit time
      created_at INTEGER NOT NULL,
      pushed INTEGER NOT NULL DEFAULT 0,
      UNIQUE(folder_id, sha)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      level TEXT NOT NULL,     -- info | warn | error
      message TEXT NOT NULL,
      person TEXT,
      folder TEXT
    );

    CREATE INDEX IF NOT EXISTS commits_folder ON commits(folder_id, commit_time);
    CREATE INDEX IF NOT EXISTS activity_ts ON activity(ts DESC);
  `)
  return db
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : fallback
}

export function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value))
}

export function logActivity(db, { level = 'info', message, person = null, folder = null }) {
  db.prepare(
    'INSERT INTO activity (ts, level, message, person, folder) VALUES (?, ?, ?, ?, ?)'
  ).run(Date.now(), level, message, person, folder)
}

export function recentActivity(db, limit = 50) {
  return db
    .prepare('SELECT * FROM activity ORDER BY ts DESC, id DESC LIMIT ?')
    .all(limit)
}
