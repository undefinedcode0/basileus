import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
} from 'discord.js'
import { APPEAL_TEXT_MIN, APPEAL_WINDOW_MS, type AppealRow, appealStatusText, buildReviewButtons, buildReviewEmbed } from '../appeals.js'
import { client } from '../client.js'
import { embed } from '../embed.js'
import { getLogChannel } from '../modlog.js'
import { store } from '../store.js'

const {
  getGuildSettings,
  listAppealsForUser,
  listOpenAppealsForUser,
  setAppealReviewMessage,
  submitAppeal,
} = store

export async function handleAppeal(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const sub = interaction.options.getSubcommand()
  const now = Date.now()
  const throughThisServer = (row: AppealRow) => getGuildSettings(row.guild_id).appeal_guild_id === guild.id
  const fail = (title: string, text: string) =>
    interaction.reply({ embeds: [embed.error(title, text)], flags: MessageFlags.Ephemeral })

  if (sub === 'status') {
    const rows = (listAppealsForUser.all(interaction.user.id, 25) as AppealRow[]).filter(throughThisServer).slice(0, 10)
    if (rows.length === 0) {
      await interaction.reply({
        embeds: [embed.info('No Appeals', 'You have no appeals that were offered through this server.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const lines = rows.map(
      (r) => `**#${r.id}** - ${r.action} from ${client.guilds.cache.get(r.guild_id)?.name ?? 'a server'}: ${appealStatusText(r, now)}`,
    )
    await interaction.reply({
      embeds: [embed.info('Your Appeals', lines.join('\n\n').slice(0, 4000))],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'submit') {
    const text = interaction.options.getString('reason', true).trim()
    const wantedId = interaction.options.getInteger('id')
    const open = (listOpenAppealsForUser.all(interaction.user.id, now - APPEAL_WINDOW_MS) as AppealRow[]).filter(throughThisServer)
    const appeal = wantedId ? open.find((r) => r.id === wantedId) : open.length === 1 ? open[0] : undefined

    if (text.length < APPEAL_TEXT_MIN) {
      await fail('Too Short', `Tell the moderators a bit more, at least ${APPEAL_TEXT_MIN} characters.`)
      return
    }
    if (!appeal) {
      const ids = open.map((r) => `#${r.id}`).join(', ')
      const why =
        open.length === 0
          ? 'You have no open appeals to send from this server. Check `/appeal status`.'
          : wantedId
            ? `Appeal #${wantedId} is not open for you here. Your open appeals: ${ids}.`
            : `You have more than one open appeal (${ids}). Run the command again and fill in the \`id\` option.`
      await fail('No Appeal Found', why)
      return
    }

    const mainGuild = client.guilds.cache.get(appeal.guild_id)
    const logChannel = mainGuild ? await getLogChannel(appeal.guild_id) : null
    if (!mainGuild || !logChannel) {
      await fail('Appeals Unavailable', 'The moderators of that server cannot receive appeals right now. Try again later.')
      return
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    const pending: AppealRow = { ...appeal, status: 'submitted', appeal_text: text, submitted_at_ms: now }
    const sent = await logChannel
      .send({
        embeds: [buildReviewEmbed(pending, { userTag: interaction.user.username })],
        components: [buildReviewButtons(appeal.id)],
        allowedMentions: { parse: [] },
      })
      .catch(() => null)
    if (!sent) {
      await interaction.editReply({ embeds: [embed.error('Could Not Send', 'I could not reach the moderators right now. Try again later.')] })
      return
    }
    if (!submitAppeal.run({ id: appeal.id, text, now }).changes) {
      await sent.delete().catch(() => {})
      await interaction.editReply({ embeds: [embed.error('Already Sent', 'That appeal was already submitted. Check `/appeal status`.')] })
      return
    }
    setAppealReviewMessage.run(sent.channelId, sent.id, appeal.id)
    await interaction.editReply({
      embeds: [embed.success('Appeal Sent', `Your appeal for **${mainGuild.name}** was sent to its moderators. Check on it with \`/appeal status\`.`)],
    })
    return
  }
}
