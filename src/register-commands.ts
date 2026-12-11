import "dotenv/config";
import { REST, Routes } from "discord.js";
import {
  antiscamCommand,
  appealCommand,
  automodCommand,
  reactionRoleCommand,
  avatarCommand,
  banCommand,
  caseCommand,
  helpCommand,
  wordFilterCommand,
  clearWarningsCommand,
  configCommand,
  historyCommand,
  kickCommand,
  lockdownCommand,
  linkFilterCommand,
  noteCommand,
  pingCommand,
  unwarnCommand,
  warnCommand,
  warningsCommand,
  purgeCommand,
  serverinfoCommand,
  slowmodeCommand,
  timeoutCommand,
  untimeoutCommand,
  userinfoCommand,
  voteMuteCommand,
} from "./commands.js";

const token = process.env.DISCORD_TOKEN!;
const clientId = process.env.CLIENT_ID!;
// GUILD_ID is optional. Set it during development to register commands to a
// single test server instantly. Leave it unset for production - commands
// then register globally, so the bot works on any server it's invited to
// with no redeploy or per-server config needed (global commands can take up
// to an hour to propagate on first registration; guild commands are instant).
const guildId = process.env.GUILD_ID;

if (!token || !clientId) {
  throw new Error("Missing DISCORD_TOKEN or CLIENT_ID in .env");
}

const rest = new REST({ version: "10" }).setToken(token);

async function main() {
  const body = [
    pingCommand.toJSON(),
    avatarCommand.toJSON(),
    warnCommand.toJSON(),
    warningsCommand.toJSON(),
    clearWarningsCommand.toJSON(),
    unwarnCommand.toJSON(),
    kickCommand.toJSON(),
    banCommand.toJSON(),
    lockdownCommand.toJSON(),
    purgeCommand.toJSON(),
    configCommand.toJSON(),
    historyCommand.toJSON(),
    noteCommand.toJSON(),
    caseCommand.toJSON(),
    helpCommand.toJSON(),
    wordFilterCommand.toJSON(),
    antiscamCommand.toJSON(),
    linkFilterCommand.toJSON(),
    appealCommand.toJSON(),
    automodCommand.toJSON(),
    reactionRoleCommand.toJSON(),
    timeoutCommand.toJSON(),
    untimeoutCommand.toJSON(),
    slowmodeCommand.toJSON(),
    userinfoCommand.toJSON(),
    serverinfoCommand.toJSON(),
    voteMuteCommand.toJSON(),
  ];

  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    console.log(`Registered guild slash commands to guild ${guildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body });
    console.log("Registered GLOBAL slash commands (works on every server the bot is in).");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
