#!/usr/bin/env node
// AS Hack Club Auto-Commit — Mac courier.
// Watches the OneDrive User Profiles! folder and mirrors it to the nest over SSH.
// This is deliberately dumb: all decisions (proposals, commits, backdating) live
// on the nest. If OneDrive API access ever becomes possible, delete this agent
// and have the nest poll Microsoft directly — nothing else changes.
import { watch } from 'node:fs'
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import os from 'node:os'

const pexecFile = promisify(execFile)

const CONFIG_PATH = process.env.AC_CONFIG || path.join(os.homedir(), '.as-autocommit', 'config.json')

const DEFAULTS = {
  source: '/Users/jacobnavaratne/Library/CloudStorage/OneDrive-AshfordSchool-SSHackClub-ClassMaterials/User Profiles!',
  nestHost: 'mini-jacob@hackclub.app',
  remoteDir: '/root/as-autocommit/incoming',
  heartbeatPath: '/root/as-autocommit/heartbeat',
  intervalSec: 10,
  debounceMs: 2500,
  excludes: ['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini', '~$*', '.tmp*', '*.crdownload', '*.part']
}

async function loadConfig() {
  try {
    const raw = JSON.parse(await readFile(CONFIG_PATH, 'utf8'))
    return { ...DEFAULTS, ...raw }
  } catch {
    return DEFAULTS
  }
}

function log(line) {
  const t = new Date().toISOString().slice(11, 19)
  console.log(`[${t}] ${line}`)
}

function rsyncArgs(cfg) {
  const args = ['-az', '--delete', '--human-readable', '-e', 'ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=20']
  for (const ex of cfg.excludes) args.push(`--exclude=${ex}`)
  args.push(`${cfg.source}/`, `${cfg.nestHost}:${cfg.remoteDir}/`)
  return args
}

async function rsync(cfg) {
  const args = rsyncArgs(cfg)
  try {
    const { stdout, stderr } = await pexecFile('rsync', args, { maxBuffer: 8 * 1024 * 1024 })
    if (stderr.trim()) log(`rsync stderr: ${stderr.trim().split('\n').slice(-3).join(' | ')}`)
    return true
  } catch (e) {
    log(`rsync failed: ${(e.stderr || e.message || '').trim().split('\n').slice(-3).join(' | ')}`)
    return false
  }
}

async function heartbeat(cfg) {
  const now = String(Date.now())
  try {
    await pexecFile('ssh', [
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
      cfg.nestHost, `cat > ${cfg.heartbeatPath}`
    ], { input: now })
  } catch (e) {
    log(`heartbeat failed: ${e.message}`)
  }
}

// One big cycle: rsync the tree, then tell the nest we're alive.
async function cycle(cfg) {
  const ok = await rsync(cfg)
  if (ok) await heartbeat(cfg)
  return ok
}

function debounce(fn, ms) {
  let t = null
  return (...args) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...args), ms)
  }
}

async function main() {
  const cfg = await loadConfig()
  log(`agent starting`)
  log(`source: ${cfg.source}`)
  log(`nest:   ${cfg.nestHost}:${cfg.remoteDir}`)

  // fail loudly if the source is missing (OneDrive path changed?)
  try {
    await stat(cfg.source)
  } catch {
    log(`ERROR: source folder not found: ${cfg.source}`)
    log('Check the OneDrive path in ' + CONFIG_PATH)
    process.exitCode = 1
  }

  await mkdir(path.dirname(CONFIG_PATH), { recursive: true }).catch(() => {})

  const run = debounce(() => cycle(cfg).catch((e) => log(`cycle error: ${e.message}`)), cfg.debounceMs)

  // initial sync
  await cycle(cfg).catch((e) => log(`initial cycle error: ${e.message}`))

  // watch for changes (recursive works on macOS)
  try {
    const w = watch(cfg.source, { recursive: true }, (event, filename) => {
      run()
    })
    w.on('error', (e) => {
      log(`watch error: ${e.message}; falling back to polling only`)
    })
    log('watching for changes')
  } catch (e) {
    log(`cannot watch: ${e.message}; polling only`)
  }

  // safety net: sync periodically even if events are missed
  setInterval(() => {
    cycle(cfg).catch((e) => log(`cycle error: ${e.message}`))
  }, cfg.intervalSec * 1000)

  log(`safety sync every ${cfg.intervalSec}s`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
