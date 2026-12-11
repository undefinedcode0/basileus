// usage: npx tsx scripts/refresh-help.ts <channelId> <messageId>
// rewrites an existing public /help message in place with the current command list.
// the message must have been sent by this bot; ephemeral replies cannot be edited.
import 'dotenv/config'
import { DiscordAPIError, REST, Routes } from 'discord.js'
import { buildHelpEmbed } from '../src/help.js'

const token = process.env.DISCORD_TOKEN
const [channelId, messageId] = process.argv.slice(2)
const isSnowflake = (s?: string) => !!s && /^\d{17,20}$/.test(s)

if (!token) throw new Error('Missing DISCORD_TOKEN in .env')
if (!isSnowflake(channelId) || !isSnowflake(messageId)) {
  console.error('usage: npx tsx scripts/refresh-help.ts <channelId> <messageId>')
  process.exit(1)
}

const reasons: Record<number, string> = {
  10003: 'unknown channel, or the bot is not in that server',
  10008: 'unknown message, check the message id and that it is in that channel',
  50001: 'the bot cannot see that channel',
  50005: 'that message was not sent by this bot',
}

const rest = new REST({ version: '10' }).setToken(token)

try {
  await rest.patch(Routes.channelMessage(channelId, messageId), { body: { embeds: [buildHelpEmbed().toJSON()] } })
  console.log(`updated message ${messageId} in channel ${channelId}`)
} catch (err) {
  if (err instanceof DiscordAPIError) {
    console.error(`discord rejected the edit (${err.code}): ${reasons[err.code as number] ?? err.message}`)
  } else {
    console.error(err)
  }
  process.exit(1)
}
