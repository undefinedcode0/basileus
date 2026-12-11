import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ChannelType, Colors, PermissionsBitField } from 'discord.js'

// the modules under test use the shared store and client, so point the store at a temp file before loading them
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'votemute-flow-'))
process.env.DB_PATH = path.join(dir, 'flow.sqlite')
const { client } = await import('../src/client.js')
const { store } = await import('../src/store.js')
const { handleVoteReaction } = await import('../src/voteevents.js')
const { handleVoteMuteButton } = await import('../src/buttons.js')

const F = PermissionsBitField.Flags
const RED = '🚩'
const GREEN = '✅'
let seq = 0

type Opts = { perms?: bigint[]; joinedHoursAgo?: number; position?: number; disabled?: boolean; moderatable?: boolean }

function fakeMember(guild: any, id: string, o: Opts = {}) {
  const perms = new Set(o.perms ?? [])
  const m: any = {
    id,
    guild,
    failTimeout: false,
    timeouts: [] as Array<number | null>,
    disabled: o.disabled ?? false,
    user: {
      id,
      username: `name-${id}`,
      bot: false,
      dms: [] as string[],
      send: async (text: string) => {
        m.user.dms.push(text)
        return {}
      },
    },
    joinedTimestamp: Date.now() - (o.joinedHoursAgo ?? 100) * 3_600_000,
    permissions: { has: (flag: bigint) => perms.has(flag) },
    roles: { highest: { position: o.position ?? 1 } },
    moderatable: o.moderatable ?? true,
    isCommunicationDisabled: () => m.disabled,
    timeout: async (ms: number | null) => {
      if (m.failTimeout) throw new Error('Missing Permissions')
      m.timeouts.push(ms)
      m.disabled = ms !== null
    },
  }
  client.users.cache.set(id, m.user)
  return m
}

function makeWorld(settings: Record<string, unknown> = {}) {
  const n = ++seq
  const gid = `g${n}`
  const members = new Map<string, any>()
  const logSent: any[] = []
  const guild: any = {
    id: gid,
    name: 'Test Server',
    ownerId: 'owner',
    members: {
      me: { roles: { highest: { position: 50 } }, permissions: { has: () => true } },
      fetch: async (id: string) => {
        const m = members.get(id)
        if (!m) throw new Error('Unknown Member')
        return m
      },
    },
    emojis: { cache: new Map() },
  }
  const logChannel: any = {
    id: `log${n}`,
    type: ChannelType.GuildText,
    send: async (payload: any) => {
      logSent.push(payload)
      return { id: `rev${logSent.length}` }
    },
  }
  client.guilds.cache.set(gid, guild)
  client.channels.cache.set(logChannel.id, logChannel)
  store.updateGuildSettings(gid, { log_channel_id: logChannel.id, votemute_enabled: 1, votemute_threshold: 3, ...settings } as any)
  return {
    gid,
    guild,
    logSent,
    channelId: `chan${n}`,
    add: (id: string, o?: Opts) => {
      const m = fakeMember(guild, id, o)
      members.set(id, m)
      return m
    },
  }
}

type World = ReturnType<typeof makeWorld>

function makeMessage(w: World, author: any, o: { ageMs?: number; content?: string; parentId?: string; authorBot?: boolean } = {}) {
  const id = `msg${++seq}`
  const sent: string[] = []
  const removals: string[] = []
  const reactions = new Map<string, any>()
  for (const name of [RED, GREEN]) {
    reactions.set(name, {
      emoji: { id: null, name },
      users: { remove: async (userId: string) => void removals.push(`${userId}:${name}`) },
    })
  }
  return {
    id,
    guildId: w.gid,
    guild: w.guild,
    partial: false,
    content: o.content ?? 'you are all idiots',
    createdTimestamp: Date.now() - (o.ageMs ?? 60_000),
    author: { id: author.id, bot: o.authorBot ?? false, username: author.user.username },
    channel: {
      id: w.channelId,
      parentId: o.parentId ?? 'cat1',
      isSendable: () => true,
      send: async (text: string) => {
        sent.push(text)
        return { delete: async () => {} }
      },
    },
    reactions: { cache: reactions },
    sent,
    removals,
  } as any
}

