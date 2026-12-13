import { PermissionFlagsBits } from 'discord.js'

export const MAX_REACTION_ROLES_PER_MESSAGE = 20
export const MAX_REACTION_ROLES_PER_GUILD = 250

const DANGEROUS_PERMISSIONS: Array<[string, bigint]> = [
  ['Administrator', PermissionFlagsBits.Administrator],
  ['Manage Server', PermissionFlagsBits.ManageGuild],
  ['Manage Roles', PermissionFlagsBits.ManageRoles],
  ['Manage Channels', PermissionFlagsBits.ManageChannels],
  ['Manage Webhooks', PermissionFlagsBits.ManageWebhooks],
  ['Manage Messages', PermissionFlagsBits.ManageMessages],
  ['Manage Threads', PermissionFlagsBits.ManageThreads],
  ['Manage Nicknames', PermissionFlagsBits.ManageNicknames],
  ['Manage Expressions', PermissionFlagsBits.ManageGuildExpressions],
  ['Ban Members', PermissionFlagsBits.BanMembers],
  ['Kick Members', PermissionFlagsBits.KickMembers],
  ['Moderate Members', PermissionFlagsBits.ModerateMembers],
  ['View Audit Log', PermissionFlagsBits.ViewAuditLog],
  ['Mute Members', PermissionFlagsBits.MuteMembers],
  ['Deafen Members', PermissionFlagsBits.DeafenMembers],
  ['Move Members', PermissionFlagsBits.MoveMembers],
  ['Manage Events', PermissionFlagsBits.ManageEvents],
  ['Mention Everyone', PermissionFlagsBits.MentionEveryone],
]

export function dangerousPermissions(permissions: bigint): string[] {
  return DANGEROUS_PERMISSIONS.filter(([, bit]) => (permissions & bit) === bit).map(([name]) => name)
}

export type RoleFacts = { id: string; managed: boolean; permissions: bigint; position: number }

export function roleBlockReason(role: RoleFacts, guildId: string, botTopPosition: number | null): string | null {
  if (role.id === guildId) return 'The @everyone role cannot be handed out.'
  if (role.managed) return 'That role is managed by a bot or integration, so it cannot be assigned.'
  if (botTopPosition === null || role.position >= botTopPosition) return 'That role is at or above my highest role, so I cannot assign it.'
  const dangerous = dangerousPermissions(role.permissions)
  if (dangerous.length > 0) return `That role has powerful permissions (${dangerous.join(', ')}), so it cannot be given out by reaction.`
  return null
}

export type MessageRef = { guildId: string; channelId: string; messageId: string }

const LINK_RE = /^https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/

export function parseMessageLink(input: string): MessageRef | null {
  const m = input.trim().match(LINK_RE)
  return m ? { guildId: m[1], channelId: m[2], messageId: m[3] } : null
}

export type ParsedEmoji = { key: string; react: string; custom: boolean }

const CUSTOM_RE = /^<a?:\w{2,32}:(\d{17,20})>$/
const PICTO = String.raw`\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?`
const UNICODE_RE = new RegExp(
  String.raw`^(?:[0-9#*]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|${PICTO}(?:\u200D${PICTO})*)$`,
  'u',
)

export const stripVariation = (s: string) => s.replace(/[\uFE0E\uFE0F]/g, '')

export function emojiKey(emoji: { id: string | null; name: string | null }): string | null {
  if (emoji.id) return emoji.id
  return emoji.name ? stripVariation(emoji.name) : null
}

export function parseEmojiInput(input: string): ParsedEmoji | null {
  const text = input.trim()
  const custom = text.match(CUSTOM_RE)
  if (custom) return { key: custom[1], react: text, custom: true }
  if (UNICODE_RE.test(text)) return { key: stripVariation(text), react: text, custom: false }
  return null
}

export type MappingRow = { emoji_key: string; role_id: string }

export function siblingMappings(rows: MappingRow[], chosenKey: string, chosenRoleId: string): MappingRow[] {
  return rows.filter((r) => r.emoji_key !== chosenKey && r.role_id !== chosenRoleId)
}
