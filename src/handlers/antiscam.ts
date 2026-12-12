import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { FETCH_TIMEOUT_MS } from '../constants.js'
import { embed } from '../embed.js'
import { isBotOwner } from '../modguards.js'
import { store } from '../store.js'

const { getGuildSettings, updateGuildSettings, insertScamHash, listScamHashesForGuild, getScamHash, deleteScamHashById } = store

export async function handleAntiscam(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const actor = await guild.members.fetch(interaction.user.id)
  if (!actor.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Manage Server** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const sub = interaction.options.getSubcommand()

  if (sub === 'enable' || sub === 'disable') {
    updateGuildSettings(guild.id, { antiscam_enabled: sub === 'enable' ? 1 : 0 })
    await interaction.reply({
      embeds: [embed.success(`Antiscam ${sub === 'enable' ? 'Enabled' : 'Disabled'}`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'status') {
    const s = getGuildSettings(guild.id)
    const hashCount = (listScamHashesForGuild.all(guild.id) as unknown[]).length
    await interaction.reply({
      embeds: [
        embed.info('Antiscam Status').addFields(
          { name: 'Enabled', value: s.antiscam_enabled ? 'yes' : 'no', inline: true },
          { name: 'Action', value: s.antiscam_action, inline: true },
          { name: 'DM before action', value: s.antiscam_dm_before_action ? 'yes' : 'no', inline: true },
          { name: 'pHash distance max', value: `${s.antiscam_phash_distance_max}`, inline: true },
          { name: 'OCR score min', value: `${s.antiscam_ocr_score_min}`, inline: true },
          { name: 'Known hashes visible here', value: `${hashCount}`, inline: true },
        ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'action') {
    const mode = interaction.options.getString('mode', true)
    updateGuildSettings(guild.id, { antiscam_action: mode as 'ban' | 'kick' | 'alert_only' })
    await interaction.reply({
      embeds: [embed.success('Action Updated', `Detections will now trigger: **${mode}**`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'dm') {
    const enabled = interaction.options.getBoolean('enabled', true)
    updateGuildSettings(guild.id, { antiscam_dm_before_action: enabled ? 1 : 0 })
    await interaction.reply({
      embeds: [embed.success('DM Setting Updated', enabled ? 'Users will get a heads-up DM before action.' : 'DM before action disabled.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'threshold') {
    const phash = interaction.options.getInteger('phash_distance_max')
    const ocr = interaction.options.getInteger('ocr_score_min')
    updateGuildSettings(guild.id, {
      ...(phash !== null ? { antiscam_phash_distance_max: phash } : {}),
      ...(ocr !== null ? { antiscam_ocr_score_min: ocr } : {}),
    })
    const s = getGuildSettings(guild.id)
    await interaction.reply({
      embeds: [
        embed
          .success('Thresholds Updated')
          .addFields(
            { name: 'pHash distance max', value: `${s.antiscam_phash_distance_max}`, inline: true },
            { name: 'OCR score min', value: `${s.antiscam_ocr_score_min}`, inline: true },
          ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'addhash') {
    const attachment = interaction.options.getAttachment('image', true)
    const label = interaction.options.getString('label', true)
    const guildOnly = interaction.options.getBoolean('guild_only') ?? false

    await interaction.deferReply({ flags: MessageFlags.Ephemeral })

    const wantsShared = !guildOnly
    const sharedAllowed = wantsShared && (await isBotOwner(interaction.user.id))
    const scopedToGuild = !sharedAllowed

    try {
      if (attachment.size > 8 * 1024 * 1024) throw new Error('image over 8 MB')
      const res = await fetch(attachment.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      const buffer = Buffer.from(await res.arrayBuffer())
      const { computeAllHashes } = await import('../antiscam.js')
      const hashes = await computeAllHashes(buffer)

      insertScamHash.run({
        guild_id: scopedToGuild ? guild.id : null,
        added_guild_id: guild.id,
        dhash: hashes.dhash,
        ahash: hashes.ahash,
        phash: hashes.phash,
        label,
        added_by: interaction.user.id,
        created_at_ms: Date.now(),
      })

      await interaction.editReply({
        embeds: [
          embed
            .success(
              'Hash Added',
              scopedToGuild
                ? `Scope: this server only${wantsShared ? ' (shared hashes can only be added by the bot owner)' : ''}`
                : 'Scope: shared across all servers',
            )
            .addFields(
              { name: 'Label', value: label, inline: true },
              { name: 'dHash', value: `\`${hashes.dhash}\``, inline: true },
              { name: 'aHash', value: `\`${hashes.ahash}\``, inline: true },
              { name: 'pHash', value: `\`${hashes.phash}\``, inline: true },
            ),
        ],
      })
    } catch (err) {
      console.error('[antiscam] addhash failed:', err)
      await interaction.editReply({
        embeds: [embed.error('Failed to Hash Image', 'Could not download or process that image.')],
      })
    }
    return
  }

  if (sub === 'listhashes') {
    const rows = listScamHashesForGuild.all(guild.id) as Array<{
      id: number
      guild_id: string | null
      dhash: string
      ahash: string | null
      phash: string | null
      label: string
      created_at_ms: number
    }>
    const description = rows.length
      ? rows
          .map(
            (r) =>
              `**#${r.id}** ${r.label} ${r.guild_id ? '(this server)' : '(shared)'}\n` +
              `dHash \`${r.dhash}\` | aHash \`${r.ahash ?? 'n/a'}\` | pHash \`${r.phash ?? 'n/a'}\``,
          )
          .join('\n')
          .slice(0, 4000)
      : '*No known hashes yet. Add one with /antiscam addhash.*'
    await interaction.reply({
      embeds: [embed.info('Known Scam Hashes', description)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'removehash') {
    const id = interaction.options.getInteger('id', true)
    const row = getScamHash.get(id) as
      | { id: number; guild_id: string | null; added_guild_id: string | null }
      | undefined
    const visible = row && (row.guild_id === null || row.guild_id === guild.id)
    if (!row || !visible) {
      await interaction.reply({
        embeds: [embed.error('Not Found', `No hash #${id} visible to this server.`)],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    const canRemove =
      row.guild_id === guild.id || row.added_guild_id === guild.id || (await isBotOwner(interaction.user.id))
    if (!canRemove) {
      await interaction.reply({
        embeds: [embed.error('Not Allowed', 'Shared hashes can only be removed by the bot owner or the server that added them.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    deleteScamHashById.run(id)
    await interaction.reply({
      embeds: [embed.success('Hash Removed', `Removed hash #${id}.`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
}