const vote = (message: any, voter: any, emoji: { id: string | null; name: string } | string, adding = true) =>
  handleVoteReaction(
    { emoji: typeof emoji === 'string' ? { id: null, name: emoji } : emoji, message } as any,
    { id: voter.id, bot: voter.user.bot } as any,
    adding,
  )

const rowFor = (w: World, message: any) => store.getVoteMuteForMessage.get(w.gid, message.id) as { id: number; status: string } | undefined
const ballots = (message: any) => store.listVoteBallots.all(message.id) as Array<{ user_id: string; vote: string }>

function voters(w: World, count: number, o?: Opts) {
  return Array.from({ length: count }, (_, i) => w.add(`voter${++seq}-${i}`, o))
}

test('three eligible mute votes time the author out, tell them, and post a review with the buttons', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  const [v1, v2, v3, v4] = voters(w, 4)
  const msg = makeMessage(w, troll)

  await vote(msg, v1, RED)
  await vote(msg, v2, RED)
  assert.deepEqual(troll.timeouts, [], 'two votes are not enough')
  assert.equal(w.logSent.length, 0)

  await vote(msg, v3, RED)
  assert.deepEqual(troll.timeouts, [600_000])
  assert.equal(troll.user.dms.length, 1)
  assert.match(troll.user.dms[0], /voted to mute you/)
  assert.equal(msg.sent.length, 1)
  assert.match(msg.sent[0], /muted for 10 minutes by a member vote/)

  assert.equal(w.logSent.length, 1)
  const post = w.logSent[0]
  assert.match(post.embeds[0].toJSON().title, /^Vote Mute #\d+ - 10m Timeout$/)
  assert.deepEqual(post.components[0].toJSON().components.map((b: any) => [b.label, b.style]), [['Uphold', 2], ['Overturn', 3], ['Jump to Context', 5]])

  const found = rowFor(w, msg)!
  const stored = store.getVoteMute.get(found.id) as any
  assert.equal(stored.status, 'pending')
  assert.deepEqual(JSON.parse(stored.red_voters).sort(), [v1.id, v2.id, v3.id].sort())
  assert.equal(stored.review_message_id, 'rev1')

  await vote(msg, v4, RED)
  assert.equal(troll.timeouts.length, 1, 'later votes on a settled message do nothing')
  assert.equal(w.logSent.length, 1)
})

test('mute votes also need twice as many as keep votes', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  const [g1, g2, r1, r2, r3, r4] = voters(w, 6)
  const msg = makeMessage(w, troll)
  await vote(msg, g1, GREEN)
  await vote(msg, g2, GREEN)
  await vote(msg, r1, RED)
  await vote(msg, r2, RED)
  await vote(msg, r3, RED)
  assert.deepEqual(troll.timeouts, [], '3 against 2 is under the 2 to 1 rule')
  await vote(msg, r4, RED)
  assert.deepEqual(troll.timeouts, [600_000], '4 against 2 is enough')
  const stored = store.getVoteMute.get(rowFor(w, msg)!.id) as any
  assert.equal(JSON.parse(stored.green_voters).length, 2, 'the keep voters are on the record too')
})

test('each person has one vote: switching sides replaces it and taking a vote back removes only that side', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  const [a, b, c] = voters(w, 3)
  const msg = makeMessage(w, troll)

  await vote(msg, a, RED)
  await vote(msg, a, GREEN)
  assert.deepEqual(ballots(msg), [{ user_id: a.id, vote: 'green' }])
  assert.ok(msg.removals.includes(`${a.id}:${RED}`), 'the earlier red reaction is taken down')

  await vote(msg, b, RED)
  await vote(msg, b, RED, false)
  assert.deepEqual(ballots(msg), [{ user_id: a.id, vote: 'green' }], 'unvoting removes the ballot')

  await vote(msg, c, RED)
  await vote(msg, c, GREEN, false)
  assert.deepEqual(ballots(msg).filter((x) => x.user_id === c.id), [{ user_id: c.id, vote: 'red' }], 'removing the other emoji leaves a real vote alone')
})

