import fs from 'node:fs'
import path from 'node:path'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// newest first: a later target version is a later snapshot, ties broken by the later source version
export function listMigrationSnapshots(dbPath: string): string[] {
  const dir = path.dirname(dbPath)
  const re = new RegExp(`^${escapeRe(path.basename(dbPath))}\\.premigrate-v(\\d+)-to-v(\\d+)\\.sqlite$`)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names
    .flatMap((name) => {
      const m = re.exec(name)
      return m ? [{ file: path.join(dir, name), from: Number(m[1]), to: Number(m[2]) }] : []
    })
    .sort((a, b) => b.to - a.to || b.from - a.from)
    .map((s) => s.file)
}

// each snapshot is a full database copy, including cached message content, so old ones are not worth keeping
export function pruneMigrationSnapshots(dbPath: string, keep = 1): string[] {
  const removed: string[] = []
  for (const file of listMigrationSnapshots(dbPath).slice(keep)) {
    try {
      fs.rmSync(file, { force: true })
      removed.push(file)
    } catch (err) {
      console.error(`[maintenance] could not delete ${file}:`, err)
    }
  }
  return removed
}
