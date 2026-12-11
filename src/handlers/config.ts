import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { client } from '../client.js'
import { embed } from '../embed.js'
import { isLogCategory, LOG_CATEGORIES, LOG_CATEGORY_DESCRIPTIONS, type LogCategory } from '../logging.js'
import { invalidateLogChannelCache, logChannelProblem } from '../modlog.js'
import { extractInviteCodes } from '../util.js'
import { store } from '../store.js'

const {
  clearLogOverride,
  getGuildSettings,
  getLogOverrides,
  setLogOverride,
  updateGuildSettings,
} = store

export async function handleConfig(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const actor = await guild.members.fetch(interaction.user.id)
  if (!actor.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Manage Server** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const sub = interaction.options.getSubcommand()

  if (sub === 'setlogchannel' || sub === 'setlog') {
    const channel = interaction.options.getChannel('channel', true)
    const rawCategory = sub === 'setlog' ? interaction.options.getString('category', true) : null
    if (rawCategory !== null && !isLogCategory(rawCategory)) return
    const category = rawCategory as LogCategory | null

    const problem = logChannelProblem(guild, channel.id)
    if (problem) {
      await interaction.reply({ embeds: [embed.error('Cannot Use That Channel', problem)], flags: MessageFlags.Ephemeral })
      return
    }

    if (category) setLogOverride(guild.id, category, channel.id)
    else updateGuildSettings(guild.id, { log_channel_id: channel.id })
    invalidateLogChannelCache(guild.id)

    await interaction.reply({
      embeds: [
        category
          ? embed.success('Log Channel Set', `**${category}** logs (${LOG_CATEGORY_DESCRIPTIONS[category]}) will now go to <#${channel.id}>.`)
          : embed.success('Default Log Channel Set', `Any kind of log without a channel of its own will go to <#${channel.id}>.`),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'clearlog') {
    const category = interaction.options.getString('category', true)
    if (!isLogCategory(category)) return
    const removed = clearLogOverride(guild.id, category)
    invalidateLogChannelCache(guild.id)
    await interaction.reply({
      embeds: [
        removed
          ? embed.success('Log Channel Cleared', `**${category}** logs now go to the default log channel.`)
          : embed.info('Nothing To Clear', `**${category}** logs did not have a channel of their own.`),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'setappealserver') {
    const raw = interaction.options.getString('invite', true).trim()
    const code = extractInviteCodes(raw)[0] ?? (/^[A-Za-z0-9-]{2,32}$/.test(raw) ? raw : null)
    if (!code) {
      await interaction.reply({
        embeds: [embed.error('Invalid Invite', 'Give a Discord invite link, like https://discord.gg/abc123.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    const invite = await client.fetchInvite(code).catch(() => null)
    if (!invite?.guild) {
      await interaction.editReply({ embeds: [embed.error('Invite Not Found', 'That invite does not exist or has expired.')] })
      return
    }
    if (invite.guild.id === guild.id) {
      await interaction.editReply({
        embeds: [embed.error('Wrong Server', 'The appeals server has to be a different server, because removed users cannot join this one.')],
      })
      return
    }
    if (!client.guilds.cache.has(invite.guild.id)) {
      await interaction.editReply({
        embeds: [embed.error('Bot Not There', 'Add the bot to that server first, otherwise it cannot take appeals there.')],
      })
      return
    }
    updateGuildSettings(guild.id, { appeal_guild_id: invite.guild.id, appeal_invite_code: invite.code })
    const reply = embed.success('Appeals Server Set', `Removed users will be invited to **${invite.guild.name}** and appeal there with \`/appeal\`.`)
    reply.addFields({
      name: 'Check the invite',
      value: invite.expiresAt
        ? 'That invite expires, so appeals will stop working when it does. Use one with no expiry.'
        : 'Make sure it has no use limit, or it will run out.',
    })
    await interaction.editReply({ embeds: [reply] })
    return
  }

  if (sub === 'clearappealserver') {
    updateGuildSettings(guild.id, { appeal_guild_id: null, appeal_invite_code: null })
    await interaction.reply({
      embeds: [embed.success('Appeals Off', 'Bans and kicks will no longer offer an appeal.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'show') {
    const s = getGuildSettings(guild.id)
    await interaction.reply({
      embeds: [
        embed.info('Server Settings').addFields(
          { name: 'Default log channel', value: s.log_channel_id ? `<#${s.log_channel_id}>` : '*not set*', inline: true },
          { name: 'Antiscam', value: s.antiscam_enabled ? 'enabled' : 'disabled', inline: true },
          { name: 'Antiscam action', value: s.antiscam_action, inline: true },
          { name: 'DM before action', value: s.antiscam_dm_before_action ? 'yes' : 'no', inline: true },
          { name: 'pHash distance max', value: `${s.antiscam_phash_distance_max}`, inline: true },
          { name: 'OCR score min', value: `${s.antiscam_ocr_score_min}`, inline: true },
          {
            name: 'Appeals server',
            value: s.appeal_guild_id ? (client.guilds.cache.get(s.appeal_guild_id)?.name ?? s.appeal_guild_id) : '*not set*',
            inline: true,
          },
          {
            name: 'Log channels',
            value: LOG_CATEGORIES.map((c) => {
              const own = getLogOverrides(guild.id)[c]
              return `**${c}**: ${own ? `<#${own}>` : c === 'members' ? '*off*' : s.log_channel_id ? '*default*' : '*not set*'}`
            }).join('\n'),
          },
        ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
}
