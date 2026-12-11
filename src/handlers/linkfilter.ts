import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { LINK_DOMAINS_PER_PAGE, MAX_LINK_DOMAINS } from '../commands.js'
import { embed } from '../embed.js'
import { describeLinkFilter, linkListCache } from '../linklists.js'
import { defangUrl, normalizeDomain } from '../linkscan.js'
import { logModAction } from '../modlog.js'
import { clip } from '../util.js'
import { store } from '../store.js'

const { upsertLinkDomain, deleteLinkDomain, listLinkDomains, countLinkDomains, getLinkDomain, getGuildSettings, updateGuildSettings } = store

export async function handleLinkfilter(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const actor = await guild.members.fetch(interaction.user.id)
  if (!actor.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Manage Server** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const sub = interaction.options.getSubcommand()
  const settingsNow = getGuildSettings(guild.id)

  if (sub === 'settings') {
    const hours = interaction.options.getInteger('new_account_hours')
    const minutes = interaction.options.getInteger('new_member_minutes')
    updateGuildSettings(guild.id, {
      link_filter_enabled: interaction.options.getBoolean('enabled', true) ? 1 : 0,
      ...(hours !== null ? { link_new_account_hours: hours } : {}),
      ...(minutes !== null ? { link_new_member_minutes: minutes } : {}),
    })
    await interaction.reply({
      embeds: [embed.success('Link Filter Updated').addFields({ name: 'Status', value: describeLinkFilter(getGuildSettings(guild.id)) })],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'block' || sub === 'allow') {
    const domain = normalizeDomain(interaction.options.getString('domain', true))
    if (!domain) {
      await interaction.reply({
        embeds: [embed.error('Invalid Domain', 'Give a domain like `evil.com`, without spaces. IP addresses are not supported.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const existing = getLinkDomain.get(guild.id, domain) as { kind: 'block' | 'allow' } | undefined
    if (existing?.kind === sub) {
      await interaction.reply({
        embeds: [embed.info('Already Listed', `\`${domain}\` is already on the ${sub === 'block' ? 'block' : 'allow'} list.`)],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    if (!existing && (countLinkDomains.get(guild.id) as { count: number }).count >= MAX_LINK_DOMAINS) {
      await interaction.reply({
        embeds: [embed.error('List Full', `A server can list up to ${MAX_LINK_DOMAINS} domains. Remove some first.`)],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    upsertLinkDomain.run({ guild_id: guild.id, domain, kind: sub, added_by: interaction.user.id, created_at_ms: Date.now() })
    linkListCache.delete(guild.id)
    const done = sub === 'block' ? 'Domain Blocked' : 'Domain Allowed'
    const notes = [
      existing ? `Moved from the ${existing.kind === 'block' ? 'block' : 'allow'} list.` : null,
      !settingsNow.link_filter_enabled ? 'The link filter is off, turn it on with `/linkfilter settings`.' : null,
    ].filter(Boolean)
    await interaction.reply({
      embeds: [embed.success(done, `\`${domain}\` and everything under it.${notes.length ? `\n${notes.join(' ')}` : ''}`)],
      flags: MessageFlags.Ephemeral,
    })
    await logModAction(guild.id, `Link ${done}`, [
      { name: 'Domain', value: `\`${defangUrl(domain)}\``, inline: true },
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
    ])
    return
  }

  if (sub === 'remove') {
    const domain = normalizeDomain(interaction.options.getString('domain', true))
    const removed = domain ? deleteLinkDomain.run(guild.id, domain).changes : 0
    if (!domain || !removed) {
      await interaction.reply({
        embeds: [embed.error('Not Listed', 'That domain is not on the block or allow list.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    linkListCache.delete(guild.id)
    await interaction.reply({ embeds: [embed.success('Domain Removed', `\`${domain}\` is off the list.`)], flags: MessageFlags.Ephemeral })
    await logModAction(guild.id, 'Link Domain Removed', [
      { name: 'Domain', value: `\`${defangUrl(domain)}\``, inline: true },
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
    ])
    return
  }

  if (sub === 'list') {
    const kind = interaction.options.getString('kind') as 'block' | 'allow' | null
    const all = listLinkDomains.all(guild.id) as Array<{ domain: string; kind: 'block' | 'allow' }>
    const rows = kind ? all.filter((r) => r.kind === kind) : all
    const pages = Math.max(1, Math.ceil(rows.length / LINK_DOMAINS_PER_PAGE))
    const page = Math.min(interaction.options.getInteger('page') ?? 1, pages)
    const slice = rows.slice((page - 1) * LINK_DOMAINS_PER_PAGE, page * LINK_DOMAINS_PER_PAGE)
    await interaction.reply({
      embeds: [
        embed
          .info('Link Filter')
          .setDescription(
            slice.length
              ? slice.map((r) => `${r.kind === 'block' ? 'blocked' : 'allowed'}: \`${clip(r.domain, 150)}\``).join('\n')
              : '*Nothing on the list yet.*',
          )
          .addFields(
            { name: 'Status', value: describeLinkFilter(settingsNow) },
            { name: 'Domains', value: `${rows.length}`, inline: true },
            { name: 'Page', value: `${page}/${pages}`, inline: true },
          ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
}
