// src/index.ts

import 'dotenv/config'
import { MessageFlags } from 'discord.js'
import { store } from './store.js'
import { client } from './client.js'
import { embed } from './embed.js'
import { commandHandlers } from './handlers/index.js'
import './memberlog.js'
import './messagelog.js'
import { invalidateLogChannelCache } from './modlog.js'
import { terminateOcrWorker } from './antiscam.js'
import { FILTER_PAGE_PREFIX } from './filterpager.js'
import { handleMessage } from './messagescan.js'
import { joinTracker } from './joingate.js'
import './auditsync.js'
import './reactionevents.js'
import './voteevents.js'
import { handleAppealButton, handleAppealRejectModal, handleFilterPageButton, handleCasesButton, handleVoteMuteButton } from './buttons.js'
import { scheduler } from './scheduledactions.js'
import { handlePurgeTranscriptButton, PURGE_TRANSCRIPT_PREFIX } from './purgebutton.js'
import { DASH_ACTION_PREFIX, handleDashActionButton } from './modactions.js'
import { pruneMessageCache, pruneHistory, runBackup, pruneInviteCache } from './maintenance.js'
import { startHeartbeat } from './heartbeat.js'
import { startDashboard } from './dashboard.js'

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const token = process.env.DISCORD_TOKEN!

if (!token) throw new Error('Missing DISCORD_TOKEN')

const { db } = store

client.once('clientReady', () => {
  console.log(`Logged in as ${client.user?.username}`)
  startHeartbeat(client)
  startDashboard()
  scheduler.start()
  pruneMessageCache()
  pruneHistory()
  pruneInviteCache()
  runBackup()
  setInterval(() => {
    pruneMessageCache()
    pruneHistory()
    pruneInviteCache()
    runBackup()
  }, 3_600_000).unref()
})

client.on('guildDelete', (guild) => {
  // DB state (guild_settings, scam_hashes, message_cache, audit_logs) is left
  // alone on purpose - if the bot gets re-invited later, config and history
  // should still be there. Only in-memory runtime state gets cleared here.
  invalidateLogChannelCache(guild.id)
  joinTracker.delete(guild.id)
  console.log(`[guildDelete] left guild ${guild.id} (${guild.name}) - cleared in-memory caches`)
})
client.on('messageCreate', (msg) => {
  handleMessage(msg).catch((err) => console.error('[messageCreate] handler error:', err))
})

client.on('interactionCreate', async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith(FILTER_PAGE_PREFIX)) {
    await handleFilterPageButton(interaction).catch((err) => console.error('[wordfilter] page button error:', err))
    return
  }
  if (interaction.isButton() && interaction.customId.startsWith('cases:')) {
    await handleCasesButton(interaction).catch((err) => console.error('[cases] button handler error:', err))
    return
  }
  if (interaction.isButton() && interaction.customId.startsWith('appeal:')) {
    await handleAppealButton(interaction).catch((err) => console.error('[appeal] button handler error:', err))
    return
  }
  if (interaction.isButton() && interaction.customId.startsWith('votemute:')) {
    await handleVoteMuteButton(interaction).catch((err) => console.error('[votemute] button handler error:', err))
    return
  }
  if (interaction.isButton() && interaction.customId.startsWith(DASH_ACTION_PREFIX)) {
    await handleDashActionButton(interaction).catch((err) => console.error('[dashboard] confirm failed:', err))
    return
  }

  if (interaction.isButton() && interaction.customId.startsWith(PURGE_TRANSCRIPT_PREFIX)) {
    await handlePurgeTranscriptButton(interaction).catch((err) => console.error('[purge] transcript button error:', err))
    return
  }
  if (interaction.isModalSubmit() && interaction.customId.startsWith('appeal:')) {
    await handleAppealRejectModal(interaction).catch((err) => console.error('[appeal] modal handler error:', err))
    return
  }
  if (!interaction.isChatInputCommand()) return

  try {
  if (!interaction.inGuild()) {
    await interaction.reply({
      embeds: [embed.error('Server Only', 'This command can only be used inside a server.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const guild = interaction.guild
  if (!guild) return

  const handler = commandHandlers[interaction.commandName]
  if (handler) {
    await handler(interaction, guild)
    return
  }

  } catch (err) {
    // one safety net for every command above - without this, any uncaught
    // error partway through a handler (a Discord API error, a bug) leaves
    // the person staring at "in progress" forever with no error and no way
    // to know whether it worked, since discord.js doesn't catch rejections
    // from an async event listener on its own.
    console.error(`[interactionCreate] unhandled error in /${interaction.commandName}:`, err)
    const errorEmbed = embed.error('Something Went Wrong', 'An unexpected error occurred while running this command. It has been logged.')
    try {
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({ embeds: [errorEmbed], flags: MessageFlags.Ephemeral })
      } else {
        await interaction.reply({ embeds: [errorEmbed], flags: MessageFlags.Ephemeral })
      }
    } catch (notifyErr) {
      console.error('[interactionCreate] also failed to notify the user:', notifyErr)
    }
  }
})

process.on('unhandledRejection', (err) => {
  console.error('[process] unhandled rejection:', err)
})

process.on('uncaughtException', (err) => {
  console.error('[process] uncaught exception:', err)
  process.exit(1)
})

let shuttingDown = false

async function shutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[process] received ${signal}, shutting down...`)
  setTimeout(() => process.exit(1), 5000).unref() // force-exit if cleanup hangs

  await terminateOcrWorker().catch(() => {})
  try {
    db.close()
  } catch {}
  client.destroy()
  process.exit(0)
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))

client.login(token)