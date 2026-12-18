import fs from 'node:fs'

// the bot's handlers live in index.ts and in the modules split out of it, including src/handlers.
// tests that check how the pieces are wired read all of them as one text, index.ts first, so code can
// move between those files without the markers these tests look for moving out from under them
const root = new URL('../../src/', import.meta.url)

function listSources(dir: URL, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) out.push(...listSources(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`))
    else if (entry.name.endsWith('.ts')) out.push(`${prefix}${entry.name}`)
  }
  return out
}

export const botSource: string = ['index.ts', ...listSources(root).filter((f) => f !== 'index.ts')]
  .map((f) => fs.readFileSync(new URL(f, root), 'utf8'))
  .join('\n')

export const handlerSource = (name: string): string =>
  fs.readFileSync(new URL(`handlers/${name}.ts`, root), 'utf8') +
  (name === 'ban' ? `\n${fs.readFileSync(new URL('banexec.ts', root), 'utf8')}` : '')
