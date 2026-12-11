import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { MAX_HISTORY_ENTRIES, NOTE_MAX_LENGTH, NOTES_PER_PAGE, unwarnCommand, automodCommand, wordFilterCommand, kickCommand, banCommand, noteCommand, appealCommand, configCommand, caseCommand, reactionRoleCommand } from '../src/commands.js'
import { APPEAL_TEXT_MAX, APPEAL_TEXT_MIN } from '../src/appeals.js'
import { buildHelpEmbed, DEFAULT_SOURCE_URL } from '../src/help.js'
import * as allCommands from '../src/commands.js'

// Discord hard-caps an embed at 25 fields total. /history's embed uses 3
// static summary fields (User, In this server, Total matching events) plus
// one field per entry plus, when the result is truncated, a "Note" field.
// This test exists specifically because that math was wrong once already -
// MAX_HISTORY_ENTRIES was 25 with no room reserved for the other fields,
// and Discord rejected the embed in production the first time someone
// actually requested a large history. If this constant is ever changed
// without re-checking the arithmetic, this test fails immediately instead
// of waiting for someone to hit it live.
const DISCORD_MAX_EMBED_FIELDS = 25
const STATIC_HISTORY_FIELDS = 3 // User, In this server, Total matching events
const NOTE_FIELD = 1 // shown when the result is truncated

test('/history: worst-case field count (max entries + all static fields + note) never exceeds Discord\'s embed field cap', () => {
  const worstCase = STATIC_HISTORY_FIELDS + MAX_HISTORY_ENTRIES + NOTE_FIELD
  assert.ok(
    worstCase <= DISCORD_MAX_EMBED_FIELDS,
    `worst-case field count is ${worstCase}, which exceeds Discord's ${DISCORD_MAX_EMBED_FIELDS}-field embed cap`,
  )
})

test('/unwarn takes a required positive integer id and an optional ephemeral flag', () => {
  const json = unwarnCommand.toJSON() as any
  assert.equal(json.name, 'unwarn')
  assert.ok(json.description.length <= 100)
  const [id, ephemeral] = json.options
  assert.deepEqual([id.name, id.type, id.required, id.min_value], ['id', 4, true, 1])
  assert.deepEqual([ephemeral.name, ephemeral.type, !!ephemeral.required], ['ephemeral', 5, false])
  assert.equal(json.options.length, 2)
})

test('/unwarn is registered with Discord and listed in /help', () => {
  assert.ok(fs.readFileSync(new URL('../src/register-commands.ts', import.meta.url), 'utf8').includes('unwarnCommand.toJSON()'))
  assert.ok(fs.readFileSync(new URL('../src/help.ts', import.meta.url), 'utf8').includes('unwarnCommand'))
})

test('/automod has an ads subcommand that takes a required boolean', () => {
  const subs = (automodCommand.toJSON() as any).options as any[]
  const ads = subs.find((o) => o.name === 'ads')
  assert.ok(ads, 'ads subcommand present')
  assert.ok(ads.description.length <= 100)
  assert.deepEqual(ads.options.map((o: any) => [o.name, o.type, o.required]), [['enabled', 5, true]])
})

test('/automod has a spam toggle and an owner-only modlimit with a bounded integer', () => {
  const subs = (automodCommand.toJSON() as any).options as any[]
  const spam = subs.find((o) => o.name === 'spam')
  assert.deepEqual(spam.options.map((o: any) => [o.name, o.type, o.required]), [['enabled', 5, true]])
  const limit = subs.find((o) => o.name === 'modlimit')
  assert.deepEqual(limit.options.map((o: any) => [o.name, o.type, o.required, o.min_value, o.max_value]), [['limit', 4, true, 0, 50]])
  for (const sub of [spam, limit]) {
    assert.ok(sub.description.length <= 100, sub.name)
    for (const o of sub.options) assert.ok(o.description.length <= 100, o.name)
  }
  assert.ok(limit.description.includes('owner'))
})

