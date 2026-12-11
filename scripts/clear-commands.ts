// usage:
//   npx tsx scripts/clear-commands.ts --global
//   npx tsx scripts/clear-commands.ts --guild <guildId>
//
// Wipes commands by overwriting with an empty list - the same PUT mechanism
// register-commands.ts uses to register, just with nothing in the body.
// A full overwrite always replaces the whole set for that scope; there's no
// partial/incremental delete via this route.
import 'dotenv/config'
import { REST, Routes } from 'discord.js'

const token = process.env.DISCORD_TOKEN!
const clientId = process.env.CLIENT_ID!

if (!token || !clientId) {
  throw new Error('Missing DISCORD_TOKEN or CLIENT_ID in .env')
}

const rest = new REST({ version: '10' }).setToken(token)

async function main() {
  const args = process.argv.slice(2)
  const isGlobal = args.includes('--global')
  const guildFlagIndex = args.indexOf('--guild')
  const guildId = guildFlagIndex !== -1 ? args[guildFlagIndex + 1] : null

  if (!isGlobal && !guildId) {
    console.error('usage: npx tsx scripts/clear-commands.ts --global')
    console.error('       npx tsx scripts/clear-commands.ts --guild <guildId>')
    process.exit(1)
  }

  if (isGlobal) {
    await rest.put(Routes.applicationCommands(clientId), { body: [] })
    console.log('Cleared all GLOBAL commands. This can take up to an hour to disappear from clients, same propagation delay as registering.')
  } else if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: [] })
    console.log(`Cleared all guild-scoped commands for guild ${guildId}. This is usually near-instant.`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