test('votes from new members, bots, the author and on bot messages are not counted', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  const young = w.add('young', { joinedHoursAgo: 1 })
  const bot = w.add('bot')
  bot.user.bot = true
  const [real] = voters(w, 1)
  const msg = makeMessage(w, troll)
  await vote(msg, young, RED)
  await vote(msg, bot, RED)
  await vote(msg, troll, RED)
  assert.deepEqual(ballots(msg), [], 'none of them left a ballot')
  await vote(msg, real, RED)
  assert.equal(ballots(msg).length, 1)

  const botMsg = makeMessage(w, troll, { authorBot: true })
  await vote(botMsg, real, RED)
  assert.deepEqual(ballots(botMsg), [])
})

test('staff, admins and anyone above the bot cannot be vote-muted', async () => {
  const w = makeWorld()
  const cases: Array<[string, Opts]> = [
    ['staff', { perms: [F.ManageMessages] }],
    ['admin', { perms: [F.Administrator] }],
    ['server manager', { perms: [F.ManageGuild] }],
    ['above the bot', { position: 60 }],
  ]
  for (const [label, o] of cases) {
    const target = w.add(`immune-${label}`, o)
    const msg = makeMessage(w, target)
    for (const v of voters(w, 4)) await vote(msg, v, RED)
    assert.deepEqual(target.timeouts, [], label)
    assert.equal(rowFor(w, msg), undefined, `${label}: no record either`)
  }
  assert.equal(w.logSent.length, 0)
})

test('someone who is already timed out is left alone', async () => {
  const w = makeWorld()
  const troll = w.add('troll', { disabled: true })
  const msg = makeMessage(w, troll)
  for (const v of voters(w, 3)) await vote(msg, v, RED)
  assert.deepEqual(troll.timeouts, [])
  assert.equal(rowFor(w, msg), undefined)
})

test('the same person cannot be vote-muted again within the cooldown', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  const first = makeMessage(w, troll)
  for (const v of voters(w, 3)) await vote(first, v, RED)
  assert.equal(troll.timeouts.length, 1)

  troll.disabled = false
  const second = makeMessage(w, troll)
  for (const v of voters(w, 3)) await vote(second, v, RED)
  assert.equal(troll.timeouts.length, 1, 'no second mute')
  assert.equal(rowFor(w, second), undefined)
})

test('the circuit breaker stops a brigade, says so once, and mutes nobody', async () => {
  const w = makeWorld()
  for (let i = 0; i < 4; i++) {
    store.claimVoteMute.run({
      guild_id: w.gid,
      channel_id: w.channelId,
      message_id: `earlier${i}`,
      target_id: `earlier-target${i}`,
      target_tag: 'earlier',
      content: 'x',
      red_voters: '[]',
      green_voters: '[]',
      status: 'pending',
      created_at_ms: Date.now() - 60_000,
      ends_at_ms: Date.now() + 60_000,
    })
  }
  const troll = w.add('troll')
  const msg = makeMessage(w, troll)
  for (const v of voters(w, 3)) await vote(msg, v, RED)
  assert.deepEqual(troll.timeouts, [])
  assert.equal(rowFor(w, msg)!.status, 'blocked')
  assert.equal(w.logSent.length, 1)
  assert.match(w.logSent[0].embeds[0].toJSON().title, /^Vote Mute Paused - #\d+$/)
  assert.deepEqual(w.logSent[0].components[0].toJSON().components.map((b: any) => b.label), ['Jump to Context'], 'nothing to decide on a paused one')

  const troll2 = w.add('troll2')
  const msg2 = makeMessage(w, troll2)
  for (const v of voters(w, 3)) await vote(msg2, v, RED)
  assert.equal(rowFor(w, msg2)!.status, 'blocked', 'still blocked')
  assert.equal(w.logSent.length, 1, 'but the moderators are not alerted twice in the same hour')
})

test('two votes that arrive together still mute once', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  const [a, b, c, d] = voters(w, 4)
  const msg = makeMessage(w, troll)
  await vote(msg, a, RED)
  await vote(msg, b, RED)
  await Promise.all([vote(msg, c, RED), vote(msg, d, RED)])
  assert.equal(troll.timeouts.length, 1)
  assert.equal(troll.user.dms.length, 1)
  assert.equal(w.logSent.length, 1)
  assert.equal((store.countRecentVoteMutes.get(w.gid, 0) as { count: number }).count, 1)
})

