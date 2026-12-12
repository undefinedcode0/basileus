import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { renderFilterPage } from '../pagers.js'
import { validateRegexSafety } from '../regex-safety.js'
import { type StoredFilter, type WordFilterRow, MAX_WORD_FILTERS, matchingFilters, planWordAdd, planWordRemoval, wordsStillCaught } from '../wordfilter.js'
import { getCompiledWordFilters, invalidateWordFilterCache } from '../wordfiltercache.js'
import { store } from '../store.js'
import { isOwner } from '../owner.js'

const { db, getGuildSettings, updateGuildSettings, insertWordFilter, updateWordFilterPattern, listWordFiltersForGuild, deleteWordFilterById } = store

export async function handleWordfilter(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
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
    updateGuildSettings(guild.id, { word_filter_enabled: sub === 'enable' ? 1 : 0 })
    await interaction.reply({
      embeds: [embed.success(`Word Filter ${sub === 'enable' ? 'Enabled' : 'Disabled'}`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'status') {
    const s = getGuildSettings(guild.id)
    const count = (listWordFiltersForGuild.all(guild.id) as unknown[]).length
    await interaction.reply({
      embeds: [
        embed.info('Word Filter Status').addFields(
          { name: 'Enabled', value: s.word_filter_enabled ? 'yes' : 'no', inline: true },
          { name: 'Patterns', value: `${count}`, inline: true },
        ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'add') {
    if (!isOwner(interaction.user.id)) {
      await interaction.reply({
        embeds: [
          embed.error(
            'Owner Only',
            'Raw regex can only be added by the bot owner, since one bad pattern can slow the bot down for every server. Use `/wordfilter addwords` instead, it builds the patterns from a word list.',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const pattern = interaction.options.getString('pattern', true)
    const label = interaction.options.getString('label', true)
    const flags = interaction.options.getString('flags') ?? 'i'

    await interaction.deferReply({ flags: MessageFlags.Ephemeral })

    if ((listWordFiltersForGuild.all(guild.id) as unknown[]).length >= MAX_WORD_FILTERS) {
      await interaction.editReply({ embeds: [embed.error('Too Many Patterns', `This server already has ${MAX_WORD_FILTERS} patterns, remove some first.`)] })
      return
    }

    const result = await validateRegexSafety(pattern, flags)
    if (!result.safe) {
      await interaction.editReply({ embeds: [embed.error('Pattern Rejected', result.reason)] })
      return
    }

    const id = insertWordFilter({
      guild_id: guild.id,
      pattern,
      flags,
      label,
      added_by: interaction.user.id,
      created_at_ms: Date.now(),
    })
    invalidateWordFilterCache(guild.id)

    await interaction.editReply({
      embeds: [
        embed.success('Pattern Added', 'Passed syntax check, length cap, flag allow-list, and a ReDoS stress test.').addFields(
          { name: 'ID', value: `${id}`, inline: true },
          { name: 'Label', value: label, inline: true },
          { name: 'Pattern', value: `\`${pattern}\` (flags: ${flags || '(none)'})`, inline: false },
        ),
      ],
    })
    return
  }

  if (sub === 'addwords') {
    const label = interaction.options.getString('label', true)
    const options = {
      leet: interaction.options.getBoolean('leet') ?? true,
      gap: interaction.options.getBoolean('gap') ?? false,
      repeat: interaction.options.getInteger('repeat') ?? 0,
      boundaries: interaction.options.getBoolean('boundaries') ?? true,
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral })

    const rows = listWordFiltersForGuild.all(guild.id) as WordFilterRow[]
    const existing = rows.filter((r) => r.flags === 'i').map((r) => r.pattern)
    const plan = planWordAdd(interaction.options.getString('words', true), options, existing)
    if (!plan.termCount) {
      await interaction.editReply({ embeds: [embed.error('No Words', 'Give at least one word, separated by commas.')] })
      return
    }
    if (rows.length + plan.entries.length > MAX_WORD_FILTERS) {
      await interaction.editReply({
        embeds: [
          embed.error(
            'Too Many Patterns',
            `These words need ${plan.entries.length} more pattern${plan.entries.length === 1 ? '' : 's'} and this server has ${rows.length} of ${MAX_WORD_FILTERS}. Remove some, or add fewer words at once.`,
          ),
        ],
      })
      return
    }

    for (const pattern of plan.patterns) {
      const result = await validateRegexSafety(pattern, 'i')
      if (!result.safe) {
        await interaction.editReply({ embeds: [embed.error('Pattern Rejected', result.reason)] })
        return
      }
    }

    const ids = db.transaction(() =>
      plan.entries.map((entry, i) =>
        insertWordFilter({
          guild_id: guild.id,
          pattern: entry.pattern,
          flags: 'i',
          label: plan.entries.length > 1 ? `${label} ${i + 1}` : label,
          added_by: interaction.user.id,
          source: JSON.stringify(entry.source),
          created_at_ms: Date.now(),
        }),
      ),
    )()
    if (ids.length) invalidateWordFilterCache(guild.id)

    const added = plan.termCount - plan.skipped.length - plan.unsafe.length
    const reply = ids.length
      ? embed.success(
          'Words Added',
          `${added} word${added === 1 ? '' : 's'} converted into ${ids.length} optimized pattern${ids.length === 1 ? '' : 's'}.`,
        )
      : embed.warning(
          'Nothing New Added',
          plan.duplicates ? 'These words are already covered by existing patterns.' : 'None of the words could be converted with these options.',
        )
    if (ids.length) reply.addFields({ name: 'Filter IDs', value: ids.map((n) => `#${n}`).join(', ').slice(0, 1000) })
    reply.addFields({
      name: 'Options',
      value: `leet ${options.leet ? 'on' : 'off'}, gap ${options.gap ? 'on' : 'off'}, repeat ${options.repeat}, whole words ${options.boundaries ? 'on' : 'off'}`,
    })
    if (ids.length && plan.duplicates) {
      reply.addFields({ name: 'Already covered', value: `${plan.duplicates} pattern${plan.duplicates === 1 ? '' : 's'} already existed and ${plan.duplicates === 1 ? 'was' : 'were'} left out.` })
    }
    if (plan.skipped.length) {
      reply.addFields({
        name: 'Skipped (too long for one pattern)',
        value: `${plan.skipped.join(', ').slice(0, 900)}\nTry turning off gap or repeat.`,
      })
    }
    if (plan.unsafe.length) {
      reply.addFields({
        name: 'Skipped (unsafe or empty)',
        value: `${plan.unsafe.join(', ').slice(0, 900)}\nThese either repeat look-alike letters in a way that could hang the filter, or have no letters. Try repeat 0.`,
      })
    }
    if (!getGuildSettings(guild.id).word_filter_enabled) {
      reply.addFields({ name: 'Note', value: 'The word filter is off. Turn it on with /wordfilter enable.' })
    }
    await interaction.editReply({ embeds: [reply] })
    return
  }

  if (sub === 'remove') {
    const id = interaction.options.getInteger('id', true)
    const removed = deleteWordFilterById(id, guild.id)
    if (removed) invalidateWordFilterCache(guild.id)
    await interaction.reply({
      embeds: removed
        ? [embed.success('Pattern Removed', `Removed filter #${id}.`)]
        : [embed.error('Not Found', `No filter #${id} in this server.`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'removewords') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    const stored = listWordFiltersForGuild.all(guild.id) as StoredFilter[]
    const plan = planWordRemoval(stored, interaction.options.getString('words', true))

    if (plan.removed.length === 0) {
      const hint = plan.untracked
        ? ` ${plan.untracked} filter${plan.untracked === 1 ? ' was' : 's were'} added as raw regex or before words were tracked, so remove those by id with \`/wordfilter remove\`.`
        : ''
      await interaction.editReply({ embeds: [embed.warning('Nothing Removed', `None of those words are in a filter I can edit.${hint}`)] })
      return
    }

    for (const rebuilt of [...plan.updates, ...plan.inserts]) {
      const result = await validateRegexSafety(rebuilt.pattern, 'i')
      if (!result.safe) {
        await interaction.editReply({ embeds: [embed.error('Pattern Rejected', result.reason)] })
        return
      }
    }

    db.transaction(() => {
      for (const u of plan.updates) {
        updateWordFilterPattern.run({ id: u.id, guild_id: guild.id, pattern: u.pattern, source: JSON.stringify(u.source) })
      }
      for (const id of plan.deletes) deleteWordFilterById(id, guild.id)
      for (const ins of plan.inserts) {
        insertWordFilter({
          guild_id: guild.id,
          pattern: ins.pattern,
          flags: 'i',
          label: ins.label,
          added_by: interaction.user.id,
          source: JSON.stringify(ins.source),
          created_at_ms: Date.now(),
        })
      }
    })()
    invalidateWordFilterCache(guild.id)

    const touched = plan.updates.length + plan.deletes.length
    const reply = embed.success(
      'Words Removed',
      `Removed ${plan.removed.length} word${plan.removed.length === 1 ? '' : 's'} from ${touched} filter${touched === 1 ? '' : 's'}.`,
    )
    reply.addFields({ name: 'Removed', value: plan.removed.join(', ').slice(0, 1000) })
    const stillCaught = wordsStillCaught(stored, plan)
    if (stillCaught.length) {
      reply.addFields({
        name: 'Still caught',
        value: `${stillCaught.join(', ').slice(0, 700)}\nThese still trigger the filter because another word matches them, like a leet spelling or one part of a two-word entry. Remove that word too if you want them gone.`,
      })
    }
    if (plan.notFound.length) {
      const older = plan.untracked ? `\n${plan.untracked} older filter${plan.untracked === 1 ? ' has' : 's have'} no word list, remove those by id.` : ''
      reply.addFields({ name: 'Not found', value: plan.notFound.join(', ').slice(0, 900) + older })
    }
    await interaction.editReply({ embeds: [reply] })
    return
  }

  if (sub === 'list') {
    await interaction.reply({ ...renderFilterPage(guild.id, 0, interaction.user.id), flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'test') {
    const text = interaction.options.getString('text', true)
    const filters = getCompiledWordFilters(guild.id)
    const matches = matchingFilters(filters, text)
    await interaction.reply({
      embeds: [
        matches.length
          ? embed
              .warning('Would Be Filtered')
              .addFields({ name: 'Matched', value: matches.map((m) => `#${m.id} (${m.label})`).join(', ') })
          : embed.success('No Match', 'This text would not be filtered.'),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
}
