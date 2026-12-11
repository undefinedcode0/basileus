import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
} from 'discord.js'
import { client } from '../client.js'
import { embed } from '../embed.js'

export async function handlePing(interaction: ChatInputCommandInteraction, _guild: Guild): Promise<void> {
  const t0 = Date.now()
  await interaction.reply({
    embeds: [embed.info('Pinging...')],
    flags: MessageFlags.Ephemeral,
  })
  const rtt = Date.now() - t0

  await interaction.editReply({
    embeds: [
      embed
        .success('Pong!')
        .addFields(
          { name: 'WebSocket', value: `${client.ws.ping} ms`, inline: true },
          { name: 'Interaction RTT', value: `${rtt} ms`, inline: true },
        ),
    ],
  })
}
