import type { ChatInputCommandInteraction, Guild } from 'discord.js'
import { handleAntiscam } from './antiscam.js'
import { handleAppeal } from './appeal.js'
import { handleAutomod } from './automod.js'
import { handleAvatar } from './avatar.js'
import { handleBan } from './ban.js'
import { handleCase } from './case.js'
import { handleClearwarnings } from './clearwarnings.js'
import { handleConfig } from './config.js'
import { handleHelp } from './help.js'
import { handleHistory } from './history.js'
import { handleKick } from './kick.js'
import { handleLinkfilter } from './linkfilter.js'
import { handleLockdown } from './lockdown.js'
import { handleNote } from './note.js'
import { handlePing } from './ping.js'
import { handlePurge } from './purge.js'
import { handleReactionrole } from './reactionrole.js'
import { handleServerinfo } from './serverinfo.js'
import { handleSlowmode } from './slowmode.js'
import { handleTimeout } from './timeout.js'
import { handleUntimeout } from './untimeout.js'
import { handleUnwarn } from './unwarn.js'
import { handleUserinfo } from './userinfo.js'
import { handleVotemute } from './votemute.js'
import { handleWarn } from './warn.js'
import { handleWarnings } from './warnings.js'
import { handleWordfilter } from './wordfilter.js'

export type CommandHandler = (interaction: ChatInputCommandInteraction, guild: Guild) => Promise<void>

// one file per slash command, looked up by command name from the interaction dispatcher in index.ts
export const commandHandlers: Record<string, CommandHandler> = {
  antiscam: handleAntiscam,
  appeal: handleAppeal,
  automod: handleAutomod,
  avatar: handleAvatar,
  ban: handleBan,
  case: handleCase,
  clearwarnings: handleClearwarnings,
  config: handleConfig,
  help: handleHelp,
  history: handleHistory,
  kick: handleKick,
  linkfilter: handleLinkfilter,
  lockdown: handleLockdown,
  note: handleNote,
  ping: handlePing,
  purge: handlePurge,
  reactionrole: handleReactionrole,
  serverinfo: handleServerinfo,
  slowmode: handleSlowmode,
  timeout: handleTimeout,
  untimeout: handleUntimeout,
  unwarn: handleUnwarn,
  userinfo: handleUserinfo,
  votemute: handleVotemute,
  warn: handleWarn,
  warnings: handleWarnings,
  wordfilter: handleWordfilter,
}
