import {
  type ChatInputCommandInteraction,
  type Guild,
} from 'discord.js'
import { embed } from '../embed.js'

export async function handleAvatar(interaction: ChatInputCommandInteraction, _guild: Guild): Promise<void> {
  const user = interaction.options.getUser('user') ?? interaction.user
  const url = user.displayAvatarURL({ size: 4096 })

  await interaction.reply({
    embeds: [
      embed
        .info(`Avatar - ${user.username}`)
        .setImage(url)
        .setDescription(`[Open full size](${url})`),
    ],
  })
}
