import {
  ChannelType,
  type ChatInputCommandInteraction,
  Colors,
  EmbedBuilder,
  type Guild,
  MessageFlags,
  PermissionsBitField,
  TextChannel,
} from 'discord.js'
import { embed } from '../embed.js'
import { getLogChannel, logTimeField } from '../modlog.js'
import { purgeMessages } from '../purge.js'
import { purgeTranscriptRow } from '../purgebutton.js'
import { store } from '../store.js'
import { buildTranscript } from '../transcript.js'

export async function handlePurge(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const amount = interaction.options.getInteger('amount', true)
  const channelOpt = interaction.options.getChannel('channel')
  const channel = channelOpt ?? interaction.channel
  const user = interaction.options.getUser('user') ?? undefined
  const includePinned = interaction.options.getBoolean('include_pinned') ?? false
  const deleteOld = interaction.options.getBoolean('delete_old') ?? false
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  if (!channel || channel.type !== ChannelType.GuildText) {
    await interaction.reply({
      embeds: [embed.error('Invalid Channel', 'Please pick a text channel.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const textChannel = channel as TextChannel
  const actor = await guild.members.fetch(interaction.user.id)

  if (!actor.permissionsIn(textChannel).has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ManageMessages])) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need **View Channel** and **Manage Messages** in that channel.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const me = guild.members.me
  if (!me?.permissionsIn(textChannel).has(PermissionsBitField.Flags.ManageMessages)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', "I don't have **Manage Messages** in that channel.")],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  await interaction.reply({
    embeds: [
      embed
        .warning('Purging Messages...')
        .addFields(
          { name: 'Channel', value: `<#${channel.id}>`, inline: true },
          { name: 'Amount', value: `${amount}`, inline: true },
          { name: 'User Filter', value: user ? user.username : 'None', inline: true },
          { name: 'Include Pinned', value: includePinned ? 'Yes' : 'No', inline: true },
          { name: 'Delete Old (>14d)', value: deleteOld ? 'Yes (slow)' : 'No', inline: true },
        ),
    ],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  })

  const result = await purgeMessages(textChannel, {
    amount,
    userId: user?.id,
    includePinned,
    deleteOld,
  })

  const stoppedEarly = result.bulkDeleteFailed || result.fetchFailed
  const purgeResultEmbed = embed
    .success(stoppedEarly ? 'Purge Stopped Early' : 'Purge Complete...')
    .addFields(
      { name: 'Deleted', value: `${result.deleted}`, inline: true },
      { name: 'Bulk', value: `${result.bulkDeleted}`, inline: true },
      { name: 'Individual', value: `${result.individuallyDeleted}`, inline: true },
      { name: 'Scanned', value: `${result.scanned}`, inline: true },
      { name: 'Skipped Pinned', value: `${result.skippedPinned}`, inline: true },
      { name: 'Skipped Old', value: `${result.skippedOld}`, inline: true },
      ...(result.bulkDeleteFailed
        ? [{ name: 'Stopped Early', value: 'A bulk delete call failed partway through (permissions changed, a message was already gone, or a rate limit) - stopped rather than continuing blind. The counts above are what was actually deleted before that happened.', inline: false }]
        : []),
      ...(result.fetchFailed
        ? [{ name: 'Stopped Early', value: 'Reading the next page of messages failed, so the purge stopped there. The counts above are what was actually deleted before that happened.', inline: false }]
        : []),
      ...(result.hitRateLimitLikely
        ? [{ name: 'Rate Limit', value: 'Individual deletes likely hit rate limits - some may have failed.', inline: false }]
        : []),
    )

  // Log to audit channel
  const purgeLogChannel = await getLogChannel(guild.id)
  if (purgeLogChannel) {
    const generatedAt = new Date()
    let transcriptId: number | null = null
    let transcriptFailed = false
    if (result.messages.length) {
      try {
        const parts = buildTranscript(
          {
            guildName: guild.name,
            guildId: guild.id,
            channelName: textChannel.name,
            channelId: textChannel.id,
            moderator: `${interaction.user.username} (${interaction.user.id})`,
            userFilter: user ? `${user.username} (${user.id})` : 'None',
            requested: amount,
            generatedAt,
          },
          result.messages,
        )
        transcriptId = store.savePurgeTranscript({
          guild_id: guild.id,
          channel_id: textChannel.id,
          message_count: result.messages.length,
          created_at_ms: generatedAt.getTime(),
          parts,
        })
      } catch (err) {
        console.error('[purge] could not save the transcript:', err)
        transcriptFailed = true
      }
    }
    const logEmbed = new EmbedBuilder()
      .setTitle('Purge Executed...')
      .setColor(Colors.Orange)
      .addFields(
        { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: false },
        { name: 'Channel', value: `<#${channel.id}>`, inline: true },
        { name: 'User Filter', value: user ? `${user.username} (${user.id})` : 'None', inline: true },
        { name: 'Requested', value: `${amount}`, inline: true },
        { name: 'Deleted', value: `${result.deleted}`, inline: true },
        { name: 'Bulk', value: `${result.bulkDeleted}`, inline: true },
        { name: 'Individual', value: `${result.individuallyDeleted}`, inline: true },
        { name: 'Scanned', value: `${result.scanned}`, inline: true },
        { name: 'Skipped Pinned', value: `${result.skippedPinned}`, inline: true },
        { name: 'Skipped Old', value: `${result.skippedOld}`, inline: true },
        { name: 'Include Pinned', value: includePinned ? 'Yes' : 'No', inline: true },
        { name: 'Delete Old (>14d)', value: deleteOld ? 'Yes' : 'No', inline: true },
        ...(result.bulkDeleteFailed
          ? [{ name: 'Stopped Early', value: 'A bulk delete call failed partway through - see the moderator\'s confirmation for detail.', inline: false }]
          : []),
        ...(result.fetchFailed
          ? [{ name: 'Stopped Early', value: 'Reading the next page of messages failed - see the moderator\'s confirmation for detail.', inline: false }]
          : []),
        ...(result.hitRateLimitLikely
          ? [{ name: 'Rate Limit', value: 'Some individual deletes may have failed.', inline: false }]
          : []),
        ...(transcriptFailed
          ? [{ name: 'Transcript', value: 'Could not be saved. Check the bot logs.', inline: false }]
          : []),
        logTimeField(),
      )

    await purgeLogChannel
      .send({ embeds: [logEmbed], components: transcriptId === null ? [] : [purgeTranscriptRow(transcriptId)] })
      .catch((err) => console.error('[purge] log send failed:', err))
  }

  await interaction.followUp({ embeds: [purgeResultEmbed], flags: MessageFlags.Ephemeral })

}
