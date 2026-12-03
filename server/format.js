// Commit titles, UK dates and the standard body.
// Title:  14:32 - 03/12/2026   (24h, UK date, (2) suffix if the minute repeats)
// Body:   Auto-Commited by AS Hack Club's Auto-Commit software. <info>

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
})

function parts(epochMs) {
  const out = {}
  for (const p of partsFmt.formatToParts(new Date(epochMs))) {
    if (p.type !== 'literal') out[p.type] = p.value
  }
  return out
}

// Europe/London wall-clock pieces for an epoch.
export function ukParts(epochMs) {
  return parts(epochMs)
}

// ISO string carrying the correct London offset, for GIT_*_DATE.
// git stores the instant + offset, so GitHub renders the same wall clock.
export function londonIso(epochMs) {
  const p = parts(epochMs)
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
  const offsetMin = Math.round((asUtc - epochMs) / 60000)
  const sign = offsetMin >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMin)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${hh}:${mm}`
}

// Base title for an instant: 14:32 - 03/12/2026
export function baseTitle(epochMs) {
  const p = parts(epochMs)
  return `${p.hour}:${p.minute} - ${p.day}/${p.month}/${p.year}`
}

// Resolve the (2) suffix against titles already used in this repo.
// `existing` is a list of recent subjects.
export function uniqueTitle(epochMs, existing) {
  const base = baseTitle(epochMs)
  if (!existing.includes(base)) return base
  const dash = base.indexOf(' - ')
  const time = base.slice(0, dash)
  const date = base.slice(dash + 3)
  let n = 2
  while (existing.includes(`${time} (${n}) - ${date}`)) n++
  return `${time} (${n}) - ${date}`
}

// 03/12/2026 21:30 — for offline-window descriptions.
export function fmtDateTime(epochMs) {
  const p = parts(epochMs)
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`
}

// Bulk Commit - 03/12/2026 — one commit covering an offline catch-up.
export function bulkTitle(epochMs) {
  const p = parts(epochMs)
  return `Bulk Commit - ${p.day}/${p.month}/${p.year}`
}

function plural(n, one, many) {
  return n === 1 ? one : many
}

function capNames(names, cap = 8) {
  if (names.length <= cap) return names.join(', ')
  return `${names.slice(0, cap).join(', ')} +${names.length - cap} more`
}

// <basic info about the commit> — file counts and names.
export function commitInfo(entries) {
  // entries: [{name, kind}] kind: 'modified' | 'added' | 'deleted'
  const modified = entries.filter((e) => e.kind === 'modified')
  const added = entries.filter((e) => e.kind === 'added')
  const deleted = entries.filter((e) => e.kind === 'deleted')
  const bits = []
  if (deleted.length) {
    bits.push(`${deleted.length} ${plural(deleted.length, 'file', 'files')} deleted: ${capNames(deleted.map((d) => d.name))}`)
  }
  const changed = [...modified, ...added]
  if (changed.length) {
    const total = changed.length
    const cats = []
    if (modified.length) cats.push(`${modified.length} modified`)
    if (added.length) cats.push(`${added.length} added`)
    let head
    if (cats.length > 1) head = `${total} ${plural(total, 'file', 'files')} changed (${cats.join(', ')})`
    else if (added.length) head = `${total} ${plural(total, 'file', 'files')} added`
    else head = `${total} ${plural(total, 'file', 'files')} modified`
    bits.push(`${head}: ${capNames(changed.map((c) => c.name))}`)
  }
  return `${bits.join('. ')}.`
}

export function commitBody(prefix, info) {
  return `${prefix} ${info}`
}

export function initialInfo(fileCount) {
  return `Repository created: ${fileCount} ${plural(fileCount, 'file', 'files')} (initial snapshot).`
}

// Sanitise a folder/person name into a repo name: lowercase, dashes.
export function repoName(person, folder) {
  const slug = (s) =>
    s
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u2019']/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '')
  return `${slug(person)}-${slug(folder)}`.replace(/-+/g, '-').replace(/^-+|-+$/g, '')
}

// Files excluded from the mirror and from git.
export const EXCLUDE_PATTERNS = [
  '.git',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '~$*',
  '.tmp*',
  '*.crdownload',
  '*.part'
]

export function excludesFileContents() {
  return EXCLUDE_PATTERNS.join('\n') + '\n'
}