test('/case importfile takes a required attachment and an optional dry run, next to the audit log import', () => {
  const json = caseCommand.toJSON() as any
  const sub = json.options.find((o: any) => o.name === 'importfile')
  assert.deepEqual(sub.options.map((o: any) => [o.name, o.type, o.required ?? false]), [['file', 11, true], ['dry_run', 5, false], ['timezone', 3, false]])
  assert.ok(sub.description.length <= 100)
  assert.match(sub.description, /Dyno/, 'the description says which source is supported')
  for (const o of sub.options) assert.ok(o.description.length <= 100, o.name)
  assert.ok(json.options.some((o: any) => o.name === 'import'), 'the audit log import is still there')
})

test('/reactionrole has add, remove and list, needs Manage Roles by default, and keeps every description inside the limit', () => {
  const json = reactionRoleCommand.toJSON() as any
  assert.equal(json.default_member_permissions, String(1n << 28n), 'Manage Roles')
  const subs = new Map<string, any>(json.options.map((o: any) => [o.name, o]))
  assert.deepEqual([...subs.keys()], ['add', 'remove', 'list'])

  const shape = (name: string) => subs.get(name).options?.map((o: any) => [o.name, o.type, o.required ?? false]) ?? []
  assert.deepEqual(shape('add'), [['message', 3, true], ['emoji', 3, true], ['role', 8, true], ['exclusive', 5, false]])
  assert.deepEqual(shape('remove'), [['message', 3, true], ['emoji', 3, true]])
  assert.deepEqual(shape('list'), [])

  for (const sub of subs.values()) {
    assert.ok(sub.description.length <= 100, sub.name)
    for (const o of sub.options ?? []) assert.ok(o.description.length <= 100, o.name)
  }
})

test('/wordfilter addwords takes required words and label, then the optional conversion settings', () => {
  const subs = (wordFilterCommand.toJSON() as any).options as any[]
  const sub = subs.find((o) => o.name === 'addwords')
  assert.ok(sub, 'addwords subcommand present')
  assert.ok(sub.description.length <= 100)
  assert.deepEqual(
    sub.options.map((o: any) => [o.name, o.type, !!o.required]),
    [['words', 3, true], ['label', 3, true], ['leet', 5, false], ['gap', 5, false], ['repeat', 4, false], ['boundaries', 5, false]],
  )
  for (const o of sub.options) assert.ok(o.description.length <= 100, o.name)
  const repeat = sub.options.find((o: any) => o.name === 'repeat')
  assert.deepEqual([repeat.min_value, repeat.max_value], [0, 5])
  assert.ok(sub.options[0].max_length <= 6000)
})

test('/wordfilter keeps its description within Discord\'s limit and /help stays under the embed field cap', () => {
  assert.ok((wordFilterCommand.toJSON() as any).description.length <= 100)
  for (const field of buildHelpEmbed().data.fields ?? []) assert.ok(field.value.length <= 1024, field.name)
})

test('/ban takes an optional appeal boolean and an optional duration, and /kick has no appeal option', () => {
  const banOptions = (banCommand.toJSON() as any).options as any[]
  const appeal = banOptions.find((o) => o.name === 'appeal')
  assert.ok(appeal, 'ban has an appeal option')
  assert.equal(appeal.type, 5)
  assert.equal(!!appeal.required, false)
  assert.ok(appeal.description.length <= 100)

  const duration = banOptions.find((o) => o.name === 'duration')
  assert.ok(duration, 'ban has a duration option')
  assert.equal(duration.type, 3)
  assert.equal(!!duration.required, false)
  assert.ok(duration.description.length <= 100)

  const kickOptions = (kickCommand.toJSON() as any).options as any[]
  assert.equal(kickOptions.find((o) => o.name === 'appeal'), undefined)
})