test('nothing happens when the feature is off, in an exempt channel, on an old message, or with nowhere to review', async () => {
  const off = makeWorld({ votemute_enabled: 0 })
  const offTroll = off.add('troll')
  const offMsg = makeMessage(off, offTroll)
  for (const v of voters(off, 3)) await vote(offMsg, v, RED)
  assert.deepEqual([offTroll.timeouts, ballots(offMsg)], [[], []])

  const exempt = makeWorld()
  const exTroll = exempt.add('troll')
  const exMsg = makeMessage(exempt, exTroll)
  store.addAutomodExemption(exempt.gid, 'votemute', exempt.channelId)
  for (const v of voters(exempt, 3)) await vote(exMsg, v, RED)
  assert.deepEqual([exTroll.timeouts, ballots(exMsg)], [[], []])

  const parentExempt = makeWorld()
  const peTroll = parentExempt.add('troll')
  const peMsg = makeMessage(parentExempt, peTroll, { parentId: 'forum1' })
  store.addAutomodExemption(parentExempt.gid, 'votemute', 'forum1')
  for (const v of voters(parentExempt, 3)) await vote(peMsg, v, RED)
  assert.deepEqual(peTroll.timeouts, [], 'a thread inherits its parent channel exemption')

  const old = makeWorld()
  const oldTroll = old.add('troll')
  const oldMsg = makeMessage(old, oldTroll, { ageMs: 3 * 3_600_000 })
  for (const v of voters(old, 3)) await vote(oldMsg, v, RED)
  assert.deepEqual([oldTroll.timeouts, ballots(oldMsg)], [[], []])

  const noLog = makeWorld({ log_channel_id: null })
  const nlTroll = noLog.add('troll')
  const nlMsg = makeMessage(noLog, nlTroll)
  for (const v of voters(noLog, 3)) await vote(nlMsg, v, RED)
  assert.deepEqual(nlTroll.timeouts, [], 'a mute nobody can review is never applied')
  assert.equal(rowFor(noLog, nlMsg), undefined)
})

test('custom emojis replace the defaults, and the defaults stop counting', async () => {
  const w = makeWorld({ votemute_red_emoji: '<:redflag:123456789012345678>', votemute_green_emoji: '<:greenflag:223456789012345678>' })
  const troll = w.add('troll')
  const [a, b, c, d] = voters(w, 4)
  const msg = makeMessage(w, troll)
  await vote(msg, a, RED)
  assert.deepEqual(ballots(msg), [], 'the default flag no longer counts')
  await vote(msg, a, { id: '123456789012345678', name: 'redflag' })
  await vote(msg, b, { id: '123456789012345678', name: 'redflag' })
  await vote(msg, c, { id: '223456789012345678', name: 'greenflag' })
  assert.deepEqual(ballots(msg).map((x) => x.vote), ['red', 'red', 'green'])
  assert.equal(troll.timeouts.length, 0, '2 mute votes are under the threshold of 3')
  await vote(msg, d, { id: '123456789012345678', name: 'redflag' })
  assert.equal(troll.timeouts.length, 1, '3 against 1 meets both the threshold and the 2 to 1 rule')
})

