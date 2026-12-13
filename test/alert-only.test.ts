import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../src/scamscan.ts', import.meta.url), 'utf8')

test('alert_only leaves the message up and lets the other filters run', () => {
  assert.ok(src.includes("if (!logOnly) await msg.delete()"))
  assert.equal(src.split('msg.delete()').length - 1, 1)
  assert.ok(src.includes("return found && settings.antiscam_action !== 'alert_only'"))
})
