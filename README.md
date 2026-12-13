# basileus

a self-hosted discord moderation bot. one deployment serves any number of servers, and each server configures itself at runtime with slash commands. nothing in the source needs editing per server.

## features

- **moderation:** warn, kick, ban (with tempbans), timeout, slowmode, purge, lockdown and private mod notes. bans and kicks get per-server case numbers, and bans and kicks made outside the bot are recorded from the audit log.
- **appeals:** banned users can appeal through the bot, and mods approve or reject the appeal.
- **antiscam:** catches the "celebrity crypto giveaway" scams posted from hijacked accounts. it scans images (including animated webp) with three perceptual hashes plus ocr, and scans message text with the same keyword heuristic.
- **automod:** invite filter, link filter, mention spam, cross-channel spam, raid detection with automatic lockdown, a regex word filter that warns automatically, and a per-moderator action rate limit.
- **logging:** separate log channels for moderation, edits and deletes, and member joins, leaves and role changes. edit logs show a word-level diff.
- **community:** reaction roles and vote-mute.
- **migration:** `/case importfile` imports a dyno moderator or warning log.

run `/help` in discord for the full command list.

## defaults you should know about

**antiscam is on in every server the bot joins, with action `ban`.** a flagged message is deleted, the author is dmed recovery steps (password reset, 2fa, revoke authorized apps), and then banned, along with a cleanup of their messages from the last hour. accounts with administrator, manage server or a role at or above the bot are never auto-actioned. they are logged for a human to review instead. change the action per server with `/antiscam action` (`ban`, `kick` or `alert_only`), or turn it off. `alert_only` leaves the message up and only posts an alert to the log channel, so set one if you use it.

everything else is off until a server admin turns it on. join gate starts in `alert` mode.

## what it stores

everything goes in one sqlite file (`data.sqlite` by default):

- per-server settings, warnings, cases, mod notes, appeals and scheduled actions.
- edit and delete history (`audit_logs`), kept for `HISTORY_RETENTION_DAYS` days, 90 by default.
- recent message content (`message_cache`), only in servers that have a log channel set, so edit and delete logs survive a restart. pruned after 7 days.
- purge transcripts, kept for `PURGE_TRANSCRIPT_RETENTION_DAYS` days, 90 by default (0 keeps them forever).
- scam image hashes and detection records. images themselves are never stored, only their hashes.

daily backups are written to `BACKUP_DIR`. if you host this for servers that aren't yours, tell their owners what you keep and for how long.

## self-hosting

needs node 20 or newer and a bot application from the [discord developer portal](https://discord.com/developers/applications).

```
npm install
cp .env.example .env    # fill in DISCORD_TOKEN and CLIENT_ID
npm run register        # registers slash commands globally (set GUILD_ID to register to one test server instantly)
npm run build
npm start
```

in the developer portal, enable the **server members** and **message content** privileged intents on the bot page.

invite it with the `bot` and `applications.commands` scopes and these permissions: ban members, kick members, moderate members, manage messages, manage channels, manage roles, view audit log, view channel, send messages, read message history and add reactions. its role has to sit above any role it manages or acts on.

then, in each server, as a manage server admin:

```
/config setlogchannel #mod-log
/antiscam status
```

a systemd unit is in `deploy/discord-bot.service`. set `User` and `WorkingDirectory` to match your install.

ocr runs offline. the english model ships as the `@tesseract.js-data/eng` package, so nothing is downloaded at runtime.

### shared and server scam hashes

`/antiscam addhash` adds a known scam image. shared hashes apply in every server and can only be added by the application owner (or its team), because one bad shared hash would auto-ban everywhere. server hashes apply only where they were added and need manage server.

### updating

pull, then `npm install`, `npm run build` and restart. run `npm run register` again whenever commands change. the database migrates itself on startup and keeps a copy of the previous version next to it.

to remove leftover commands, for example guild-scoped ones from testing after switching to global:

```
npm run clear-commands -- --guild <guildId>
npm run clear-commands -- --global
```

## development

```
npm run dev     # watch mode
npm test
```

`npm run debug:antiscam -- <image>` runs the scam detector on a local file without discord. add `--against <other-image>` to compare two images, or `--db ./data.sqlite --guild <id>` to match against a server's real hashes. set `DEBUG_ANTISCAM=1` to log every scanned attachment while the bot runs.

weights and thresholds are in `src/antiscam.ts`.

## license

copyright (c) 2026 anagnorisis. licensed under the [gnu affero general public license v3.0](LICENSE).

you can run, modify and self-host basileus. if you run a modified version that other people interact with, including a bot invited into servers you don't own, you have to make your modified source available to them under the same license. `/help` links the source, so set `SOURCE_URL` to your fork if you change the code.
