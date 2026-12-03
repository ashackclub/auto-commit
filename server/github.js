// Minimal GitHub REST client. Only what we need: create repos, check the token.
const API = 'https://api.github.com'

function tokenOf(cfg) {
  return cfg.githubToken || cfg.github.token || ''
}

async function gh(cfg, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokenOf(cfg)}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {}
  if (!res.ok) {
    const msg = data?.message || text || res.statusText
    const err = new Error(`GitHub ${method} ${path} -> ${res.status}: ${msg}`)
    err.status = res.status
    err.body = data
    throw err
  }
  return data
}

export async function createGithubRepo(cfg, name, description) {
  return gh(cfg, 'POST', `/orgs/${cfg.github.org}/repos`, {
    name,
    description,
    private: cfg.repoVisibility === 'private',
    auto_init: false,
    has_issues: false,
    has_projects: false,
    has_wiki: false
  })
}

export async function checkToken(cfg) {
  const user = await gh(cfg, 'GET', '/user')
  const org = await gh(cfg, 'GET', `/orgs/${cfg.github.org}`)
  // can we create repos there?
  let canCreate = false
  try {
    const m = await gh(cfg, 'GET', `/orgs/${cfg.github.org}/memberships/${user.login}`)
    canCreate = m.state === 'active'
  } catch {}
  return { login: user.login, org: org.login, canCreate }
}

export async function repoExists(cfg, name) {
  try {
    await gh(cfg, 'GET', `/repos/${cfg.github.org}/${name}`)
    return true
  } catch (e) {
    if (e.status === 404) return false
    throw e
  }
}
