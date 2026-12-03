#!/usr/bin/env node
// AS Hack Club Auto-Commit — Mac courier.
// Watches the OneDrive User Profiles! folder and mirrors it to the nest over SSH.
// This is deliberately dumb: all decisions (proposals, commits, backdating) live
// on the nest. If OneDrive API access ever becomes possible, delete this agent
// and have the nest poll Microsoft directly — nothing else changes.
import { watch, createReadStream } from 'node:fs'
import { once } from 'node:events'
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
    return { ok: true }
  } catch (e) {
    const err = (e.stderr || e.message || '').trim()
    // execFile errors carry code/signal; empty stderr + a signal means the
    // process was killed (e.g. SIGKILL), which e.message alone would hide.
    const detail = [err, e.code != null && `code=${e.code}`, e.signal && `signal=${e.signal}`]
      .filter(Boolean)
      .join(' ')
    log(`rsync failed: ${detail.split('\n').slice(-3).join(' | ')}`)
    // openrsync names the file it choked on: "error: <path>: mmap: Resource deadlock avoided"
    const m = err.match(/error: (.+?): mmap: Resource deadlock avoided/)
    return {
      ok: false,
      blockedPath: m ? m[1] : null,
      mmapError: /mmap: Resource deadlock avoided/.test(err)
    }
  }
}

// Drain one file so macOS hydrates it (any read materialises the placeholder).
async function hydrateFile(file) {
  let bytes = 0
  try {
    const s = createReadStream(file)
    s.on('data', (c) => (bytes += c.length))
    s.resume()
    await once(s, 'end')
  } catch (e) {
    log(`hydrate read failed for ${file}: ${e.message}`)
    return
  }
  try {
    const { stdout } = await pexecFile('stat', ['-f', '%Sf', file])
    log(`hydrated ${file} (${bytes} bytes, flags now: ${stdout.trim() || 'unknown'})`)
  } catch {
    // stat is only for the log
  }
}

// Drain every dataless placeholder in the tree.
// (find -flags can't be used: it needs an exact flag match, and these files
// carry "compressed,dataless" together.)
async function hydrateAll(cfg) {
  let listing
  try {
    const { stdout } = await pexecFile(
      'find',
      [cfg.source, '-type', 'f', '-exec', 'stat', '-f', '%Sf|%N', '{}', '+'],
      { maxBuffer: 64 * 1024 * 1024 }
    )
    listing = stdout
  } catch {
    return
  }
  const targets = listing
    .split('\n')
    .filter((line) => line.includes('dataless'))
    .map((line) => line.slice(line.indexOf('|') + 1))
    .filter(Boolean)
  for (const file of targets) {
    await hydrateFile(file)
  }
}

function heartbeat(cfg) {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    // execFile's `input` option does not exist (it's sync-only), so write the
    // timestamp to stdin ourselves and close it - otherwise the remote `cat`
    // waits for EOF forever and the whole cycle deadlocks.
    const child = spawn(
      'ssh',
      [
        '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
        '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3',
        cfg.nestHost, `cat > ${cfg.heartbeatPath}`
      ],
      { stdio: ['pipe', 'ignore', 'ignore'] }
    )
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      log('heartbeat timed out after 30s')
      finish()
    }, 30000)
    child.on('error', (e) => {
      clearTimeout(timer)
      log(`heartbeat failed: ${e.message}`)
      finish()
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0 && code !== null) log(`heartbeat ssh exited ${code}`)
      finish()
    })
    child.stdin.on('error', () => {}) // broken pipe if ssh dies first
    child.stdin.end(String(Date.now()))
  })
}

// One cycle: rsync, hydrating just the placeholders rsync actually needs to
// send (a full-tree hydration takes ~60s and OneDrive re-evicts within
// minutes, so hydrate-on-failure is both correct and cheap).
let running = false
async function cycle(cfg) {
  if (running) return false // a slow cycle must not overlap the next tick
  running = true
  try {
    let usedFallback = false
    for (let attempt = 0; attempt < 300; attempt++) {
      const r = await rsync(cfg)
      if (r.ok) return true
      if (r.blockedPath) {
        log(`hydrating ${r.blockedPath}`)
        await hydrateFile(r.blockedPath)
        continue
      }
      if (r.mmapError && !usedFallback) {
        // mmap failed without naming a file: hydrate everything once
        usedFallback = true
        await hydrateAll(cfg)
        continue
      }
      // not a placeholder problem (network, ssh, ...) - the next tick retries
      return false
    }
    return false
  } finally {
    running = false
    await heartbeat(cfg).catch(() => {})
  }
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