test('/note has add, list and remove, needs Moderate Members by default, and keeps every description inside the limit', () => {
  const json = noteCommand.toJSON() as any
  assert.equal(json.default_member_permissions, String(1n << 40n), 'Moderate Members')
  const subs = new Map<string, any>(json.options.map((o: any) => [o.name, o]))
  assert.deepEqual([...subs.keys()], ['add', 'list', 'remove'])
  assert.deepEqual(subs.get('add').options.map((o: any) => [o.name, o.type, o.required, o.max_length]), [['user', 6, true, undefined], ['text', 3, true, NOTE_MAX_LENGTH]])
  assert.deepEqual(subs.get('list').options.map((o: any) => [o.name, o.type, !!o.required, o.min_value]), [['user', 6, true, undefined], ['page', 4, false, 1]])
  assert.deepEqual(subs.get('remove').options.map((o: any) => [o.name, o.type, o.required, o.min_value]), [['id', 4, true, 1]])
  for (const sub of subs.values()) {
    assert.ok(sub.description.length <= 100, sub.name)
    for (const o of sub.options) assert.ok(o.description.length <= 100, o.name)
  }
})

test('a full page of notes fits inside one embed description', () => {
  const header = '**#9999999** | <@1234567890123456789> | <t:1795753112:f>\n'.length
  assert.ok(NOTES_PER_PAGE * (header + NOTE_MAX_LENGTH) + (NOTES_PER_PAGE - 1) * 2 <= 4096)
})

test('/appeal has submit with a bounded reason and an optional id, and a status subcommand', () => {
  const json = appealCommand.toJSON() as any
  assert.equal(json.default_member_permissions ?? null, null)
  const submit = json.options.find((o: any) => o.name === 'submit')
  const reason = submit.options.find((o: any) => o.name === 'reason')
  assert.deepEqual([reason.type, reason.required, reason.min_length, reason.max_length], [3, true, APPEAL_TEXT_MIN, APPEAL_TEXT_MAX])
  const id = submit.options.find((o: any) => o.name === 'id')
  assert.deepEqual([id.type, !!id.required], [4, false])
  assert.ok(json.options.some((o: any) => o.name === 'status'))
  for (const sub of json.options) {
    assert.ok(sub.description.length <= 100, sub.name)
    for (const o of sub.options ?? []) assert.ok(o.description.length <= 100, o.name)
  }
})

test('/config can set and clear the appeals server', () => {
  const subs = (configCommand.toJSON() as any).options as any[]
  const set = subs.find((o) => o.name === 'setappealserver')
  assert.deepEqual(set.options.map((o: any) => [o.name, o.type, o.required]), [['invite', 3, true]])
  assert.ok(subs.some((o) => o.name === 'clearappealserver'))
  for (const sub of subs) assert.ok(sub.description.length <= 100, sub.name)
})

const commandExports = Object.entries(allCommands).filter(
  ([, v]) => typeof (v as any)?.toJSON === 'function' && typeof (v as any)?.name === 'string',
) as Array<[string, { name: string; description: string }]>

test('every command defined in commands.ts is listed in /help', () => {
  assert.ok(commandExports.length > 20)
  const help = JSON.stringify(buildHelpEmbed().toJSON())
  const missing = commandExports.filter(([, c]) => !help.includes('`/' + c.name + '`')).map(([key]) => key)
  assert.deepEqual(missing, [])
})

test('every command defined in commands.ts is registered by register-commands.ts', () => {
  const registrar = fs.readFileSync(new URL('../src/register-commands.ts', import.meta.url), 'utf8')
  const missing = commandExports.filter(([key]) => !registrar.includes(`${key}.toJSON()`)).map(([key]) => key)
  assert.deepEqual(missing, [])
})

test('every command description fits the 100 character limit, so /help and registration agree', () => {
  for (const [key, c] of commandExports) assert.ok(c.description.length <= 100, `${key}: ${c.description.length}`)
})

test('/help links the source, and SOURCE_URL points it at a fork', () => {
  const saved = process.env.SOURCE_URL
  try {
    delete process.env.SOURCE_URL
    assert.ok(buildHelpEmbed().data.description?.includes(DEFAULT_SOURCE_URL))
    process.env.SOURCE_URL = 'https://example.com/fork'
    assert.ok(buildHelpEmbed().data.description?.includes('https://example.com/fork'))
  } finally {
    if (saved === undefined) delete process.env.SOURCE_URL
    else process.env.SOURCE_URL = saved
  }
})