import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { initDb } from '../src/db.js'

import { botSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

function between(start: string, end: string): string {
  const from = src.indexOf(start)
  assert.ok(from >= 0, `expected index.ts to contain: ${start}`)
  const to = src.indexOf(end, from)
  assert.ok(to > from, `expected ${end} after ${start}`)
  return src.slice(from, to)
}

const handler = (name: string) => fs.readFileSync(new URL(`../src/handlers/${name}.ts`, import.meta.url), 'utf8')

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-notes-'))
  return { dir, file: path.join(dir, 'data.sqlite') }
}

const note = (guild: string, user: string, content: string, at: number, author = 'mod') =>
  ({ guild_id: guild, user_id: user, author_id: author, content, created_at_ms: at })

test('notes are listed newest first, paged, and counted per user', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  for (let i = 1; i <= 7; i++) d.addModNote(note('g', 'u', `note ${i}`, i * 1000))
  const first = d.listModNotes.all('g', 'u', 5, 0) as Array<{ content: string }>
  const second = d.listModNotes.all('g', 'u', 5, 5) as Array<{ content: string }>
  assert.deepEqual(first.map((n) => n.content), ['note 7', 'note 6', 'note 5', 'note 4', 'note 3'])
  assert.deepEqual(second.map((n) => n.content), ['note 2', 'note 1'])
  assert.equal((d.countModNotes.get('g', 'u') as { count: number }).count, 7)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('notes with the same timestamp keep a stable newest-first order', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  d.addModNote(note('g', 'u', 'first', 5000))
  d.addModNote(note('g', 'u', 'second', 5000))
  const rows = d.listModNotes.all('g', 'u', 10, 0) as Array<{ content: string }>
  assert.deepEqual(rows.map((n) => n.content), ['second', 'first'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('notes never leak across users or servers', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  d.addModNote(note('g1', 'u1', 'a', 1))
  d.addModNote(note('g1', 'u2', 'b', 2))
  d.addModNote(note('g2', 'u1', 'c', 3))
  assert.deepEqual((d.listModNotes.all('g1', 'u1', 10, 0) as Array<{ content: string }>).map((n) => n.content), ['a'])
  assert.equal((d.countModNotes.get('g2', 'u2') as { count: number }).count, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a note can only be deleted from its own server', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  const id = d.addModNote(note('g1', 'u', 'keep me', 1))
  assert.equal(d.deleteModNote.run(id, 'g2').changes, 0)
  assert.ok(d.getModNote.get(id))
  assert.equal(d.deleteModNote.run(id, 'g1').changes, 1)
  assert.equal(d.getModNote.get(id), undefined)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('notes outlive the user leaving, and survive reopening the database', () => {
  const { dir, file } = tmpDb()
  initDb(file).addModNote(note('g', 'gone', 'was trouble', 1))
  const again = initDb(file)
  assert.equal((again.countModNotes.get('g', 'gone') as { count: number }).count, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a v8 database upgrades to the latest schema with a backup and gains the notes table', () => {
  const { dir, file } = tmpDb()
  const first = initDb(file)
  first.addModNote(note('g', 'u', 'x', 1))
  const raw = new Database(file)
  raw.exec('DROP TABLE mod_notes')
  raw.pragma('user_version = 8')
  raw.close()
  const upgraded = initDb(file)
  upgraded.addModNote(note('g', 'u', 'after upgrade', 2))
  assert.equal((upgraded.countModNotes.get('g', 'u') as { count: number }).count, 1)
  assert.ok(fs.readdirSync(dir).some((f) => /premigrate-v8-to-v\d+/.test(f)))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/note needs Moderate Members before it does anything, and only the author or Manage Server can remove', () => {
  const block = handler('note')
  assert.ok(block.indexOf('ModerateMembers') >= 0 && block.indexOf('ModerateMembers') < block.indexOf('const sub ='))
  assert.ok(block.includes('note.guild_id !== guild.id'))
  assert.ok(block.includes('note.author_id !== interaction.user.id'))
  assert.ok(block.includes('PermissionsBitField.Flags.ManageGuild'))
})

test('every /note reply is ephemeral', () => {
  const block = handler('note')
  const replies = block.split('interaction.reply(').length - 1
  assert.ok(replies >= 5)
  assert.equal(block.split('MessageFlags.Ephemeral').length - 1, replies)
})

test('the note text is never sent to a log channel', () => {
  const block = handler('note')
  for (const title of ['Mod Note Added', 'Mod Note Removed']) {
    const at = block.indexOf(`logModAction(guild.id, '${title}'`)
    assert.ok(at >= 0, title)
    const call = block.slice(at, block.indexOf(']', at))
    assert.ok(!/text|content/.test(call), `${title} does not carry the note text`)
  }
})

test('/history and /userinfo only show notes to a moderator on an ephemeral reply', () => {
  const history = handler('history')
  assert.ok(history.indexOf('if (ephemeral)') >= 0 && history.indexOf('if (ephemeral)') < history.indexOf('countModNotes.get'))
  assert.ok(history.includes('ModerateMembers'))

  const userinfo = fs.readFileSync(new URL('../src/handlers/userinfo.ts', import.meta.url), 'utf8')
  const guard = userinfo.indexOf('ephemeral && actor.permissions.has(PermissionsBitField.Flags.ModerateMembers)')
  assert.ok(guard >= 0 && userinfo.indexOf('countModNotes.get', guard) > guard)
})

test('member logging is opt-in, skips uncached members, ignores the bot itself, and never audits when nothing is logged', () => {
  assert.ok(after('async function getMemberLogChannel', 250).includes('getLogOverrides(guildId).members'))
  assert.ok(after("client.on('guildMemberUpdate'", 300).includes('oldMember.partial'))
  assert.ok(after('async function logMemberLeave', 160).includes('client.user?.id'))
  const role = after('async function logRoleChange', 260)
  assert.ok(role.indexOf('getMemberLogChannel') >= 0 && role.indexOf('getMemberLogChannel') < role.indexOf('findRoleChangeActor'))
})

test('every member log ends with the id and time stamp', () => {
  const send = after('async function sendMemberLog', 900)
  assert.ok(send.includes('memberLogStamp(user.id)'))
  assert.ok(after('const memberLogStamp', 200).includes('<t:'))
})
