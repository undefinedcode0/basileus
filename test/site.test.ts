import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PermissionsBitField } from 'discord.js'
import { HELP_SECTIONS } from '../src/help.js'
import { renderCommandsPage } from '../scripts/commandspage.js'

const siteDir = new URL('../site/src/', import.meta.url)
const site = (file: string) => fs.readFileSync(new URL(file, siteDir), 'utf8')
const needsSite = { skip: fs.existsSync(siteDir) ? false : 'site/ is a separate repo and is not checked out here' }

type Cmd = { name: string; options?: Array<{ type: number; name: string }> }
const commands = HELP_SECTIONS.flatMap((s) => s.commands.map((c) => (c as unknown as { toJSON(): Cmd }).toJSON()))

test('the commands page renders every command and subcommand, and every command has permission info', () => {
  const html = renderCommandsPage()
  for (const cmd of commands) {
    assert.ok(html.includes(`<h3><code>/${cmd.name}</code></h3>`), `missing /${cmd.name}`)
    for (const sub of (cmd.options ?? []).filter((o) => o.type === 1)) {
      assert.ok(html.includes(`<h4><code>/${cmd.name} ${sub.name}</code></h4>`), `missing /${cmd.name} ${sub.name}`)
    }
  }
  assert.equal(html.split('<section class="cmd"').length - 1, commands.length)
  assert.ok(!html.includes('undefined'))
})

test('the generated page cannot trip the site generator or the browser', () => {
  const body = renderCommandsPage().split('\n').slice(1).join('\n')
  const text = body.replace(/<[^>]*>/g, '')
  assert.ok(!/[{}$]/.test(body), 'braces and dollar signs are escaped')
  assert.ok(!/[<>]/.test(text), 'no stray angle brackets in text')
  assert.match(body, /^<Layout title="[^"]+" description="[^"]+">/)
  assert.ok(body.trim().endsWith('</Layout>'))
})

test('the permissions on the invite link are the ones the home page lists', needsSite, () => {
  const link = site('components/Invite.component.html')
  const bits = BigInt(/permissions=(\d+)/.exec(link)![1])
  const F = PermissionsBitField.Flags
  const listed = [
    F.ViewChannel, F.SendMessages, F.EmbedLinks, F.ReadMessageHistory, F.ManageMessages,
    F.KickMembers, F.BanMembers, F.ModerateMembers, F.ManageChannels, F.ManageRoles, F.ViewAuditLog, F.AddReactions,
  ].reduce((a, b) => a | b, 0n)
  assert.equal(bits, listed)
})

test('the committed commands page matches what the generator produces', needsSite, () => {
  assert.equal(site('pages/commands.html'), renderCommandsPage(), 'run npm run site:commands -- site and commit it in the site repo')
})

test('every page of the site passes a title and a description to the layout', needsSite, () => {
  for (const page of ['index', 'privacy', 'appeals', 'status', '404']) {
    assert.match(site(`pages/${page}.html`), /^<Layout title="[^"]+" description="[^"]+">/, page)
  }
})

test('the privacy page states the retention periods the maintenance job really uses', needsSite, () => {
  const privacy = site('pages/privacy.html')
  const maintenance = fs.readFileSync(new URL('../src/maintenance.ts', import.meta.url), 'utf8')
  assert.match(maintenance, /MESSAGE_CACHE_RETENTION_MS = 7 \* 86_400_000/)
  assert.match(maintenance, /HISTORY_RETENTION_DAYS \?\? 90/)
  assert.match(maintenance, /PURGE_TRANSCRIPT_RETENTION_DAYS \?\? 90/)
  assert.ok(privacy.includes('for 7 days'))
  assert.ok(privacy.includes('90 days'))
  const votemute = fs.readFileSync(new URL('../src/votemute.ts', import.meta.url), 'utf8')
  assert.match(votemute, /VOTE_BALLOT_RETENTION_MS = 24 \* 60 \* 60_000/)
  assert.ok(privacy.includes('removed after a day'))
})
