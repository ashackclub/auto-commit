// Loads config from config.json next to the data dir, env overrides for secrets.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const DEFAULTS = {
  port: 4600,
  // 0.0.0.0 so the edge (commit.ashack.club) can reach us; the dashboard is
  // password-protected and the port is not published beyond the edge.
  host: '0.0.0.0',
  dataDir: '/root/as-autocommit',
  github: {
    org: 'ashackclub',
    token: ''
  },
  // cadence: commit when this many saves are pending, or after flushAfterMinutes
  cadenceMode: 'saves', // 'saves' | 'quiet'
  cadence: 2,
  saveGapSeconds: 30,
  flushAfterMinutes: 10,
  quietSeconds: 60,
  settleSeconds: 5,
  commitBodyPrefix: "Auto-Commited by AS Hack Club's Auto-Commit software.",
  repoVisibility: 'public',
  authorName: 'AS Hack Club Auto-Commit',
  authorEmail: 'autocommit@ashack.club',
  password: '',
  timeZone: 'Europe/London'
}

function configPath(dataDir) {
  return path.join(dataDir, 'config.json')
}

export function loadConfig() {
  const dataDir = process.env.AC_DATA_DIR || DEFAULTS.dataDir
  let fileCfg = {}
  const p = configPath(dataDir)
  if (existsSync(p)) {
    try {
      fileCfg = JSON.parse(readFileSync(p, 'utf8'))
    } catch (e) {
      console.error(`config.json unreadable: ${e.message}`)
    }
  }
  const cfg = {
    ...DEFAULTS,
    ...fileCfg,
    github: { ...DEFAULTS.github, ...(fileCfg.github || {}) },
    dataDir,
    // env overrides for secrets
    githubToken: process.env.GITHUB_TOKEN || fileCfg.githubToken || fileCfg.github?.token || '',
    password: process.env.DASHBOARD_PASSWORD || fileCfg.password || ''
  }
  return cfg
}

export function saveConfig(cfg) {
  const p = configPath(cfg.dataDir)
  mkdirSync(cfg.dataDir, { recursive: true })
  // never write env-derived secrets back unless they came from the file
  const out = { ...cfg }
  delete out.dataDir
  delete out.githubToken
  out.github = { ...cfg.github, token: cfg.githubToken || cfg.github?.token || '' }
  out.password = cfg.password
  writeFileSync(p, JSON.stringify(out, null, 2), { mode: 0o600 })
}
