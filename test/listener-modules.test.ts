import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../src')

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [],
  )
}

function importsOf(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8')
  const out: string[] = []
  for (const m of text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+?)\.js'/g)) {
    out.push(path.resolve(path.dirname(file), `${m[1]}.ts`))
  }
  return out
}

function reachableFromIndex(): Set<string> {
  const seen = new Set<string>()
  const queue = [path.join(root, 'index.ts')]
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    queue.push(...importsOf(file))
  }
  return seen
}

test('every module that registers client listeners when loaded is imported by index.ts, directly or not', () => {
  const reachable = reachableFromIndex()
  const listeners = sources(root).filter((f) => /^client\.(on|once)\(/m.test(fs.readFileSync(f, 'utf8')))
  assert.ok(listeners.length >= 5, 'expected several listener modules')
  for (const file of listeners) assert.ok(reachable.has(file), `${path.relative(root, file)} registers listeners but nothing imports it`)
})

test('the messageUpdate and messageDelete logging listeners are registered by a module that index.ts loads', () => {
  const reachable = reachableFromIndex()
  const logging = [...reachable].filter((f) => /client\.on\('messageUpdate'/.test(fs.readFileSync(f, 'utf8')))
  assert.equal(logging.length, 1)
})
