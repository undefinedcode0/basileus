import { type ButtonInteraction, ChannelType, type Guild, MessageFlags, type ModalSubmitInteraction, PermissionsBitField, RESTJSONErrorCodes, TextChannel } from 'discord.js'
import { APPEAL_APPROVED_DM, APPEAL_REJECTED_DM, type AppealRow, APPROVAL_INVITE_MAX_AGE_SECONDS, buildRejectModal, buildReviewEmbed, parseAppealCustomId, permissionForAction, permissionLabel } from './appeals.js'
import { decodeCasesId } from './casepager.js'
import { client } from './client.js'
import { embed } from './embed.js'
import { decodeFilterPageId } from './filterpager.js'
import { renderCasesPage, renderFilterPage } from './pagers.js'
import { store } from './store.js'
import { VOTE_MUTE_OVERTURNED_DM, type VoteMuteEmbedContext, type VoteMuteRow, buildVoteMuteButtons, buildVoteMuteEmbed, parseVoteMuteCustomId, resolveVoteEmojis } from './votemute.js'

const { getAppeal, resolveAppeal, revertAppeal, setAppealInvite, getVoteMute, resolveVoteMute, insertWarn, getGuildSettings } = store

async function createRejoinInvite(guild: Guild, appeal: AppealRow): Promise<string | null> {
  const me = guild.members.me
  const textChannels = guild.channels.cache.filter((c) => c.type === ChannelType.GuildText).map((c) => c as TextChannel)
  const candidates = [guild.rulesChannel, guild.systemChannel, ...textChannels].filter(
    (c): c is TextChannel => !!c && c.type === ChannelType.GuildText,
  )
  let tries = 0
  for (const channel of candidates) {
    if (tries >= 5) break
    if (me && !channel.permissionsFor(me)?.has(PermissionsBitField.Flags.CreateInstantInvite)) continue
    tries++
    const invite = await channel
      .createInvite({ maxUses: 1, maxAge: APPROVAL_INVITE_MAX_AGE_SECONDS, unique: true, reason: `Appeal #${appeal.id} approved` })
      .catch(() => null)
    if (invite) return invite.url
  }
  return null
}

type ReviewProblem = { title: string; text: string }

function reviewerProblem(interaction: ButtonInteraction | ModalSubmitInteraction, appeal: AppealRow | undefined): ReviewProblem | null {
  if (!appeal || !interaction.inGuild() || interaction.guildId !== appeal.guild_id) {
    return { title: 'Not Found', text: 'That appeal does not belong to this server.' }
  }
  if (!interaction.memberPermissions?.has(permissionForAction(appeal.action))) {
    return { title: 'Missing Permission', text: `You need the **${permissionLabel(appeal.action)}** permission to review this appeal.` }
  }
  if (appeal.status !== 'submitted') {
    return { title: 'Already Handled', text: `This appeal is already ${appeal.status}.` }
  }
  return null
}

async function denyReview(interaction: ButtonInteraction | ModalSubmitInteraction, problem: ReviewProblem) {
  await interaction.reply({ embeds: [embed.error(problem.title, problem.text)], flags: MessageFlags.Ephemeral }).catch(() => {})
}

async function finishAppeal(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  appeal: AppealRow,
  status: 'approved' | 'rejected',
  note: string | null,
) {
  const guild = interaction.guild ?? (await client.guilds.fetch(appeal.guild_id).catch(() => null))
  if (!guild) return

  const claimed = resolveAppeal.run({ id: appeal.id, status, by: interaction.user.id, now: Date.now(), note }).changes
  if (!claimed) {
    await denyReview(interaction, { title: 'Already Handled', text: 'Another moderator just handled this appeal.' })
    return
  }
  await interaction.deferUpdate()

  let invite: string | null = null
  if (status === 'approved') {
    if (appeal.action === 'ban') {
      try {
        await guild.bans.remove(appeal.user_id, `Appeal #${appeal.id} approved by ${interaction.user.username}`)
      } catch (err) {
        if ((err as { code?: number }).code !== RESTJSONErrorCodes.UnknownBan) {
          revertAppeal.run(appeal.id, status)
          await interaction.followUp({
            embeds: [embed.error('Unban Failed', 'I could not remove the ban. Check that I have the Ban Members permission, then try again.')],
            flags: MessageFlags.Ephemeral,
          })
          return
        }
      }
    }
    invite = await createRejoinInvite(guild, appeal)
    if (invite) setAppealInvite.run(invite, appeal.id)
  }

  const user = await client.users.fetch(appeal.user_id).catch(() => null)
  const dmText = status === 'approved' ? APPEAL_APPROVED_DM(guild.name, invite) : APPEAL_REJECTED_DM(guild.name, note)
  const dmDelivered = user ? await user.send(dmText).then(() => true).catch(() => false) : false

  const row = getAppeal.get(appeal.id) as AppealRow
  await interaction.editReply({
    embeds: [buildReviewEmbed(row, { userTag: user?.username ?? appeal.user_id, dmDelivered })],
    components: [],
  })
}

