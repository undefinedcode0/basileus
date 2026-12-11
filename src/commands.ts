import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { LOG_CATEGORIES } from "./logging.js";
import { AUTOMOD_FEATURES } from "./automod.js";
import {
  DEFAULT_GREEN_EMOJI,
  DEFAULT_RED_EMOJI,
  MIN_MEMBER_HOURS_MAX,
  MUTE_MINUTES_MAX,
  MUTE_MINUTES_MIN,
  THRESHOLD_MAX,
  THRESHOLD_MIN,
} from "./votemute.js";

export const purgeCommand = new SlashCommandBuilder()
  .setName("purge")
  .setDescription("Delete messages in batches (supports large amounts).")
  .addIntegerOption((opt) =>
    opt
      .setName("amount")
      .setDescription("How many messages to delete.")
      .setMinValue(1)
      .setMaxValue(100000) // practical cap; logic still rate-limited by Discord
      .setRequired(true),
  )
  .addChannelOption((opt) =>
    opt
      .setName("channel")
      .setDescription("Channel to purge (default: current channel).")
      .setRequired(false),
  )
  .addUserOption((opt) =>
    opt
      .setName("user")
      .setDescription("Only delete messages from this user (optional).")
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("include_pinned")
      .setDescription("Also delete pinned messages (default: false).")
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("delete_old")
      .setDescription(
        "Also delete messages older than 14 days (slow). Default: false.",
      )
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const pingCommand = new SlashCommandBuilder()
  .setName("ping")
  .setDescription("Latency test.");

export const avatarCommand = new SlashCommandBuilder()
  .setName("avatar")
  .setDescription("Show a user's avatar in full size.")
  .addUserOption((opt) =>
    opt
      .setName("user")
      .setDescription("User (default: you)")
      .setRequired(false),
  );

export const warnCommand = new SlashCommandBuilder()
  .setName("warn")
  .setDescription("Warn a user.")
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addStringOption((opt) =>
    opt.setName("reason").setDescription("Reason").setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const warningsCommand = new SlashCommandBuilder()
  .setName("warnings")
  .setDescription("List warnings for a user.")
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addIntegerOption((opt) =>
    opt
      .setName("limit")
      .setDescription("How many to show (default 10)")
      .setMinValue(1)
      .setMaxValue(25)
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const clearWarningsCommand = new SlashCommandBuilder()
  .setName("clearwarnings")
  .setDescription("Clear all warnings for a user.")
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const unwarnCommand = new SlashCommandBuilder()
  .setName("unwarn")
  .setDescription("Remove a single warning by its ID (see /warnings).")
  .addIntegerOption((opt) =>
    opt
      .setName("id")
      .setDescription("Warning ID, shown as #id in /warnings")
      .setMinValue(1)
      .setRequired(true),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const kickCommand = new SlashCommandBuilder()
  .setName("kick")
  .setDescription("Kick a user.")
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addStringOption((opt) =>
    opt.setName("reason").setDescription("Reason").setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const banCommand = new SlashCommandBuilder()
  .setName("ban")
  .setDescription("Ban a user. Offers them an appeal if the server has an appeals server set.")
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addIntegerOption((opt) =>
    opt
      .setName("delete_days")
      .setDescription("Delete message history (0-7 days). Default 0.")
      .setMinValue(0)
      .setMaxValue(7)
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt.setName("reason").setDescription("Reason").setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName("duration")
      .setDescription("Make it a tempban, e.g. 12h, 3d, 2w (max 365d). Leave empty for a permanent ban.")
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("appeal")
      .setDescription("Let them appeal this (default: yes, no for tempbans).")
      .setRequired(false),
  );

export const lockdownCommand = new SlashCommandBuilder()
  .setName("lockdown")
  .setDescription(
    "Lock/unlock a channel or the whole server (@everyone overwrite).",
  )
  .addStringOption((opt) =>
    opt
      .setName("mode")
      .setDescription("Lockdown mode")
      .setRequired(true)
      .addChoices({ name: "on", value: "on" }, { name: "off", value: "off" }),
  )
  .addStringOption((opt) =>
    opt
      .setName("scope")
      .setDescription("Lockdown scope")
      .setRequired(true)
      .addChoices(
        { name: "channel", value: "channel" },
        { name: "server", value: "server" },
      ),
  )
  .addChannelOption((opt) =>
    opt
      .setName("channel")
      .setDescription(
        "Channel to lock (channel scope only). Default: current channel.",
      )
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName("reason")
      .setDescription("Reason (optional).")
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const caseCommand = new SlashCommandBuilder()
  .setName("case")
  .setDescription("Look up, list, edit or import ban/kick cases.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addSubcommand((sub) =>
    sub
      .setName("lookup")
      .setDescription("Look up a case by its number.")
      .addIntegerOption((opt) =>
        opt.setName("number").setDescription("Case number").setRequired(true).setMinValue(1),
      )
      .addBooleanOption((opt) =>
        opt
          .setName("ephemeral")
          .setDescription("Only visible to you (default: yes)")
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("list")
      .setDescription("Browse cases, 10 per page.")
      .addUserOption((opt) =>
        opt.setName("user").setDescription("Only cases for this user").setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName("action")
          .setDescription("Only bans or only kicks")
          .addChoices({ name: "Bans", value: "ban" }, { name: "Kicks", value: "kick" })
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt.setName("ephemeral").setDescription("Only visible to you (default: yes)").setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("edit")
      .setDescription("Update a case's reason.")
      .addIntegerOption((opt) =>
        opt.setName("number").setDescription("Case number").setRequired(true).setMinValue(1),
      )
      .addStringOption((opt) =>
        opt.setName("reason").setDescription("New reason").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("import")
      .setDescription("Import bans/kicks made outside this bot (audit log, last 45 days).")
      .addBooleanOption((opt) =>
        opt
          .setName("include_ban_list")
          .setDescription("Also import older bans from the ban list (moderator and date unknown)")
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("importfile")
      .setDescription("Import a Dyno moderator or warning log (Dyno is the only supported source for now).")
      .addAttachmentOption((opt) =>
        opt.setName("file").setDescription("The Dyno log: the dashboard's JSON response, or the table as text, CSV or TSV").setRequired(true),
      )
      .addBooleanOption((opt) =>
        opt.setName("dry_run").setDescription("Only show what would be imported (default: no)").setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName("timezone").setDescription("Time zone of the dates, like UTC or America/Chicago (default: UTC)").setRequired(false),
      ),
  );

export const helpCommand = new SlashCommandBuilder()
  .setName("help")
  .setDescription("List every command this bot has, grouped by category.")
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

// Discord hard-caps an embed at 25 fields. /history uses 3 static summary
// fields plus one field per entry plus, when truncated, a "Note" field -
// so the entry count itself must leave room for those, and for the timestamp
// field StampedEmbed appends: 25 - 3 - 1 - 1 = 20.
export const MAX_HISTORY_ENTRIES = 20

export const historyCommand = new SlashCommandBuilder()
  .setName("history")
  .setDescription("Show a user's edit/delete history in this server.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName("type")
      .setDescription("Filter by event type (default: both)")
      .setRequired(false)
      .addChoices(
        { name: "edits only", value: "edit" },
        { name: "deletes only", value: "delete" },
      ),
  )
  .addIntegerOption((opt) =>
    opt
      .setName("limit")
      .setDescription(`How many to show (default 10, max ${MAX_HISTORY_ENTRIES})`)
      .setMinValue(1)
      .setMaxValue(MAX_HISTORY_ENTRIES)
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const NOTE_MAX_LENGTH = 500;
export const NOTES_PER_PAGE = 5;

export const noteCommand = new SlashCommandBuilder()
  .setName("note")
  .setDescription("Private moderator notes on a user.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addSubcommand((sub) =>
    sub
      .setName("add")
      .setDescription("Attach a private note to a user.")
      .addUserOption((opt) =>
        opt.setName("user").setDescription("User").setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName("text")
          .setDescription("The note")
          .setMinLength(1)
          .setMaxLength(NOTE_MAX_LENGTH)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("list")
      .setDescription("Show the notes on a user.")
      .addUserOption((opt) =>
        opt.setName("user").setDescription("User").setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("page")
          .setDescription(`Page number, ${NOTES_PER_PAGE} notes per page (default 1)`)
          .setMinValue(1)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Delete a note by its id. Authors and Manage Server only.")
      .addIntegerOption((opt) =>
        opt
          .setName("id")
          .setDescription("The note id shown by /note list")
          .setMinValue(1)
          .setRequired(true),
      ),
  );

export const MAX_LINK_DOMAINS = 500;
export const LINK_DOMAINS_PER_PAGE = 20;

export const linkFilterCommand = new SlashCommandBuilder()
  .setName("linkfilter")
  .setDescription("Block scam domains and keep brand new accounts and members from posting links.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName("settings")
      .setDescription("Turn the link filter on or off and set the newcomer limits.")
      .addBooleanOption((opt) =>
        opt.setName("enabled").setDescription("Turn the whole link filter on or off").setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("new_account_hours")
          .setDescription("Accounts younger than this can't post links, 0 for no limit (default 24)")
          .setMinValue(0)
          .setMaxValue(720)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("new_member_minutes")
          .setDescription("Members who joined more recently than this can't post links, 0 for no limit (default 10)")
          .setMinValue(0)
          .setMaxValue(1440)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("block")
      .setDescription("Block a domain and everything under it. Matching messages are deleted.")
      .addStringOption((opt) =>
        opt.setName("domain").setDescription("For example evil.com").setMaxLength(253).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("allow")
      .setDescription("Let new accounts and new members post links to a domain.")
      .addStringOption((opt) =>
        opt.setName("domain").setDescription("For example example.com").setMaxLength(253).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Take a domain off the block or allow list.")
      .addStringOption((opt) =>
        opt.setName("domain").setDescription("The domain to remove").setMaxLength(253).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("list")
      .setDescription("Show the settings and the blocked and allowed domains.")
      .addStringOption((opt) =>
        opt
          .setName("kind")
          .setDescription("Only show one list (default: both)")
          .setRequired(false)
          .addChoices({ name: "blocked", value: "block" }, { name: "allowed", value: "allow" }),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("page")
          .setDescription(`Page number, ${LINK_DOMAINS_PER_PAGE} domains per page (default 1)`)
          .setMinValue(1)
          .setRequired(false),
      ),
  );

export const configCommand = new SlashCommandBuilder()
  .setName("config")
  .setDescription("Per-server settings: log channels by category, appeals server, and more.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName("setlogchannel")
      .setDescription("Set the default log channel, used by any kind of log that has no channel of its own.")
      .addChannelOption((opt) =>
        opt.setName("channel").setDescription("Log channel").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("setlog")
      .setDescription("Send one kind of log (moderation, messages, automod, joins) to its own channel.")
      .addStringOption((opt) =>
        opt
          .setName("category")
          .setDescription("Which logs")
          .addChoices(...LOG_CATEGORIES.map((c) => ({ name: c, value: c })))
          .setRequired(true),
      )
      .addChannelOption((opt) =>
        opt
          .setName("channel")
          .setDescription("Channel for these logs")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("clearlog")
      .setDescription("Send one kind of log back to the default log channel.")
      .addStringOption((opt) =>
        opt
          .setName("category")
          .setDescription("Which logs")
          .addChoices(...LOG_CATEGORIES.map((c) => ({ name: c, value: c })))
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("setappealserver")
      .setDescription("Set the appeals server removed users are invited to (the bot must be in it).")
      .addStringOption((opt) =>
        opt.setName("invite").setDescription("A permanent invite link to the appeals server").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("clearappealserver").setDescription("Stop offering appeals on bans and kicks."),
  )
  .addSubcommand((sub) =>
    sub.setName("show").setDescription("Show current settings for this server."),
  );

export const appealCommand = new SlashCommandBuilder()
  .setName("appeal")
  .setDescription("Appeal a ban or kick. Only works in the appeals server you were invited to.")
  .addSubcommand((sub) =>
    sub
      .setName("submit")
      .setDescription("Send your appeal to the moderators of the server you were removed from.")
      .addStringOption((opt) =>
        opt
          .setName("reason")
          .setDescription("Why should the decision be reversed?")
          .setMinLength(10)
          .setMaxLength(1000)
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("id")
          .setDescription("Appeal ID from the DM (only needed if you have more than one)")
          .setMinValue(1)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("status").setDescription("Check your appeals, including a rejoin invite if one was approved."),
  );

export const antiscamCommand = new SlashCommandBuilder()
  .setName("antiscam")
  .setDescription("Configure the deterministic image-scam detector (OCR + perceptual hashing).")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName("enable")
      .setDescription("Turn on automatic scam-image detection for this server."),
  )
  .addSubcommand((sub) =>
    sub
      .setName("disable")
      .setDescription("Turn off automatic scam-image detection for this server."),
  )
  .addSubcommand((sub) =>
    sub
      .setName("status")
      .setDescription("Show current antiscam settings and thresholds."),
  )
  .addSubcommand((sub) =>
    sub
      .setName("action")
      .setDescription("Set what happens when a scam image is detected.")
      .addStringOption((opt) =>
        opt
          .setName("mode")
          .setDescription("Action to take")
          .setRequired(true)
          .addChoices(
            { name: "ban", value: "ban" },
            { name: "kick", value: "kick" },
            { name: "alert_only (no action, just log)", value: "alert_only" },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("dm")
      .setDescription("Toggle whether the user gets a heads-up DM before action is taken.")
      .addBooleanOption((opt) =>
        opt.setName("enabled").setDescription("Send DM before action").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("threshold")
      .setDescription("Tune detection sensitivity.")
      .addIntegerOption((opt) =>
        opt
          .setName("phash_distance_max")
          .setDescription("Per-algorithm max Hamming distance (0-64) across dHash/aHash/pHash. Lower = stricter. Default 10.")
          .setMinValue(0)
          .setMaxValue(64)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("ocr_score_min")
          .setDescription("Min heuristic text score (0-100) to flag. Higher = stricter. Default 60.")
          .setMinValue(0)
          .setMaxValue(100)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("addhash")
      .setDescription("Add a known scam image's perceptual hash to the blocklist.")
      .addAttachmentOption((opt) =>
        opt.setName("image").setDescription("The scam image").setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName("label").setDescription("Short label, e.g. 'mrbeast-btc-giveaway-v1'").setRequired(true),
      )
      .addBooleanOption((opt) =>
        opt
          .setName("guild_only")
          .setDescription("Scope to this server only (default: shared across all servers this bot is in)")
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("listhashes").setDescription("List known scam-image hashes visible to this server."),
  )
  .addSubcommand((sub) =>
    sub
      .setName("removehash")
      .setDescription("Remove a scam-image hash by id (see /antiscam listhashes).")
      .addIntegerOption((opt) =>
        opt.setName("id").setDescription("Hash id").setRequired(true),
      ),
  );

export const timeoutCommand = new SlashCommandBuilder()
  .setName("timeout")
  .setDescription("Timeout a user (they can't talk, react, or join voice).")
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName("duration")
      .setDescription("e.g. 30s, 10m, 2h, 1d, 1w (max 28d). Bare numbers are minutes.")
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt.setName("reason").setDescription("Reason").setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const untimeoutCommand = new SlashCommandBuilder()
  .setName("untimeout")
  .setDescription("Remove a user's timeout.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User").setRequired(true),
  )
  .addStringOption((opt) =>
    opt.setName("reason").setDescription("Reason").setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const slowmodeCommand = new SlashCommandBuilder()
  .setName("slowmode")
  .setDescription("Set a channel's slowmode.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .addIntegerOption((opt) =>
    opt
      .setName("seconds")
      .setDescription("Seconds between messages (0 turns it off, max 21600).")
      .setMinValue(0)
      .setMaxValue(21600)
      .setRequired(true),
  )
  .addChannelOption((opt) =>
    opt
      .setName("channel")
      .setDescription("Channel (default: current channel).")
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const userinfoCommand = new SlashCommandBuilder()
  .setName("userinfo")
  .setDescription("Show info about a user.")
  .addUserOption((opt) =>
    opt.setName("user").setDescription("User (default: you)").setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: yes)")
      .setRequired(false),
  );

export const serverinfoCommand = new SlashCommandBuilder()
  .setName("serverinfo")
  .setDescription("Show info about this server.")
  .addBooleanOption((opt) =>
    opt
      .setName("ephemeral")
      .setDescription("Only visible to you (default: no - this is public by default)")
      .setRequired(false),
  );

export const wordFilterCommand = new SlashCommandBuilder()
  .setName("wordfilter")
  .setDescription("Content filter (e.g. slurs): add words or raw regex, remove, list, test, enable/disable.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) => sub.setName("enable").setDescription("Turn the word filter on for this server."))
  .addSubcommand((sub) => sub.setName("disable").setDescription("Turn the word filter off for this server."))
  .addSubcommand((sub) => sub.setName("status").setDescription("Show whether the filter is on and how many patterns are active."))
  .addSubcommand((sub) =>
    sub
      .setName("add")
      .setDescription("Add a raw regex pattern. Validated (syntax, length, flags, ReDoS stress test) before it's saved.")
      .addStringOption((opt) =>
        opt.setName("pattern").setDescription("Regex pattern (no slashes, e.g. \\bbadword\\b)").setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName("label").setDescription("Short label so you can recognize it in /wordfilter list").setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName("flags")
          .setDescription("Regex flags (default: i). Allowed: i, m, s, u. g and y are rejected.")
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("addwords")
      .setDescription("Add words, comma separated. Each is converted to a validated, optimized regex.")
      .addStringOption((opt) =>
        opt
          .setName("words")
          .setDescription("Comma separated. Wrap with * to match inside longer words, e.g. *bad*")
          .setMaxLength(4000)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName("label")
          .setDescription("Short label for these words, shown in /wordfilter list and the mod log")
          .setMaxLength(50)
          .setRequired(true),
      )
      .addBooleanOption((opt) =>
        opt
          .setName("leet")
          .setDescription("Also catch leetspeak like @ for a and 3 for e (default: on)")
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName("gap")
          .setDescription("Also catch separators between letters, like b.a.d or b a d (default: off)")
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("repeat")
          .setDescription("Let each letter repeat up to this many times, like baaad (0 to 5, default 0)")
          .setMinValue(0)
          .setMaxValue(5)
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName("boundaries")
          .setDescription("Only match whole words (default: on). Off also matches inside longer words")
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Remove a pattern by its id (see /wordfilter list).")
      .addIntegerOption((opt) => opt.setName("id").setDescription("Filter id").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("removewords")
      .setDescription("Remove words you added with addwords, one at a time.")
      .addStringOption((opt) =>
        opt
          .setName("words")
          .setDescription("Comma separated words to take out of the filter")
          .setMaxLength(4000)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("list").setDescription("List the filters and their words, with buttons to page through them."),
  )
  .addSubcommand((sub) =>
    sub
      .setName("test")
      .setDescription("Test sample text against every currently-enabled pattern, without posting a real message.")
      .addStringOption((opt) => opt.setName("text").setDescription("Sample text to test").setRequired(true)),
  );

export const automodCommand = new SlashCommandBuilder()
  .setName("automod")
  .setDescription("Configure the automod filters, spam guard, mod action limit, exempt channels and join gate.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub.setName("status").setDescription("Show current automod settings."),
  )
  .addSubcommand((sub) =>
    sub
      .setName("exempt")
      .setDescription("Stop a filter from acting in a channel, like a trading channel for the ad filter.")
      .addStringOption((opt) =>
        opt
          .setName("feature")
          .setDescription("Which filter")
          .addChoices(...AUTOMOD_FEATURES.map((f) => ({ name: f, value: f })))
          .setRequired(true),
      )
      .addChannelOption((opt) =>
        opt
          .setName("channel")
          .setDescription("Channel to exempt (threads inside it are exempt too)")
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("unexempt")
      .setDescription("Make a filter act in a channel again.")
      .addStringOption((opt) =>
        opt
          .setName("feature")
          .setDescription("Which filter")
          .addChoices(...AUTOMOD_FEATURES.map((f) => ({ name: f, value: f })))
          .setRequired(true),
      )
      .addChannelOption((opt) =>
        opt
          .setName("channel")
          .setDescription("Channel to stop exempting")
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("invites")
      .setDescription("Delete invite links to other servers from non-mods.")
      .addBooleanOption((opt) =>
        opt.setName("enabled").setDescription("Turn the filter on or off").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("ads")
      .setDescription("Delete selling/advertising messages from non-mods.")
      .addBooleanOption((opt) =>
        opt.setName("enabled").setDescription("Turn the filter on or off").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("mentions")
      .setDescription("Delete messages that ping too many users/roles and timeout the sender.")
      .addIntegerOption((opt) =>
        opt
          .setName("limit")
          .setDescription("Mentions per message that trigger it (0 turns it off).")
          .setMinValue(0)
          .setMaxValue(50)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("spam")
      .setDescription("Delete one message posted in 3+ channels within a minute and timeout the sender.")
      .addBooleanOption((opt) =>
        opt.setName("enabled").setDescription("Turn the spam guard on or off").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("modlimit")
      .setDescription("Cap bans and kicks per moderator per 10 minutes (server owner only).")
      .addIntegerOption((opt) =>
        opt
          .setName("limit")
          .setDescription("Bans plus kicks allowed per moderator (0 turns it off).")
          .setMinValue(0)
          .setMaxValue(50)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("joingate")
      .setDescription("Detect bursts of brand-new accounts joining (basic anti-raid).")
      .addBooleanOption((opt) =>
        opt.setName("enabled").setDescription("Turn the join gate on or off").setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("min_age_days")
          .setDescription("Accounts younger than this count as new (default 7).")
          .setMinValue(1)
          .setMaxValue(365)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("burst")
          .setDescription("New accounts within the window that trigger it (default 5).")
          .setMinValue(2)
          .setMaxValue(50)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("window_seconds")
          .setDescription("Window for counting a burst (default 60).")
          .setMinValue(10)
          .setMaxValue(600)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName("action")
          .setDescription("What to do when triggered (default alert).")
          .setRequired(false)
          .addChoices(
            { name: "alert (log only)", value: "alert" },
            { name: "kick the new accounts", value: "kick" },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("raidresponse")
      .setDescription("Lock down or slow the server automatically when the join gate detects a raid.")
      .addStringOption((opt) =>
        opt
          .setName("mode")
          .setDescription("What to do when a raid is detected")
          .setRequired(true)
          .addChoices(
            { name: "off", value: "off" },
            { name: "slowmode on public text channels", value: "slowmode" },
            { name: "lock public channels", value: "lock" },
          ),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("minutes")
          .setDescription("How long until it lifts itself, pushed back while the raid continues (default 10).")
          .setMinValue(1)
          .setMaxValue(240)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("slowmode_seconds")
          .setDescription("Slowmode to apply in slowmode mode (default 30).")
          .setMinValue(1)
          .setMaxValue(600)
          .setRequired(false),
      ),
  );

export const reactionRoleCommand = new SlashCommandBuilder()
  .setName("reactionrole")
  .setDescription("Give a role when members react to a message with an emoji.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
  .addSubcommand((sub) =>
    sub
      .setName("add")
      .setDescription("Make an emoji reaction on a message give a role.")
      .addStringOption((opt) =>
        opt.setName("message").setDescription("Link to the message (right click, Copy Message Link)").setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName("emoji").setDescription("A normal emoji, or a custom emoji from a server I am in").setRequired(true),
      )
      .addRoleOption((opt) => opt.setName("role").setDescription("The role to give").setRequired(true))
      .addBooleanOption((opt) =>
        opt
          .setName("exclusive")
          .setDescription("Only one role from this message at a time (applies to the whole message)")
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Stop an emoji on a message from giving its role.")
      .addStringOption((opt) => opt.setName("message").setDescription("Link to the message").setRequired(true))
      .addStringOption((opt) => opt.setName("emoji").setDescription("The emoji to unlink").setRequired(true)),
  )
  .addSubcommand((sub) => sub.setName("list").setDescription("Show every reaction role in this server."));

export const voteMuteCommand = new SlashCommandBuilder()
  .setName("votemute")
  .setDescription("Let members vote to temporarily mute a troll.")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub.setName("enable").setDescription("Turn member vote muting on."),
  )
  .addSubcommand((sub) =>
    sub.setName("disable").setDescription("Turn member vote muting off."),
  )
  .addSubcommand((sub) =>
    sub.setName("status").setDescription("Show how vote muting is set up."),
  )
  .addSubcommand((sub) =>
    sub
      .setName("config")
      .setDescription("Change the votes needed, mute length, or the emojis.")
      .addIntegerOption((opt) =>
        opt
          .setName("votes")
          .setDescription(`Mute votes needed (${THRESHOLD_MIN}-${THRESHOLD_MAX}, default 5)`)
          .setMinValue(THRESHOLD_MIN)
          .setMaxValue(THRESHOLD_MAX),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("minutes")
          .setDescription(`How long the mute lasts (${MUTE_MINUTES_MIN}-${MUTE_MINUTES_MAX}, default 10)`)
          .setMinValue(MUTE_MINUTES_MIN)
          .setMaxValue(MUTE_MINUTES_MAX),
      )
      .addIntegerOption((opt) =>
        opt
          .setName("min_member_hours")
          .setDescription("Hours someone must be in the server to vote (0-720, default 24)")
          .setMinValue(0)
          .setMaxValue(MIN_MEMBER_HOURS_MAX),
      )
      .addStringOption((opt) =>
        opt
          .setName("mute_emoji")
          .setDescription(`Emoji that votes to mute (default ${DEFAULT_RED_EMOJI})`),
      )
      .addStringOption((opt) =>
        opt
          .setName("keep_emoji")
          .setDescription(`Emoji that votes to keep them (default ${DEFAULT_GREEN_EMOJI})`),
      ),
  );
