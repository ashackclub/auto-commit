// Git operations for a bare repo with its work-tree pointed at a mirror folder.
// This is what lets us backdate commits: GIT_AUTHOR_DATE / GIT_COMMITTER_DATE
// are set to the file's real mtime, so GitHub shows the time the edit was made
// even though we release the commit later.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'

const pexecFile = promisify(execFile)

export class GitError extends Error {
  constructor(args, err) {
    super(`git ${args.join(' ')} failed: ${err.stderr || err.message}`)
    this.stderr = err.stderr || ''
    this.exitCode = typeof err.code === 'number' ? err.code : null
  }
}

export async function git(gitdir, worktree, args, opts = {}) {
  const full = ['--git-dir=' + gitdir, '--work-tree=' + worktree, ...args]
  try {
    const { stdout } = await pexecFile('git', full, {
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        HOME: process.env.HOME || '/root',
        ...(opts.env || {})
      }
    })
    return stdout
  } catch (err) {
    throw new GitError(full, err)
  }
}

// [{path, code}] from porcelain v1, -uall so untracked files list individually.
// -z (NUL-separated) is mandatory: plain porcelain QUOTES paths containing
// spaces ("my file.txt"), which then fails to stat. -z never quotes.
export async function status(gitdir, worktree) {
  const out = await git(gitdir, worktree, ['status', '--porcelain=v1', '-z', '-uall', '--no-renames'])
  return out
    .split('\0')
    .filter(Boolean)
    .map((line) => ({ code: line.slice(0, 2), path: line.slice(3) }))
}

export async function hasStagedChanges(gitdir, worktree) {
  try {
    await git(gitdir, worktree, ['diff', '--cached', '--quiet'])
    return false
  } catch (e) {
    // `git diff --quiet` exits 1 when there ARE staged differences
    if (e instanceof GitError && e.exitCode === 1) return true
    if (e instanceof GitError && /exit code 1/.test(e.message)) return true
    throw e
  }
}

export async function addAll(gitdir, worktree, paths = []) {
  const args = paths.length ? ['add', '-A', '--', ...paths] : ['add', '-A']
  await git(gitdir, worktree, args)
}

export async function resetWorktree(gitdir, worktree) {
  await git(gitdir, worktree, ['reset', '-q']).catch(() => {})
}

// Commit with backdated author+committer dates. `epochMs` is the real edit time.
export async function commitBackdated(gitdir, worktree, { title, body, epochMs, authorName, authorEmail, isoDate }) {
  await git(gitdir, worktree, ['commit', '-m', title, '-m', body], {
    env: {
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_AUTHOR_DATE: isoDate,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
      GIT_COMMITTER_DATE: isoDate
    }
  })
  const sha = (await git(gitdir, worktree, ['rev-parse', 'HEAD'])).trim()
  return sha
}

export async function recentSubjects(gitdir, worktree, limit = 300) {
  const out = await git(gitdir, worktree, ['log', `--max-count=${limit}`, '--format=%s']).catch(() => '')
  return out.split('\n').filter(Boolean)
}

export async function setRemote(gitdir, url) {
  await git(gitdir, null, ['remote', 'add', 'origin', url]).catch(async () => {
    await git(gitdir, null, ['remote', 'set-url', 'origin', url])
  })
}

export async function setLocalConfig(gitdir, key, value) {
  await git(gitdir, null, ['config', key, value])
}

export async function hasRemote(gitdir, worktree) {
  try {
    const out = await git(gitdir, worktree, ['remote'])
    return out.split('\n').some((r) => r.trim() === 'origin')
  } catch {
    return false
  }
}

export async function push(gitdir, worktree) {
  if (!(await hasRemote(gitdir, worktree))) return false
  await git(gitdir, worktree, ['push', '-u', 'origin', 'HEAD'])
  return true
}

export async function unpushedCount(gitdir, worktree) {
  const out = await git(gitdir, worktree, ['rev-list', '--count', '@{u}..HEAD']).catch(() => '0')
  return parseInt(out.trim(), 10) || 0
}

// Diverged (someone pushed to the repo by hand). Returns 'behind' | 'diverged' | 'ok'
export async function syncState(gitdir, worktree) {
  await git(gitdir, worktree, ['fetch', 'origin', '--quiet']).catch(() => {})
  let local, remote
  try {
    local = parseInt((await git(gitdir, worktree, ['rev-list', '--count', '@{u}..HEAD'])).trim(), 10)
    remote = parseInt((await git(gitdir, worktree, ['rev-list', '--count', 'HEAD..@{u}'])).trim(), 10)
  } catch {
    return 'ok'
  }
  if (remote > 0 && local > 0) return 'diverged'
  if (remote > 0) return 'behind'
  return 'ok'
}

export async function fastForward(gitdir, worktree) {
  await git(gitdir, worktree, ['merge', '--ff-only', 'origin/HEAD'])
}

export async function initBare(gitdir, worktree, excludesFile) {
  await pexecFile('git', ['init', '--bare', '--initial-branch=main', gitdir])
  // turn the bare repo into a normal one whose work tree lives elsewhere
  await setLocalConfig(gitdir, 'core.bare', 'false')
  await setLocalConfig(gitdir, 'core.worktree', worktree)
  await setLocalConfig(gitdir, 'core.excludesFile', excludesFile)
  await setLocalConfig(gitdir, 'receive.denyCurrentBranch', 'ignore')
}

export function repoUrl(org, repo, token) {
  return `https://x-access-token:${token}@github.com/${org}/${repo}.git`
}

export { path }
