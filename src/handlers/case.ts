import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { collectAuditEntries, collectBanList } from '../auditcollect.js'
import { type CaseActionFilter } from '../casepager.js'
import { client } from '../client.js'
import { FETCH_TIMEOUT_MS } from '../constants.js'
import { describeDateRange, parseDynoLog, parseTimeZone, planDynoImport } from '../dynoimport.js'
import { embed } from '../embed.js'
import { logModAction } from '../modlog.js'
import { type BanListEntry, type CaseAction, UNKNOWN_MODERATOR_ID, planImport } from '../modsync.js'
import { renderCasesPage } from '../pagers.js'
import { store } from '../store.js'
import { clip } from '../util.js'

const { createModCases, listCaseFingerprints, getCaseByNumber, updateCaseReason, listDynoWarns, importDynoData } = store

export async function handleCase(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  type CaseRow = {
    case_number: number
    action_type: 'ban' | 'kick'
    target_id: string
    target_tag: string
    moderator_id: string
    moderator_tag: string
    reason: string
    created_at_ms: number
    edited_by: string | null
    edited_at_ms: number | null
    source: 'bot' | 'audit' | 'import'
  }

  const sub = interaction.options.getSubcommand()

  if (sub === 'lookup') {
    if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
      await interaction.reply({
        embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const number = interaction.options.getInteger('number', true)
    const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

    const row = getCaseByNumber.get(guild.id, number) as CaseRow | undefined
    if (!row) {
      await interaction.reply({
        embeds: [embed.error('Case Not Found', `No case #${number} in this server.`)],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    const actionLabel = row.action_type === 'ban' ? 'Ban' : 'Kick'
    const ts = row.created_at_ms > 0 ? `<t:${Math.floor(row.created_at_ms / 1000)}:F>` : 'Unknown (not available from the ban list)'
    const moderator = row.moderator_id === '0' ? 'Unknown' : `${row.moderator_tag} (${row.moderator_id})`
    const e = embed.info(`Case #${row.case_number} - ${actionLabel}`).addFields(
      { name: 'User', value: clip(`${row.target_tag} (${row.target_id})`), inline: true },
      { name: 'Moderator', value: clip(moderator), inline: true },
      { name: 'Date', value: ts, inline: false },
      { name: 'Reason', value: clip(row.reason), inline: false },
    )
    if (row.source === 'audit') e.addFields({ name: 'Source', value: 'Recorded automatically from the Discord audit log', inline: false })
    if (row.source === 'import') e.addFields({ name: 'Source', value: 'Imported from existing server history', inline: false })
    if (row.edited_by && row.edited_at_ms) {
      e.addFields({
        name: 'Edited',
        value: `by <@${row.edited_by}> at <t:${Math.floor(row.edited_at_ms / 1000)}:f>`,
        inline: false,
      })
    }
    await interaction.reply({ embeds: [e], flags: ephemeral ? MessageFlags.Ephemeral : undefined })
    return
  }

  if (sub === 'list') {
    if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
      await interaction.reply({
        embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const user = interaction.options.getUser('user')
    const action = interaction.options.getString('action') as CaseActionFilter
    const ephemeral = interaction.options.getBoolean('ephemeral') ?? true
    const view = renderCasesPage(guild.id, { userId: user?.id ?? null, action: action ?? null }, 0, interaction.user.id)
    await interaction.reply({ ...view, flags: ephemeral ? MessageFlags.Ephemeral : undefined })
    return
  }

  if (sub === 'import') {
    const invoker = await guild.members.fetch(interaction.user.id)
    if (!invoker.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
      await interaction.reply({
        embeds: [embed.error('Missing Permission', 'You need the **Manage Server** permission to import cases.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const includeBanList = interaction.options.getBoolean('include_ban_list') ?? false
    const me = guild.members.me
    if (!me?.permissions.has(PermissionsBitField.Flags.ViewAuditLog) || (includeBanList && !me.permissions.has(PermissionsBitField.Flags.BanMembers))) {
      await interaction.reply({
        embeds: [embed.error('Missing Bot Permission', includeBanList ? 'I need **View Audit Log** and **Ban Members** to import.' : 'I need the **View Audit Log** permission to import.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    try {
      const [bans, kicks, banList] = await Promise.all([
        collectAuditEntries(guild, 'ban'),
        collectAuditEntries(guild, 'kick'),
        includeBanList ? collectBanList(guild) : Promise.resolve([] as BanListEntry[]),
      ])
      const plan = planImport({
        guildId: guild.id,
        botId: client.user?.id,
        audit: [...bans.map((entry) => ({ action: 'ban' as const, entry })), ...kicks.map((entry) => ({ action: 'kick' as const, entry }))],
        bans: banList,
        existing: listCaseFingerprints.all(guild.id) as Array<{ target_id: string; action_type: CaseAction; audit_entry_id: string | null }>,
      })
      createModCases(plan.toInsert)

      const fromAudit = plan.toInsert.filter((c) => c.audit_entry_id)
      const fromList = plan.toInsert.filter((c) => !c.audit_entry_id)
      const notes = ['The audit log only reaches back 45 days, and kicks older than that cannot be recovered.']
      if (!includeBanList) notes.push('Older bans are in the ban list: run again with `include_ban_list:true` to import them (moderator and date will be unknown).')
      await interaction.editReply({
        embeds: [
          embed.success('Cases Imported').addFields(
            { name: 'From the audit log', value: `${fromAudit.filter((c) => c.action_type === 'ban').length} bans, ${fromAudit.filter((c) => c.action_type === 'kick').length} kicks`, inline: true },
            { name: 'From the ban list', value: includeBanList ? `${fromList.length} bans` : 'not requested', inline: true },
            { name: 'Skipped', value: `${plan.skippedExisting} already recorded, ${plan.skippedBot} done by this bot`, inline: false },
            { name: 'Notes', value: notes.join('\n'), inline: false },
          ),
        ],
      })
    } catch (err) {
      console.error('[case import] failed:', err)
      await interaction.editReply({ embeds: [embed.error('Import Failed', 'Something went wrong reading the audit log or ban list. Nothing was imported.')] })
    }
    return
  }

  if (sub === 'importfile') {
    const invoker = await guild.members.fetch(interaction.user.id)
    if (!invoker.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
      await interaction.reply({
        embeds: [embed.error('Missing Permission', 'You need the **Manage Server** permission to import cases.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const file = interaction.options.getAttachment('file', true)
    const dryRun = interaction.options.getBoolean('dry_run') ?? false
    const zoneInput = interaction.options.getString('timezone') ?? 'UTC'
    const zone = parseTimeZone(zoneInput)
    if (!zone) {
      await interaction.reply({
        embeds: [embed.error('Unknown Time Zone', 'Use UTC, an offset like -06:00, or a name like America/Chicago.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    if (file.size > 1_000_000) {
      await interaction.reply({
        embeds: [embed.error('File Too Large', 'Keep the file under 1 MB (about 5000 rows).')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    let saved = false
    try {
      const res = await fetch(file.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (!res.ok) throw new Error(`download failed with ${res.status}`)
      const parsed = parseDynoLog(await res.text(), zone)
      if ('error' in parsed) {
        await interaction.editReply({ embeds: [embed.error('Could Not Read The File', parsed.error)] })
        return
      }

      const plan = planDynoImport({
        guildId: guild.id,
        rows: parsed.rows,
        invalid: parsed.invalid,
        existingCases: listCaseFingerprints.all(guild.id) as Array<{ target_id: string; action_type: CaseAction; audit_entry_id: string | null }>,
        existingWarns: listDynoWarns.all(guild.id) as Array<{ user_id: string; reason: string; created_at_ms: number }>,
        now: Date.now(),
      })
      if (!dryRun) importDynoData(plan.cases, plan.warns.map((w) => ({ ...w, guild_id: guild.id })))
      saved = !dryRun

      const bans = plan.cases.filter((c) => c.action_type === 'ban').length
      const kicks = plan.cases.length - bans
      const skipped = [`${plan.skippedExisting} already recorded`]
      if (plan.invalid > 0) skipped.push(`${plan.invalid} rows without a valid user id`)
      const left = Object.entries(plan.skippedActions).map(([name, n]) => `${n} ${name}`)
      if (left.length > 0) skipped.push(`no equivalent here: ${left.join(', ')}`)

      const notes = [
        `Read as a Dyno ${parsed.layout}.`,
        'Case numbers here are new. The original Dyno number is at the start of each reason.',
        `Dates were read as ${zoneInput.trim()} time. Check them against the dashboard before importing for real.`,
        'If you also run `/case import` with the ban list, run this first: the ban list import skips anyone who already has a ban case.',
      ]
      if (parsed.hasMorePages) notes.push('The file says there are more pages. Save the next page the same way and import it too.')
      const withModerator = plan.cases.filter((c) => c.moderator_id !== UNKNOWN_MODERATOR_ID).length
      const heading = dryRun ? embed.info('Dry Run: Nothing Was Imported') : embed.success('Dyno Log Imported')
      await interaction.editReply({
        embeds: [
          heading.addFields(
            { name: dryRun ? 'Would create' : 'Created', value: `${bans} ban cases, ${kicks} kick cases, ${plan.warns.length} warnings`, inline: false },
            { name: 'Dates', value: describeDateRange(plan.cases) ?? 'No dates could be read.', inline: false },
            { name: 'Moderators', value: `${withModerator} of ${plan.cases.length} cases have the moderator's account`, inline: false },
            { name: 'Skipped', value: clip(skipped.join('\n')), inline: false },
            { name: 'Notes', value: notes.join('\n'), inline: false },
          ),
        ],
      })
    } catch (err) {
      console.error('[case importfile] failed:', err)
      const failed = saved
        ? embed.info('Imported', 'The data was saved, but I could not show the summary. Check `/case list`.')
        : embed.error('Import Failed', 'Something went wrong reading or saving the file. Nothing was imported.')
      await interaction.editReply({ embeds: [failed] })
    }
    return
  }

  if (sub === 'edit') {
    if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
      await interaction.reply({
        embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const number = interaction.options.getInteger('number', true)
    const newReason = interaction.options.getString('reason', true)

    const existing = getCaseByNumber.get(guild.id, number) as CaseRow | undefined
    if (!existing) {
      await interaction.reply({
        embeds: [embed.error('Case Not Found', `No case #${number} in this server.`)],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    updateCaseReason({
      guild_id: guild.id,
      case_number: number,
      reason: newReason,
      edited_by: interaction.user.id,
      edited_at_ms: Date.now(),
    })

    await interaction.reply({
      embeds: [
        embed.success(`Case #${number} Updated`).addFields(
          { name: 'Previous Reason', value: clip(existing.reason), inline: false },
          { name: 'New Reason', value: clip(newReason), inline: false },
        ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    await logModAction(guild.id, `Case #${number} Edited`, [
      { name: 'Edited By', value: `${interaction.user.username} (${interaction.user.id})` },
      { name: 'Previous Reason', value: clip(existing.reason), inline: false },
      { name: 'New Reason', value: clip(newReason), inline: false },
    ])
    return
  }
}
