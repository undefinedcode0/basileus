import { Colors, type EmbedBuilder } from 'discord.js'
import { StampedEmbed } from './embed.js'
import {
  antiscamCommand,
  appealCommand,
  automodCommand,
  reactionRoleCommand,
  avatarCommand,
  banCommand,
  caseCommand,
  clearWarningsCommand,
  configCommand,
  helpCommand,
  historyCommand,
  kickCommand,
  lockdownCommand,
  linkFilterCommand,
  noteCommand,
  pingCommand,
  purgeCommand,
  serverinfoCommand,
  slowmodeCommand,
  timeoutCommand,
  unwarnCommand,
  untimeoutCommand,
  userinfoCommand,
  voteMuteCommand,
  warnCommand,
  warningsCommand,
  wordFilterCommand,
} from './commands.js'

type Described = { name: string; description: string }

export const HELP_SECTIONS: { name: string; commands: Described[] }[] = [
  {
    name: 'Moderation',
    commands: [warnCommand, unwarnCommand, clearWarningsCommand, kickCommand, banCommand, timeoutCommand, untimeoutCommand, slowmodeCommand, lockdownCommand, purgeCommand],
  },
  { name: 'Case & History Lookup', commands: [warningsCommand, caseCommand, historyCommand, noteCommand] },
  { name: 'Automod & Config', commands: [configCommand, antiscamCommand, automodCommand, linkFilterCommand, wordFilterCommand, reactionRoleCommand, voteMuteCommand] },
  { name: 'Utility', commands: [pingCommand, avatarCommand, userinfoCommand, serverinfoCommand, appealCommand, helpCommand] },
]

const line = (c: Described) => `\`/${c.name}\` - ${c.description}`

export function buildHelpEmbed(): EmbedBuilder {
  return new StampedEmbed()
    .setColor(Colors.Blurple)
    .setTitle('Commands')
    .addFields(HELP_SECTIONS.map((s) => ({ name: s.name, value: s.commands.map(line).join('\n') })))
}