test('a timeout that fails is recorded as failed and reported, and nobody is told they were muted', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  troll.failTimeout = true
  const msg = makeMessage(w, troll)
  for (const v of voters(w, 3)) await vote(msg, v, RED)
  assert.equal(rowFor(w, msg)!.status, 'failed')
  assert.equal(troll.user.dms.length, 0)
  assert.equal(msg.sent.length, 0)
  assert.equal(w.logSent.length, 1)
  assert.match(w.logSent[0].embeds[0].toJSON().title, /^Vote Mute Failed - #\d+$/)
})

async function mutedWorld() {
  const w = makeWorld()
  const troll = w.add('troll')
  const msg = makeMessage(w, troll)
  for (const v of voters(w, 3)) await vote(msg, v, RED)
  const id = rowFor(w, msg)!.id
  return { w, troll, msg, id }
}

function fakeButton(w: World, customId: string, o: { allowed?: boolean; guildId?: string } = {}) {
  const replies: any[] = []
  const edits: any[] = []
  const state = { deferred: false }
  const interaction: any = {
    customId,
    guildId: o.guildId ?? w.gid,
    guild: w.guild,
    user: { id: 'mod1', username: 'modone' },
    inGuild: () => true,
    memberPermissions: { has: () => o.allowed ?? true },
    reply: async (payload: any) => void replies.push(payload),
    deferUpdate: async () => void (state.deferred = true),
    editReply: async (payload: any) => void edits.push(payload),
  }
  return { interaction, replies, edits, state }
}

const replyTitle = (r: any) => r.embeds[0].toJSON().title

test('Overturn lifts the timeout, tells the member, and settles the review', async () => {
  const { w, troll, id } = await mutedWorld()
  const click = fakeButton(w, `votemute:overturn:${id}`)
  await handleVoteMuteButton(click.interaction)
  assert.equal(troll.timeouts.at(-1), null, 'the timeout was cleared')
  assert.equal(troll.disabled, false)
  assert.ok(troll.user.dms.some((t: string) => /overturned/.test(t)))
  const stored = store.getVoteMute.get(id) as any
  assert.deepEqual([stored.status, stored.resolved_by], ['overturned', 'mod1'])
  const embed = click.edits[0].embeds[0].toJSON()
  assert.equal(embed.color, Colors.Green)
  assert.ok(embed.fields.some((f: any) => f.name === 'Overturned' && /by <@mod1>/.test(f.value)))
  assert.ok(embed.fields.some((f: any) => f.name === 'Timeout' && f.value === 'Lifted'))
  assert.deepEqual(click.edits[0].components[0].toJSON().components.map((b: any) => b.label), ['Jump to Context'])
  assert.equal(click.state.deferred, true)

  const again = fakeButton(w, `votemute:uphold:${id}`)
  await handleVoteMuteButton(again.interaction)
  assert.equal(replyTitle(again.replies[0]), 'Already Handled')
  assert.equal((store.getVoteMute.get(id) as any).status, 'overturned', 'a second click changes nothing')
})

test('Uphold keeps the mute and records a warning against the member', async () => {
  const { w, troll, id } = await mutedWorld()
  const timeoutsBefore = troll.timeouts.length
  const click = fakeButton(w, `votemute:uphold:${id}`)
  await handleVoteMuteButton(click.interaction)
  assert.equal(troll.timeouts.length, timeoutsBefore, 'the timeout is left alone')
  assert.equal(troll.disabled, true)
  const warns = store.listWarns.all(w.gid, troll.id, 10) as Array<{ moderator_id: string; reason: string }>
  assert.equal(warns.length, 1)
  assert.deepEqual([warns[0].moderator_id, warns[0].reason], ['mod1', `Vote mute #${id} upheld`])
  const embed = click.edits[0].embeds[0].toJSON()
  assert.equal(embed.color, Colors.Red)
  assert.ok(embed.fields.some((f: any) => f.name === 'Upheld'))
  assert.ok(embed.fields.some((f: any) => f.name === 'Warning' && f.value === 'Recorded'))
  assert.equal((store.getVoteMute.get(id) as any).status, 'upheld')
})

