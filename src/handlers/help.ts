import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
} from 'discord.js'
import { buildHelpEmbed } from '../help.js'

export async function handleHelp(interaction: ChatInputCommandInteraction, _guild: Guild): Promise<void> {
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true
  await interaction.reply({ embeds: [buildHelpEmbed()], flags: ephemeral ? MessageFlags.Ephemeral : undefined })
}