export async function handleAppealButton(interaction: ButtonInteraction) {
  const parsed = parseAppealCustomId(interaction.customId)
  if (!parsed) return
  const appeal = getAppeal.get(parsed.id) as AppealRow | undefined
  const problem = reviewerProblem(interaction, appeal)
  if (problem || !appeal) {
    await denyReview(interaction, problem ?? { title: 'Not Found', text: 'That appeal no longer exists.' })
    return
  }
  if (parsed.kind === 'reject') {
    await interaction.showModal(buildRejectModal(appeal.id))
    return
  }
  if (parsed.kind === 'approve') await finishAppeal(interaction, appeal, 'approved', null)
}

export async function handleAppealRejectModal(interaction: ModalSubmitInteraction) {
  const parsed = parseAppealCustomId(interaction.customId)
  if (!parsed || parsed.kind !== 'rejectmodal' || !interaction.isFromMessage()) return
  const appeal = getAppeal.get(parsed.id) as AppealRow | undefined
  const problem = reviewerProblem(interaction, appeal)
  if (problem || !appeal) {
    await denyReview(interaction, problem ?? { title: 'Not Found', text: 'That appeal no longer exists.' })
    return
  }
  const note = interaction.fields.getTextInputValue('note').trim() || null
  await finishAppeal(interaction, appeal, 'rejected', note)
}

export async function handleFilterPageButton(interaction: ButtonInteraction) {
  const state = decodeFilterPageId(interaction.customId)
  if (!state || !interaction.inGuild()) {
    await interaction.deferUpdate().catch(() => {})
    return
  }
  if (interaction.user.id !== state.ownerId) {
    await interaction.reply({
      embeds: [embed.error('Not Your Menu', 'Only the person who ran this command can change pages. Run `/wordfilter list` to get your own.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Manage Server** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  await interaction.update(renderFilterPage(interaction.guildId, state.page, state.ownerId))
}

export async function handleCasesButton(interaction: ButtonInteraction) {
  const state = decodeCasesId(interaction.customId)
  if (!state || !interaction.inGuild()) {
    await interaction.deferUpdate().catch(() => {})
    return
  }
  if (interaction.user.id !== state.ownerId) {
    await interaction.reply({
      embeds: [embed.error('Not Your Menu', 'Only the person who ran this command can change pages. Run `/case list` to get your own.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  await interaction.update(renderCasesPage(interaction.guildId, state.filters, state.page, state.ownerId))
}

export async function handleVoteMuteButton(interaction: ButtonInteraction) {
  const parsed = parseVoteMuteCustomId(interaction.customId)
  if (!parsed) return
  const row = getVoteMute.get(parsed.id) as VoteMuteRow | undefined
  if (!row || !interaction.inGuild() || interaction.guildId !== row.guild_id) {
    await denyReview(interaction, { title: 'Not Found', text: 'That vote mute does not belong to this server.' })
    return
  }
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
    await denyReview(interaction, { title: 'Missing Permission', text: 'You need the **Moderate Members** permission to review a vote mute.' })
    return
  }
  if (row.status !== 'pending') {
    await denyReview(interaction, { title: 'Already Handled', text: `This vote mute is already ${row.status}.` })
    return
  }

  const status = parsed.kind === 'uphold' ? 'upheld' : 'overturned'
  const claimed = resolveVoteMute.run({ id: row.id, status, by: interaction.user.id, now: Date.now() }).changes
  if (!claimed) {
    await denyReview(interaction, { title: 'Already Handled', text: 'Another moderator just handled this vote mute.' })
    return
  }
  await interaction.deferUpdate()

  const guild = interaction.guild ?? (await client.guilds.fetch(row.guild_id).catch(() => null))
  const ctx: VoteMuteEmbedContext = { emojis: resolveVoteEmojis(getGuildSettings(row.guild_id)) }

  if (status === 'upheld') {
    try {
      insertWarn.run({
        guild_id: row.guild_id,
        user_id: row.target_id,
        moderator_id: interaction.user.id,
        reason: `Vote mute #${row.id} upheld`,
        kind: 'votemute',
        created_at_ms: Date.now(),
      })
      ctx.warned = true
    } catch (err) {
      console.error('[votemute] could not record the warning:', err)
      ctx.warned = false
    }
  } else {
    const member = guild ? await guild.members.fetch(row.target_id).catch(() => null) : null
    ctx.timeoutLifted = member?.isCommunicationDisabled()
      ? await member.timeout(null, `Vote mute #${row.id} overturned by ${interaction.user.username}`).then(() => true).catch(() => false)
      : false
    const user = await client.users.fetch(row.target_id).catch(() => null)
    ctx.dmDelivered = user && guild ? await user.send(VOTE_MUTE_OVERTURNED_DM(guild.name)).then(() => true).catch(() => false) : false
  }

  const settled = getVoteMute.get(row.id) as VoteMuteRow
  await interaction.editReply({ embeds: [buildVoteMuteEmbed(settled, ctx)], components: [buildVoteMuteButtons(settled)] })
}