test('only moderators can settle a review, and only for their own server', async () => {
  const { w, troll, id } = await mutedWorld()
  const denied = fakeButton(w, `votemute:overturn:${id}`, { allowed: false })
  await handleVoteMuteButton(denied.interaction)
  assert.equal(replyTitle(denied.replies[0]), 'Missing Permission')
  assert.equal((store.getVoteMute.get(id) as any).status, 'pending')
  assert.equal(troll.disabled, true)

  const elsewhere = fakeButton(w, `votemute:overturn:${id}`, { guildId: 'some-other-guild' })
  await handleVoteMuteButton(elsewhere.interaction)
  assert.equal(replyTitle(elsewhere.replies[0]), 'Not Found')
  assert.equal((store.getVoteMute.get(id) as any).status, 'pending')

  const unknown = fakeButton(w, 'votemute:overturn:999999')
  await handleVoteMuteButton(unknown.interaction)
  assert.equal(replyTitle(unknown.replies[0]), 'Not Found')

  const junk = fakeButton(w, 'votemute:nonsense')
  await handleVoteMuteButton(junk.interaction)
  assert.deepEqual([junk.replies.length, junk.edits.length], [0, 0], 'a malformed id is ignored')
})

test('Overturn on a member who already left still settles the review and says the timeout could not be lifted', async () => {
  const { w, id } = await mutedWorld()
  ;(w.guild.members as any).fetch = async () => {
    throw new Error('Unknown Member')
  }
  const click = fakeButton(w, `votemute:overturn:${id}`)
  await handleVoteMuteButton(click.interaction)
  assert.equal((store.getVoteMute.get(id) as any).status, 'overturned')
  const embed = click.edits[0].embeds[0].toJSON()
  assert.ok(embed.fields.some((f: any) => f.name === 'Timeout' && /Could not be lifted/.test(f.value)))
})

test('a moderator working from a stale read still cannot settle a review that was just settled', async () => {
  const { w, id } = await mutedWorld()
  const stale = { ...(store.getVoteMute.get(id) as any) }
  const first = fakeButton(w, `votemute:uphold:${id}`)
  await handleVoteMuteButton(first.interaction)
  assert.equal((store.getVoteMute.get(id) as any).status, 'upheld')

  // the second moderator's page was loaded before the first click landed
  const statement = store.getVoteMute as any
  const realGet = statement.get.bind(statement)
  let served = false
  statement.get = (...args: unknown[]) => {
    if (!served) {
      served = true
      return stale
    }
    return realGet(...args)
  }
  try {
    const second = fakeButton(w, `votemute:overturn:${id}`)
    await handleVoteMuteButton(second.interaction)
    assert.equal(replyTitle(second.replies[0]), 'Already Handled')
    assert.match(second.replies[0].embeds[0].toJSON().description, /Another moderator just handled/)
    assert.equal(second.edits.length, 0)
  } finally {
    delete statement.get
  }
  assert.equal((store.getVoteMute.get(id) as any).status, 'upheld', 'the first decision stands')
})

test('an old message is turned away before it is fetched, and a recent uncached one is fetched once and counted', async () => {
  const w = makeWorld()
  const troll = w.add('troll')
  const [a] = voters(w, 1)

  const old = makeMessage(w, troll, { ageMs: 5 * 3_600_000 })
  let oldFetches = 0
  old.partial = true
  old.fetch = async () => {
    oldFetches++
    return old
  }
  await vote(old, a, GREEN)
  await vote(old, a, RED)
  assert.equal(oldFetches, 0, 'no request is made for a message nobody can vote on')
  assert.deepEqual(ballots(old), [])

  const recent = makeMessage(w, troll)
  let recentFetches = 0
  const full = { ...recent, partial: false }
  recent.partial = true
  recent.fetch = async () => {
    recentFetches++
    return full
  }
  await vote(recent, a, RED)
  assert.equal(recentFetches, 1)
  assert.deepEqual(ballots(recent), [{ user_id: a.id, vote: 'red' }])
})
