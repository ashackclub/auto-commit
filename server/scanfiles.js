// Small helper: list files in a folder (used for the initial snapshot count).
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'

export async function scanFolderFiles(dir) {
  const out = []
  async function rec(d, prefix) {
    let ents
    try {
      ents = await readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name === '.git') continue
        await rec(path.join(d, e.name), rel)
      } else {
        if (e.name === '.DS_Store' || e.name.startsWith('~$')) continue
        try {
          await stat(path.join(d, e.name))
          out.push(rel)
        } catch {}
      }
    }
  }
  await rec(dir, '')
  return out
}
