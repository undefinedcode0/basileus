import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { decompilePattern } from "./wordlist-decompile.js";
import { DIGIT_GUARD, OLD_DIGIT_GUARD, buildPatterns } from "./wordlist-regex.js";
import { parseWordSource } from "./wordfilter.js";
import type { ScheduledRow } from "./scheduler.js";

export type ReactionRoleRow = {
  id: number
  guild_id: string
  channel_id: string
  message_id: string
  emoji_key: string
  emoji_display: string
  role_id: string
  exclusive: number
  created_by: string
  created_at_ms: number
}

export function initDb(dbPath: string) {
  const hadData = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("journal_size_limit = 67108864");

  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,               -- 'edit' | 'delete'
      message_id TEXT NOT NULL,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      author_id TEXT,
      author_tag TEXT,
      content_before TEXT,
      content_after TEXT,
      attachments_json TEXT,
      message_created_at_ms INTEGER,
      event_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_guild_time
      ON audit_logs (guild_id, event_at_ms);

    CREATE INDEX IF NOT EXISTS idx_audit_logs_channel_time
      ON audit_logs (channel_id, event_at_ms);

    CREATE INDEX IF NOT EXISTS idx_audit_logs_guild_author_time
      ON audit_logs (guild_id, author_id, event_at_ms);

    CREATE TABLE IF NOT EXISTS warns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      reason TEXT,
      created_at_ms INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'manual',   -- 'manual' | 'wordfilter'
      removed_by TEXT,
      removed_at_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_warns_guild_user_time
      ON warns (guild_id, user_id, created_at_ms);

    -- snapshots for restoring @everyone overwrite after lockdown
    CREATE TABLE IF NOT EXISTS lockdown_snapshots (
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      allow_bits TEXT NOT NULL,  -- store bigint as string
      deny_bits TEXT NOT NULL,   -- store bigint as string
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (guild_id, channel_id, role_id)
    );

    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id TEXT PRIMARY KEY,
      log_channel_id TEXT,
      antiscam_enabled INTEGER NOT NULL DEFAULT 1,
      antiscam_action TEXT NOT NULL DEFAULT 'ban',       -- 'ban' | 'kick' | 'alert_only'
      antiscam_dm_before_action INTEGER NOT NULL DEFAULT 1,
      antiscam_phash_distance_max INTEGER NOT NULL DEFAULT 10,
      antiscam_ocr_score_min INTEGER NOT NULL DEFAULT 60,
      invite_filter_enabled INTEGER NOT NULL DEFAULT 0,
      mention_limit INTEGER NOT NULL DEFAULT 0,
      join_gate_enabled INTEGER NOT NULL DEFAULT 0,
      join_gate_min_age_days INTEGER NOT NULL DEFAULT 7,
      join_gate_burst INTEGER NOT NULL DEFAULT 5,
      join_gate_window_seconds INTEGER NOT NULL DEFAULT 60,
      join_gate_action TEXT NOT NULL DEFAULT 'alert',    -- 'alert' | 'kick'
      word_filter_enabled INTEGER NOT NULL DEFAULT 0,
      ad_filter_enabled INTEGER NOT NULL DEFAULT 0,
      spam_filter_enabled INTEGER NOT NULL DEFAULT 0,
      mod_action_limit INTEGER NOT NULL DEFAULT 0,
      appeal_guild_id TEXT,
      appeal_invite_code TEXT,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS automod_exemptions (
      guild_id TEXT NOT NULL,
      feature TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, feature, channel_id)
    );

    CREATE TABLE IF NOT EXISTS log_channels (
      guild_id TEXT NOT NULL,
      category TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, category)
    );

    CREATE TABLE IF NOT EXISTS appeals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      action_reason TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      case_number INTEGER,
      status TEXT NOT NULL DEFAULT 'offered',
      appeal_text TEXT,
      created_at_ms INTEGER NOT NULL,
      submitted_at_ms INTEGER,
      review_channel_id TEXT,
      review_message_id TEXT,
      resolved_by TEXT,
      resolved_at_ms INTEGER,
      resolution_note TEXT,
      invite_url TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_appeals_user ON appeals (user_id, status);
    CREATE INDEX IF NOT EXISTS idx_appeals_guild ON appeals (guild_id, status);

    -- guild_id NULL = shared across every guild; non-null = scoped to that guild only
    CREATE TABLE IF NOT EXISTS scam_hashes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT,
      dhash TEXT NOT NULL,
      ahash TEXT,
      phash TEXT,
      label TEXT NOT NULL,
      added_by TEXT NOT NULL,
      added_guild_id TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_scam_hashes_guild
      ON scam_hashes (guild_id);

    CREATE TABLE IF NOT EXISTS scam_detections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      attachment_url TEXT,
      dhash TEXT,
      ahash TEXT,
      phash TEXT,
      matched_hash_id INTEGER,
      matched_algorithms TEXT,   -- JSON array
      match_distances TEXT,      -- JSON object
      ocr_excerpt TEXT,
      heuristic_score INTEGER,
      heuristic_hits TEXT,       -- JSON array
      action_taken TEXT NOT NULL, -- 'ban' | 'kick' | 'alert_only' | 'skipped_hierarchy'
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_scam_detections_guild_time
      ON scam_detections (guild_id, created_at_ms);

    -- a local copy of recent message content/attachments, keyed by message id.
    -- Discord's gateway never sends the OLD content on an edit or delete event -
    -- discord.js only has it if the message happens to still be in its own
    -- in-memory cache, which is empty after every restart. This table is what
    -- makes edit/delete logging survive a restart: we write our own copy on
    -- every message we see, and read it back on edit/delete instead of relying
    -- on discord.js's transient cache. Pruned on a timer, see MESSAGE_CACHE_RETENTION_MS.
    CREATE TABLE IF NOT EXISTS message_cache (
      message_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      author_tag TEXT NOT NULL,
      content TEXT NOT NULL,
      attachments_json TEXT,
      created_at_ms INTEGER NOT NULL,
      edited_at_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_message_cache_created
      ON message_cache (created_at_ms);

    CREATE TABLE IF NOT EXISTS reaction_roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      emoji_key TEXT NOT NULL,
      emoji_display TEXT NOT NULL,
      role_id TEXT NOT NULL,
      exclusive INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_reaction_roles_message_emoji
      ON reaction_roles (message_id, emoji_key);

    CREATE INDEX IF NOT EXISTS idx_reaction_roles_guild
      ON reaction_roles (guild_id);

    -- court-style case numbers for ban/kick, so a mod can say "see case #42"
    -- and anyone can look it up later. case_number is sequential PER GUILD
    -- (starts at 1 in each server), not a global counter across every server
    -- this bot is in - a small, meaningful number like a real case docket,
    -- not an arbitrary large one shared across unrelated servers.
    CREATE TABLE IF NOT EXISTS mod_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      case_number INTEGER NOT NULL,
      action_type TEXT NOT NULL,   -- 'ban' | 'kick'
      target_id TEXT NOT NULL,
      target_tag TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      moderator_tag TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      edited_by TEXT,
      edited_at_ms INTEGER,
      source TEXT NOT NULL DEFAULT 'bot',   -- 'bot' | 'audit' | 'import'
      audit_entry_id TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_mod_cases_guild_number
      ON mod_cases (guild_id, case_number);

    CREATE INDEX IF NOT EXISTS idx_mod_cases_guild_target
      ON mod_cases (guild_id, target_id);

    -- mod-editable regex content filters (e.g. slurs), validated for ReDoS
    -- safety at add-time by src/regex-safety.ts before ever reaching this table
    CREATE TABLE IF NOT EXISTS word_filters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      pattern TEXT NOT NULL,
      flags TEXT NOT NULL DEFAULT 'i',
      label TEXT NOT NULL,
      added_by TEXT NOT NULL,
      source TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_word_filters_guild
      ON word_filters (guild_id);
  `);

  function columnExists(table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    return cols.some((c) => c.name === column)
  }

  // everything that existed before versioned migrations; idempotent so already-upgraded files pass through untouched
  function migrateLegacyColumns() {
    // cases recorded from the audit log (live) or imported (backfill) carry where they came from
    if (!columnExists('mod_cases', 'source')) db.exec(`ALTER TABLE mod_cases ADD COLUMN source TEXT NOT NULL DEFAULT 'bot'`)
    if (!columnExists('mod_cases', 'audit_entry_id')) db.exec(`ALTER TABLE mod_cases ADD COLUMN audit_entry_id TEXT`)
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mod_cases_audit_entry
        ON mod_cases (guild_id, audit_entry_id) WHERE audit_entry_id IS NOT NULL
    `)

    if (!columnExists('scam_hashes', 'dhash')) {
      if (columnExists('scam_hashes', 'phash')) {
        db.exec(`ALTER TABLE scam_hashes RENAME COLUMN phash TO dhash`)
      }
      if (!columnExists('scam_hashes', 'ahash')) db.exec(`ALTER TABLE scam_hashes ADD COLUMN ahash TEXT`)
      if (!columnExists('scam_hashes', 'phash')) db.exec(`ALTER TABLE scam_hashes ADD COLUMN phash TEXT`)
    }

    if (!columnExists('scam_detections', 'dhash')) {
      if (columnExists('scam_detections', 'phash')) {
        db.exec(`ALTER TABLE scam_detections RENAME COLUMN phash TO dhash`)
      }
      if (!columnExists('scam_detections', 'ahash')) db.exec(`ALTER TABLE scam_detections ADD COLUMN ahash TEXT`)
      if (!columnExists('scam_detections', 'phash')) db.exec(`ALTER TABLE scam_detections ADD COLUMN phash TEXT`)
    }
    if (!columnExists('scam_detections', 'matched_algorithms'))
      db.exec(`ALTER TABLE scam_detections ADD COLUMN matched_algorithms TEXT`)
    if (!columnExists('scam_detections', 'match_distances'))
      db.exec(`ALTER TABLE scam_detections ADD COLUMN match_distances TEXT`)

    if (!columnExists('scam_hashes', 'added_guild_id')) {
      db.exec(`ALTER TABLE scam_hashes ADD COLUMN added_guild_id TEXT`)
    }

    const settingsMigrations: Array<[string, string]> = [
      ['invite_filter_enabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['mention_limit', 'INTEGER NOT NULL DEFAULT 0'],
      ['join_gate_enabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['join_gate_min_age_days', 'INTEGER NOT NULL DEFAULT 7'],
      ['join_gate_burst', 'INTEGER NOT NULL DEFAULT 5'],
      ['join_gate_window_seconds', 'INTEGER NOT NULL DEFAULT 60'],
      ['join_gate_action', "TEXT NOT NULL DEFAULT 'alert'"],
      ['word_filter_enabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['ad_filter_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ]
    for (const [column, ddl] of settingsMigrations) {
      if (!columnExists('guild_settings', column)) db.exec(`ALTER TABLE guild_settings ADD COLUMN ${column} ${ddl}`)
    }

    if (!columnExists('mod_cases', 'edited_by')) db.exec(`ALTER TABLE mod_cases ADD COLUMN edited_by TEXT`)
    if (!columnExists('mod_cases', 'edited_at_ms')) db.exec(`ALTER TABLE mod_cases ADD COLUMN edited_at_ms INTEGER`)
  }

  // append new migrations to the end; never edit or reorder existing entries
  function addAppealSettings() {
    if (!columnExists('guild_settings', 'appeal_guild_id')) db.exec(`ALTER TABLE guild_settings ADD COLUMN appeal_guild_id TEXT`)
    if (!columnExists('guild_settings', 'appeal_invite_code')) db.exec(`ALTER TABLE guild_settings ADD COLUMN appeal_invite_code TEXT`)
  }

  function addWordFilterSource() {
    if (!columnExists('word_filters', 'source')) db.exec(`ALTER TABLE word_filters ADD COLUMN source TEXT`)
  }

  function backfillWordFilterSources() {
    const rows = db.prepare(`SELECT id, pattern FROM word_filters WHERE source IS NULL AND flags = 'i'`).all() as Array<{ id: number; pattern: string }>
    const save = db.prepare(`UPDATE word_filters SET source = ? WHERE id = ? AND source IS NULL`)
    for (const r of rows) {
      const recovered = decompilePattern(r.pattern)
      if (recovered) save.run(JSON.stringify(recovered), r.id)
    }
  }

  function addWarnKindAndSoftDelete() {
    if (!columnExists('warns', 'kind')) db.exec(`ALTER TABLE warns ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual'`)
    if (!columnExists('warns', 'removed_by')) db.exec(`ALTER TABLE warns ADD COLUMN removed_by TEXT`)
    if (!columnExists('warns', 'removed_at_ms')) db.exec(`ALTER TABLE warns ADD COLUMN removed_at_ms INTEGER`)
    db.exec(`UPDATE warns SET kind = 'wordfilter' WHERE kind = 'manual' AND reason LIKE 'Word filter: banned word (filter #%'`)
  }

  function addSpamAndModLimitSettings() {
    if (!columnExists('guild_settings', 'spam_filter_enabled')) {
      db.exec(`ALTER TABLE guild_settings ADD COLUMN spam_filter_enabled INTEGER NOT NULL DEFAULT 0`)
    }
    if (!columnExists('guild_settings', 'mod_action_limit')) {
      db.exec(`ALTER TABLE guild_settings ADD COLUMN mod_action_limit INTEGER NOT NULL DEFAULT 0`)
    }
  }

  function addScheduledActions() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT,
        action TEXT NOT NULL,        -- 'unban' | 'lockdown_release' | ...
        execute_at_ms INTEGER NOT NULL,
        payload TEXT,                -- json, handler-specific
        status TEXT NOT NULL DEFAULT 'pending',   -- 'pending' | 'failed'
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_scheduled_due
        ON scheduled_actions (status, execute_at_ms);

      CREATE INDEX IF NOT EXISTS idx_scheduled_target
        ON scheduled_actions (guild_id, user_id, action);
    `)
  }

  function addRaidResponse() {
    if (!columnExists('lockdown_snapshots', 'source')) {
      db.exec(`ALTER TABLE lockdown_snapshots ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`)
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS slowmode_snapshots (
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        prev_seconds INTEGER NOT NULL,
        applied_seconds INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (guild_id, channel_id)
      );
    `)

    const raidColumns: Array<[string, string]> = [
      ['raid_response_mode', "TEXT NOT NULL DEFAULT 'off'"],
      ['raid_response_minutes', 'INTEGER NOT NULL DEFAULT 10'],
      ['raid_slowmode_seconds', 'INTEGER NOT NULL DEFAULT 30'],
    ]
    for (const [column, ddl] of raidColumns) {
      if (!columnExists('guild_settings', column)) db.exec(`ALTER TABLE guild_settings ADD COLUMN ${column} ${ddl}`)
    }
  }

  function addModNotes() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mod_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mod_notes_user
        ON mod_notes (guild_id, user_id, created_at_ms);
    `)
  }

  function addLinkFilter() {
    const linkColumns: Array<[string, string]> = [
      ['link_filter_enabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['link_new_account_hours', 'INTEGER NOT NULL DEFAULT 24'],
      ['link_new_member_minutes', 'INTEGER NOT NULL DEFAULT 10'],
    ]
    for (const [column, ddl] of linkColumns) {
      if (!columnExists('guild_settings', column)) db.exec(`ALTER TABLE guild_settings ADD COLUMN ${column} ${ddl}`)
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS link_domains (
        guild_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('block', 'allow')),
        added_by TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (guild_id, domain)
      );
    `)
  }

  function addVoteMute() {
    const voteColumns: Array<[string, string]> = [
      ['votemute_enabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['votemute_threshold', 'INTEGER NOT NULL DEFAULT 5'],
      ['votemute_minutes', 'INTEGER NOT NULL DEFAULT 10'],
      ['votemute_min_member_hours', 'INTEGER NOT NULL DEFAULT 24'],
      ['votemute_red_emoji', 'TEXT'],
      ['votemute_green_emoji', 'TEXT'],
    ]
    for (const [column, ddl] of voteColumns) {
      if (!columnExists('guild_settings', column)) db.exec(`ALTER TABLE guild_settings ADD COLUMN ${column} ${ddl}`)
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS vote_mutes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_tag TEXT NOT NULL,
        content TEXT NOT NULL,
        red_voters TEXT NOT NULL,
        green_voters TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'upheld' | 'overturned' | 'blocked' | 'failed'
        created_at_ms INTEGER NOT NULL,
        ends_at_ms INTEGER,
        resolved_by TEXT,
        resolved_at_ms INTEGER,
        review_channel_id TEXT,
        review_message_id TEXT,
        UNIQUE (guild_id, message_id)
      );

      CREATE INDEX IF NOT EXISTS idx_vote_mutes_target
        ON vote_mutes (guild_id, target_id, created_at_ms);

      CREATE TABLE IF NOT EXISTS vote_ballots (
        guild_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        vote TEXT NOT NULL CHECK (vote IN ('red', 'green')),
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (message_id, user_id)
      );
    `)
  }

  function addPurgeTranscripts() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS purge_transcripts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_count INTEGER NOT NULL,
        parts_gz BLOB NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
    `)
  }

  // patterns saved by the older builder can backtrack for minutes, rebuild them from their words
  function rebuildWordFilterPatterns() {
    type Row = { id: number; guild_id: string; pattern: string; label: string; added_by: string; source: string; created_at_ms: number }
    const rows = db.prepare(`SELECT * FROM word_filters WHERE source IS NOT NULL AND flags = 'i'`).all() as Row[]
    const update = db.prepare(`UPDATE word_filters SET pattern = ?, source = ? WHERE id = ?`)
    const remove = db.prepare(`DELETE FROM word_filters WHERE id = ?`)
    const insert = db.prepare(`
      INSERT INTO word_filters (guild_id, pattern, flags, label, added_by, source, created_at_ms)
      VALUES (?, ?, 'i', ?, ?, ?, ?)
    `)
    for (const r of rows) {
      const source = parseWordSource(r.source)
      if (!source) continue
      const built = buildPatterns(source.terms.join(','), source.opts)
      const dropped = [...built.unsafe, ...built.skipped]
      if (dropped.length) {
        console.warn(`[wordfilter] guild ${r.guild_id} filter #${r.id} (${r.label}): dropped ${dropped.join(', ')}`)
      }
      const [first, ...rest] = built.entries
      if (!first) {
        remove.run(r.id)
        continue
      }
      if (!dropped.length && !rest.length && first.pattern === r.pattern) continue
      const saved = (terms: string[]) => JSON.stringify({ terms, opts: source.opts })
      update.run(first.pattern, saved(first.terms), r.id)
      for (const e of rest) insert.run(r.guild_id, e.pattern, r.label, r.added_by, saved(e.terms), r.created_at_ms)
    }
  }

  const migrations: Array<() => void> = [
    migrateLegacyColumns,
    addAppealSettings,
    addWordFilterSource,
    backfillWordFilterSources,
    addWarnKindAndSoftDelete,
    addSpamAndModLimitSettings,
    addScheduledActions,
    addRaidResponse,
    addModNotes,
    addLinkFilter,
    addVoteMute,
    addPurgeTranscripts,
    rebuildWordFilterPatterns,
  ]
  const schemaVersion = db.pragma('user_version', { simple: true }) as number
  if (schemaVersion < migrations.length) {
    if (hadData) {
      const snapshot = `${dbPath}.premigrate-v${schemaVersion}-to-v${migrations.length}.sqlite`
      fs.rmSync(snapshot, { force: true })
      db.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`)
    }
    db.transaction(() => {
      for (let v = schemaVersion; v < migrations.length; v++) migrations[v]()
      db.pragma(`user_version = ${migrations.length}`)
    })()
  }

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (
      event_type, message_id, guild_id, channel_id, author_id, author_tag,
      content_before, content_after, attachments_json, message_created_at_ms, event_at_ms
    ) VALUES (
      @event_type, @message_id, @guild_id, @channel_id, @author_id, @author_tag,
      @content_before, @content_after, @attachments_json, @message_created_at_ms, @event_at_ms
    )
  `);

  const listAuditForUser = db.prepare(`
    SELECT event_type, channel_id, content_before, content_after, attachments_json, event_at_ms
    FROM audit_logs
    WHERE guild_id = ? AND author_id = ? AND (@event_type IS NULL OR event_type = @event_type)
    ORDER BY event_at_ms DESC
    LIMIT @limit
  `);

  const countAuditForUser = db.prepare(`
    SELECT COUNT(*) AS count
    FROM audit_logs
    WHERE guild_id = ? AND author_id = ? AND (@event_type IS NULL OR event_type = @event_type)
  `);

  const insertWarn = db.prepare(`
    INSERT INTO warns (guild_id, user_id, moderator_id, reason, kind, created_at_ms)
    VALUES (@guild_id, @user_id, @moderator_id, @reason, @kind, @created_at_ms)
  `);

  const listWarns = db.prepare(`
    SELECT id, moderator_id, reason, created_at_ms
    FROM warns
    WHERE guild_id = ? AND user_id = ? AND removed_at_ms IS NULL
    ORDER BY created_at_ms DESC
    LIMIT ?
  `);

  const countWarns = db.prepare(`
    SELECT COUNT(*) as count
    FROM warns
    WHERE guild_id = ? AND user_id = ? AND removed_at_ms IS NULL
  `);

  const countRecentWarnsByKind = db.prepare(`
    SELECT COUNT(*) as count
    FROM warns
    WHERE guild_id = ? AND user_id = ? AND created_at_ms >= ? AND kind = ? AND removed_at_ms IS NULL
  `);

  const clearWarns = db.prepare(`
    UPDATE warns SET removed_by = ?, removed_at_ms = ?
    WHERE guild_id = ? AND user_id = ? AND removed_at_ms IS NULL
  `);

  const getWarn = db.prepare(`
    SELECT user_id FROM warns WHERE id = ? AND guild_id = ? AND removed_at_ms IS NULL
  `);

  const deleteWarn = db.prepare(`
    UPDATE warns SET removed_by = ?, removed_at_ms = ?
    WHERE id = ? AND guild_id = ? AND removed_at_ms IS NULL
    RETURNING user_id, moderator_id, reason, created_at_ms
  `);

  const upsertLockdownSnapshot = db.prepare(`
    INSERT INTO lockdown_snapshots (guild_id, channel_id, role_id, allow_bits, deny_bits, created_at_ms, source)
    VALUES (@guild_id, @channel_id, @role_id, @allow_bits, @deny_bits, @created_at_ms, @source)
    ON CONFLICT(guild_id, channel_id, role_id) DO UPDATE SET source = 'manual' WHERE excluded.source = 'manual'
  `);

  const getLockdownSnapshot = db.prepare(`
    SELECT allow_bits, deny_bits
    FROM lockdown_snapshots
    WHERE guild_id = ? AND channel_id = ? AND role_id = ?
  `);

  const deleteLockdownSnapshot = db.prepare(`
    DELETE FROM lockdown_snapshots
    WHERE guild_id = ? AND channel_id = ? AND role_id = ?
  `)

  const insertScheduledStmt = db.prepare(`
    INSERT INTO scheduled_actions (guild_id, user_id, action, execute_at_ms, payload, created_at_ms)
    VALUES (@guild_id, @user_id, @action, @execute_at_ms, @payload, @created_at_ms)
  `)

  const cancelScheduledStmt = db.prepare(`
    DELETE FROM scheduled_actions
    WHERE guild_id = ? AND user_id IS ? AND action = ? AND status = 'pending'
  `)

  const listDueScheduledStmt = db.prepare(`
    SELECT id, guild_id, user_id, action, execute_at_ms, payload, attempts
    FROM scheduled_actions
    WHERE status = 'pending' AND execute_at_ms <= ?
    ORDER BY execute_at_ms
    LIMIT ?
  `)

  const completeScheduledStmt = db.prepare(`DELETE FROM scheduled_actions WHERE id = ?`)

  const retryScheduledStmt = db.prepare(`
    UPDATE scheduled_actions SET attempts = attempts + 1, execute_at_ms = ?, last_error = ? WHERE id = ?
  `)

  const failScheduledStmt = db.prepare(`
    UPDATE scheduled_actions SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?
  `)

  type NewScheduledAction = {
    guild_id: string
    user_id: string | null
    action: string
    execute_at_ms: number
    payload?: string | null
  }

  const scheduleActionTxn = db.transaction((fields: NewScheduledAction): number => {
    cancelScheduledStmt.run(fields.guild_id, fields.user_id, fields.action)
    const res = insertScheduledStmt.run({ ...fields, payload: fields.payload ?? null, created_at_ms: Date.now() })
    return Number(res.lastInsertRowid)
  })

  /** One pending row per guild + user + action: scheduling again replaces the earlier one. Returns the row id. */
  function scheduleAction(fields: NewScheduledAction): number {
    return scheduleActionTxn(fields)
  }

  /** Drops pending rows for a guild + user + action. Returns how many were removed. */
  function cancelScheduledActions(guildId: string, userId: string | null, action: string): number {
    return cancelScheduledStmt.run(guildId, userId, action).changes
  }

  function listDueScheduled(nowMs: number, limit: number): ScheduledRow[] {
    return listDueScheduledStmt.all(nowMs, limit) as ScheduledRow[]
  }

  function completeScheduled(id: number): void {
    completeScheduledStmt.run(id)
  }

  function retryScheduledAt(id: number, atMs: number, error: string): void {
    retryScheduledStmt.run(atMs, error, id)
  }

  function failScheduled(id: number, error: string): void {
    failScheduledStmt.run(error, id)
  }

  const listLockdownSnapshotsBySource = db.prepare(`
    SELECT channel_id, role_id FROM lockdown_snapshots WHERE guild_id = ? AND source = ?
  `)

  const upsertSlowmodeSnapshot = db.prepare(`
    INSERT INTO slowmode_snapshots (guild_id, channel_id, prev_seconds, applied_seconds, created_at_ms)
    VALUES (@guild_id, @channel_id, @prev_seconds, @applied_seconds, @created_at_ms)
    ON CONFLICT(guild_id, channel_id) DO UPDATE SET applied_seconds = excluded.applied_seconds
  `)

  const listSlowmodeSnapshots = db.prepare(`
    SELECT channel_id, prev_seconds, applied_seconds FROM slowmode_snapshots WHERE guild_id = ?
  `)

  const deleteSlowmodeSnapshot = db.prepare(`DELETE FROM slowmode_snapshots WHERE guild_id = ? AND channel_id = ?`)

  const hasPendingScheduledStmt = db.prepare(`
    SELECT 1 FROM scheduled_actions
    WHERE guild_id = ? AND user_id IS ? AND action = ? AND status = 'pending'
    LIMIT 1
  `)

  function hasPendingScheduled(guildId: string, userId: string | null, action: string): boolean {
    return hasPendingScheduledStmt.get(guildId, userId, action) !== undefined
  }

  const insertModNoteStmt = db.prepare(`
    INSERT INTO mod_notes (guild_id, user_id, author_id, content, created_at_ms)
    VALUES (@guild_id, @user_id, @author_id, @content, @created_at_ms)
  `)

  function addModNote(fields: {
    guild_id: string
    user_id: string
    author_id: string
    content: string
    created_at_ms: number
  }): number {
    return Number(insertModNoteStmt.run(fields).lastInsertRowid)
  }

  const listModNotes = db.prepare(`
    SELECT id, author_id, content, created_at_ms FROM mod_notes
    WHERE guild_id = ? AND user_id = ?
    ORDER BY created_at_ms DESC, id DESC
    LIMIT ? OFFSET ?
  `)

  const countModNotes = db.prepare(`SELECT COUNT(*) AS count FROM mod_notes WHERE guild_id = ? AND user_id = ?`)

  const getModNote = db.prepare(`
    SELECT id, guild_id, user_id, author_id, content, created_at_ms FROM mod_notes WHERE id = ?
  `)

  const deleteModNote = db.prepare(`DELETE FROM mod_notes WHERE id = ? AND guild_id = ?`)

  // one row per server and domain: adding a domain again with the other kind moves it between the lists
  const upsertLinkDomain = db.prepare(`
    INSERT INTO link_domains (guild_id, domain, kind, added_by, created_at_ms)
    VALUES (@guild_id, @domain, @kind, @added_by, @created_at_ms)
    ON CONFLICT(guild_id, domain) DO UPDATE SET
      kind = excluded.kind, added_by = excluded.added_by, created_at_ms = excluded.created_at_ms
  `)

  const deleteLinkDomain = db.prepare(`DELETE FROM link_domains WHERE guild_id = ? AND domain = ?`)

  const listLinkDomains = db.prepare(`
    SELECT domain, kind, added_by, created_at_ms FROM link_domains WHERE guild_id = ? ORDER BY domain
  `)

  const countLinkDomains = db.prepare(`SELECT COUNT(*) AS count FROM link_domains WHERE guild_id = ?`)

  const getLinkDomain = db.prepare(`SELECT kind FROM link_domains WHERE guild_id = ? AND domain = ?`)

  const upsertVoteBallot = db.prepare(`
    INSERT INTO vote_ballots (guild_id, message_id, user_id, vote, created_at_ms)
    VALUES (@guild_id, @message_id, @user_id, @vote, @created_at_ms)
    ON CONFLICT(message_id, user_id) DO UPDATE SET vote = excluded.vote, created_at_ms = excluded.created_at_ms
  `)

  const deleteVoteBallot = db.prepare(`DELETE FROM vote_ballots WHERE message_id = ? AND user_id = ? AND vote = ?`)

  const deleteVoteBallotsForMessage = db.prepare(`DELETE FROM vote_ballots WHERE message_id = ?`)

  const listVoteBallots = db.prepare(`SELECT user_id, vote FROM vote_ballots WHERE message_id = ? ORDER BY created_at_ms`)

  // the unique (guild, message) key is the claim: only one caller gets changes = 1 for a given message
  const claimVoteMute = db.prepare(`
    INSERT OR IGNORE INTO vote_mutes (
      guild_id, channel_id, message_id, target_id, target_tag, content,
      red_voters, green_voters, status, created_at_ms, ends_at_ms
    ) VALUES (
      @guild_id, @channel_id, @message_id, @target_id, @target_tag, @content,
      @red_voters, @green_voters, @status, @created_at_ms, @ends_at_ms
    )
  `)

  const getVoteMute = db.prepare(`SELECT * FROM vote_mutes WHERE id = ?`)

  const getVoteMuteForMessage = db.prepare(`SELECT id, status FROM vote_mutes WHERE guild_id = ? AND message_id = ?`)

  const setVoteMuteStatus = db.prepare(`UPDATE vote_mutes SET status = ? WHERE id = ?`)

  const setVoteMuteReviewMessage = db.prepare(`UPDATE vote_mutes SET review_channel_id = ?, review_message_id = ? WHERE id = ?`)

  const resolveVoteMute = db.prepare(`
    UPDATE vote_mutes SET status = @status, resolved_by = @by, resolved_at_ms = @now
    WHERE id = @id AND status = 'pending'
  `)

  const countRecentVoteMutes = db.prepare(`
    SELECT COUNT(*) AS count FROM vote_mutes
    WHERE guild_id = ? AND created_at_ms > ? AND status NOT IN ('blocked', 'failed')
  `)

  const hasRecentVoteMuteFor = db.prepare(`
    SELECT 1 AS hit FROM vote_mutes
    WHERE guild_id = ? AND target_id = ? AND created_at_ms > ? AND status NOT IN ('blocked', 'failed')
    LIMIT 1
  `)

  const pruneVoteBallots = db.prepare(`DELETE FROM vote_ballots WHERE created_at_ms < ?`)

  const pruneVoteMutes = db.prepare(`DELETE FROM vote_mutes WHERE created_at_ms < ?`)

  const getGuildSettingsRaw = db.prepare(`
    SELECT * FROM guild_settings WHERE guild_id = ?
  `)

  const insertDefaultGuildSettings = db.prepare(`
    INSERT INTO guild_settings (guild_id, updated_at_ms)
    VALUES (?, ?)
    ON CONFLICT(guild_id) DO NOTHING
  `)

  type GuildSettings = {
    guild_id: string
    log_channel_id: string | null
    antiscam_enabled: number
    antiscam_action: 'ban' | 'kick' | 'alert_only'
    antiscam_dm_before_action: number
    antiscam_phash_distance_max: number
    antiscam_ocr_score_min: number
    invite_filter_enabled: number
    mention_limit: number
    join_gate_enabled: number
    join_gate_min_age_days: number
    join_gate_burst: number
    join_gate_window_seconds: number
    join_gate_action: 'alert' | 'kick'
    raid_response_mode: 'off' | 'slowmode' | 'lock'
    raid_response_minutes: number
    raid_slowmode_seconds: number
    link_filter_enabled: number
    link_new_account_hours: number
    link_new_member_minutes: number
    word_filter_enabled: number
    ad_filter_enabled: number
    spam_filter_enabled: number
    mod_action_limit: number
    votemute_enabled: number
    votemute_threshold: number
    votemute_minutes: number
    votemute_min_member_hours: number
    votemute_red_emoji: string | null
    votemute_green_emoji: string | null
    appeal_guild_id: string | null
    appeal_invite_code: string | null
    updated_at_ms: number
  }

  const settingsCache = new Map<string, GuildSettings>()

  function getGuildSettings(guildId: string): GuildSettings {
    const hit = settingsCache.get(guildId)
    if (hit) return hit
    let row = getGuildSettingsRaw.get(guildId) as GuildSettings | undefined
    if (!row) {
      insertDefaultGuildSettings.run(guildId, Date.now())
      row = getGuildSettingsRaw.get(guildId) as GuildSettings
    }
    settingsCache.set(guildId, row)
    return row
  }

  const SETTING_COLUMNS = new Set(
    (db.prepare(`PRAGMA table_info(guild_settings)`).all() as Array<{ name: string }>)
      .map((c) => c.name)
      .filter((name) => name !== 'guild_id' && name !== 'updated_at_ms'),
  )

  function updateGuildSettings(guildId: string, fields: Partial<Omit<GuildSettings, 'guild_id' | 'updated_at_ms'>>) {
    getGuildSettings(guildId)
    const keys = Object.keys(fields).filter((k) => SETTING_COLUMNS.has(k) && (fields as any)[k] !== undefined)
    if (keys.length === 0) return
    const assignments = keys.map((k) => `${k} = @${k}`).join(', ')
    db.prepare(`UPDATE guild_settings SET ${assignments}, updated_at_ms = @updated_at_ms WHERE guild_id = @guild_id`).run({
      ...Object.fromEntries(keys.map((k) => [k, (fields as any)[k]])),
      guild_id: guildId,
      updated_at_ms: Date.now(),
    })
    settingsCache.delete(guildId)
  }

  const addAutomodExemptionRow = db.prepare(`INSERT OR IGNORE INTO automod_exemptions (guild_id, feature, channel_id) VALUES (?, ?, ?)`)
  const removeAutomodExemptionRow = db.prepare(`DELETE FROM automod_exemptions WHERE guild_id = ? AND feature = ? AND channel_id = ?`)
  const listAutomodExemptionRows = db.prepare(`SELECT feature, channel_id FROM automod_exemptions WHERE guild_id = ?`)

  const exemptionCache = new Map<string, Record<string, string[]>>()

  function getAutomodExemptions(guildId: string): Record<string, string[]> {
    const hit = exemptionCache.get(guildId)
    if (hit) return hit
    const rows = listAutomodExemptionRows.all(guildId) as Array<{ feature: string; channel_id: string }>
    const grouped: Record<string, string[]> = {}
    for (const r of rows) (grouped[r.feature] ??= []).push(r.channel_id)
    exemptionCache.set(guildId, grouped)
    return grouped
  }

  function addAutomodExemption(guildId: string, feature: string, channelId: string): boolean {
    const added = addAutomodExemptionRow.run(guildId, feature, channelId).changes > 0
    exemptionCache.delete(guildId)
    return added
  }

  function removeAutomodExemption(guildId: string, feature: string, channelId: string): boolean {
    const removed = removeAutomodExemptionRow.run(guildId, feature, channelId).changes > 0
    exemptionCache.delete(guildId)
    return removed
  }

  const setLogChannelRow = db.prepare(`
    INSERT INTO log_channels (guild_id, category, channel_id) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, category) DO UPDATE SET channel_id = excluded.channel_id
  `)

  const clearLogChannelRow = db.prepare(`DELETE FROM log_channels WHERE guild_id = ? AND category = ?`)

  const listLogChannelRows = db.prepare(`SELECT category, channel_id FROM log_channels WHERE guild_id = ?`)

  const logOverrideCache = new Map<string, Record<string, string>>()

  function getLogOverrides(guildId: string): Record<string, string> {
    const hit = logOverrideCache.get(guildId)
    if (hit) return hit
    const rows = listLogChannelRows.all(guildId) as Array<{ category: string; channel_id: string }>
    const overrides = Object.fromEntries(rows.map((r) => [r.category, r.channel_id]))
    logOverrideCache.set(guildId, overrides)
    return overrides
  }

  function setLogOverride(guildId: string, category: string, channelId: string) {
    setLogChannelRow.run(guildId, category, channelId)
    logOverrideCache.delete(guildId)
  }

  function clearLogOverride(guildId: string, category: string): boolean {
    const removed = clearLogChannelRow.run(guildId, category).changes > 0
    logOverrideCache.delete(guildId)
    return removed
  }

  const insertAppealRow = db.prepare(`
    INSERT INTO appeals (guild_id, user_id, action, action_reason, moderator_id, created_at_ms)
    VALUES (@guild_id, @user_id, @action, @action_reason, @moderator_id, @created_at_ms)
  `)

  function insertAppeal(row: {
    guild_id: string
    user_id: string
    action: 'ban' | 'kick'
    action_reason: string
    moderator_id: string
    created_at_ms: number
  }): number {
    return Number(insertAppealRow.run(row).lastInsertRowid)
  }

  const getAppeal = db.prepare(`SELECT * FROM appeals WHERE id = ?`)

  const listOpenAppealsForUser = db.prepare(`
    SELECT * FROM appeals WHERE user_id = ? AND status = 'offered' AND created_at_ms >= ? ORDER BY id DESC
  `)

  const listAppealsForUser = db.prepare(`SELECT * FROM appeals WHERE user_id = ? ORDER BY id DESC LIMIT ?`)

  const setAppealCase = db.prepare(`UPDATE appeals SET case_number = ? WHERE id = ?`)

  const submitAppeal = db.prepare(`
    UPDATE appeals SET status = 'submitted', appeal_text = @text, submitted_at_ms = @now
    WHERE id = @id AND status = 'offered'
  `)

  const setAppealReviewMessage = db.prepare(`UPDATE appeals SET review_channel_id = ?, review_message_id = ? WHERE id = ?`)

  const resolveAppeal = db.prepare(`
    UPDATE appeals SET status = @status, resolved_by = @by, resolved_at_ms = @now, resolution_note = @note
    WHERE id = @id AND status = 'submitted'
  `)

  const revertAppeal = db.prepare(`
    UPDATE appeals SET status = 'submitted', resolved_by = NULL, resolved_at_ms = NULL, resolution_note = NULL
    WHERE id = ? AND status = ?
  `)

  const setAppealInvite = db.prepare(`UPDATE appeals SET invite_url = ? WHERE id = ?`)

  const deleteAppeal = db.prepare(`DELETE FROM appeals WHERE id = ? AND status = 'offered'`)

  const insertScamHash = db.prepare(`
    INSERT INTO scam_hashes (guild_id, dhash, ahash, phash, label, added_by, added_guild_id, created_at_ms)
    VALUES (@guild_id, @dhash, @ahash, @phash, @label, @added_by, @added_guild_id, @created_at_ms)
  `)

  const listScamHashesForGuild = db.prepare(`
    SELECT * FROM scam_hashes WHERE guild_id IS NULL OR guild_id = ?
  `)

  const getScamHash = db.prepare(`SELECT * FROM scam_hashes WHERE id = ?`)

  const deleteScamHashById = db.prepare(`DELETE FROM scam_hashes WHERE id = ?`)

  const nextCaseNumberStmt = db.prepare(`
    SELECT COALESCE(MAX(case_number), 0) + 1 AS next FROM mod_cases WHERE guild_id = ?
  `)

  const insertModCaseStmt = db.prepare(`
    INSERT INTO mod_cases (
      guild_id, case_number, action_type, target_id, target_tag, moderator_id, moderator_tag, reason, created_at_ms,
      source, audit_entry_id
    ) VALUES (
      @guild_id, @case_number, @action_type, @target_id, @target_tag, @moderator_id, @moderator_tag, @reason, @created_at_ms,
      @source, @audit_entry_id
    )
  `)

  type NewModCase = {
    guild_id: string
    action_type: 'ban' | 'kick'
    target_id: string
    target_tag: string
    moderator_id: string
    moderator_tag: string
    reason: string
    created_at_ms: number
    source?: 'bot' | 'audit' | 'import'
    audit_entry_id?: string | null
  }

  const createModCaseTxn = db.transaction((fields: NewModCase): number => {
    const caseNumber = (nextCaseNumberStmt.get(fields.guild_id) as { next: number }).next
    insertModCaseStmt.run({
      ...fields,
      source: fields.source ?? 'bot',
      audit_entry_id: fields.audit_entry_id ?? null,
      case_number: caseNumber,
    })
    return caseNumber
  })

  // all-or-nothing, so a failed import never leaves half the cases behind
  const createModCasesTxn = db.transaction((rows: NewModCase[]): number[] => rows.map((r) => createModCaseTxn(r)))

  function createModCases(rows: NewModCase[]): number[] {
    return createModCasesTxn(rows)
  }

  const listDynoWarns = db.prepare(`
    SELECT user_id, reason, created_at_ms FROM warns WHERE guild_id = ? AND reason LIKE '[Dyno%'
  `)

  type ImportedWarn = { guild_id: string; user_id: string; moderator_id: string; reason: string; created_at_ms: number }

  const importDynoTxn = db.transaction((cases: NewModCase[], warns: ImportedWarn[]): number[] => {
    const numbers = cases.map((c) => createModCaseTxn(c))
    for (const w of warns) insertWarn.run({ ...w, kind: 'manual' })
    return numbers
  })

  function importDynoData(cases: NewModCase[], warns: ImportedWarn[]): number[] {
    return importDynoTxn(cases, warns)
  }

  const hasAuditEntryStmt = db.prepare(`
    SELECT 1 AS found FROM mod_cases WHERE guild_id = ? AND audit_entry_id = ? LIMIT 1
  `)

  function hasAuditEntry(guildId: string, entryId: string): boolean {
    return hasAuditEntryStmt.get(guildId, entryId) !== undefined
  }

  const caseFilter = `
    WHERE guild_id = @guild_id
      AND (@target_id IS NULL OR target_id = @target_id)
      AND (@action_type IS NULL OR action_type = @action_type)
  `

  const countCases = db.prepare(`SELECT COUNT(*) AS n FROM mod_cases ${caseFilter}`)

  const listCasesPage = db.prepare(`
    SELECT case_number, action_type, target_id, target_tag, moderator_id, moderator_tag, reason, created_at_ms
    FROM mod_cases ${caseFilter}
    ORDER BY case_number DESC
    LIMIT @limit OFFSET @offset
  `)

  const listCaseFingerprints = db.prepare(`
    SELECT target_id, action_type, audit_entry_id FROM mod_cases WHERE guild_id = ?
  `)

  /** Assigns the next case number for this guild and records the case. Returns the case number. */
  function createModCase(fields: NewModCase): number {
    return createModCaseTxn(fields)
  }

  const getCaseByNumber = db.prepare(`
    SELECT * FROM mod_cases WHERE guild_id = ? AND case_number = ?
  `)

  const listCasesForUser = db.prepare(`
    SELECT * FROM mod_cases WHERE guild_id = ? AND target_id = ? ORDER BY case_number DESC LIMIT ?
  `)

  const updateCaseReasonStmt = db.prepare(`
    UPDATE mod_cases SET reason = @reason, edited_by = @edited_by, edited_at_ms = @edited_at_ms
    WHERE guild_id = @guild_id AND case_number = @case_number
  `)

  /** Returns false if no case with that number exists in this guild. */
  function updateCaseReason(fields: {
    guild_id: string
    case_number: number
    reason: string
    edited_by: string
    edited_at_ms: number
  }): boolean {
    return updateCaseReasonStmt.run(fields).changes > 0
  }

  db.prepare(`UPDATE word_filters SET pattern = replace(pattern, ?, ?) WHERE instr(pattern, ?) > 0`).run(OLD_DIGIT_GUARD, DIGIT_GUARD, OLD_DIGIT_GUARD)

  const insertWordFilterStmt = db.prepare(`
    INSERT INTO word_filters (guild_id, pattern, flags, label, added_by, source, created_at_ms)
    VALUES (@guild_id, @pattern, @flags, @label, @added_by, @source, @created_at_ms)
  `)

  function insertWordFilter(fields: {
    guild_id: string
    pattern: string
    flags: string
    label: string
    added_by: string
    source?: string | null
    created_at_ms: number
  }): number {
    return insertWordFilterStmt.run({ ...fields, source: fields.source ?? null }).lastInsertRowid as number
  }

  const updateWordFilterPattern = db.prepare(`
    UPDATE word_filters SET pattern = @pattern, source = @source WHERE id = @id AND guild_id = @guild_id
  `)

  const listWordFiltersForGuild = db.prepare(`
    SELECT * FROM word_filters WHERE guild_id = ? ORDER BY id ASC
  `)

  const getWordFilterById = db.prepare(`
    SELECT * FROM word_filters WHERE id = ? AND guild_id = ?
  `)

  const deleteWordFilterByIdStmt = db.prepare(`
    DELETE FROM word_filters WHERE id = ? AND guild_id = ?
  `)

  function deleteWordFilterById(id: number, guildId: string): boolean {
    return deleteWordFilterByIdStmt.run(id, guildId).changes > 0
  }

  const insertScamDetection = db.prepare(`
    INSERT INTO scam_detections (
      guild_id, channel_id, message_id, user_id, attachment_url,
      dhash, ahash, phash, matched_hash_id, matched_algorithms, match_distances,
      ocr_excerpt, heuristic_score, heuristic_hits, action_taken, created_at_ms
    ) VALUES (
      @guild_id, @channel_id, @message_id, @user_id, @attachment_url,
      @dhash, @ahash, @phash, @matched_hash_id, @matched_algorithms, @match_distances,
      @ocr_excerpt, @heuristic_score, @heuristic_hits, @action_taken, @created_at_ms
    )
  `);

  const upsertCachedMessage = db.prepare(`
    INSERT INTO message_cache (
      message_id, guild_id, channel_id, author_id, author_tag, content, attachments_json, created_at_ms, edited_at_ms
    ) VALUES (
      @message_id, @guild_id, @channel_id, @author_id, @author_tag, @content, @attachments_json, @created_at_ms, NULL
    )
    ON CONFLICT(message_id) DO UPDATE SET
      content = excluded.content,
      attachments_json = excluded.attachments_json,
      edited_at_ms = @edited_at_ms
  `)

  const getCachedMessage = db.prepare(`SELECT * FROM message_cache WHERE message_id = ?`)

  const pruneCachedMessages = db.prepare(`DELETE FROM message_cache WHERE created_at_ms < ?`)

  const pruneAuditLogs = db.prepare(`DELETE FROM audit_logs WHERE event_at_ms < ?`)

  const pruneScamDetections = db.prepare(`DELETE FROM scam_detections WHERE created_at_ms < ?`)

  const pruneStaleAppealOffers = db.prepare(`DELETE FROM appeals WHERE status = 'offered' AND created_at_ms < ?`)

  const upsertReactionRole = db.prepare(`
    INSERT INTO reaction_roles (guild_id, channel_id, message_id, emoji_key, emoji_display, role_id, exclusive, created_by, created_at_ms)
    VALUES (@guild_id, @channel_id, @message_id, @emoji_key, @emoji_display, @role_id, @exclusive, @created_by, @created_at_ms)
    ON CONFLICT (message_id, emoji_key) DO UPDATE SET
      role_id = excluded.role_id,
      emoji_display = excluded.emoji_display,
      exclusive = excluded.exclusive
  `)

  const setReactionRoleExclusive = db.prepare(`UPDATE reaction_roles SET exclusive = ? WHERE message_id = ?`)

  const getReactionRole = db.prepare(`SELECT * FROM reaction_roles WHERE message_id = ? AND emoji_key = ?`)

  const listReactionRolesForMessage = db.prepare(`SELECT * FROM reaction_roles WHERE message_id = ? ORDER BY id`)

  const listReactionRolesForGuild = db.prepare(`
    SELECT * FROM reaction_roles WHERE guild_id = ? ORDER BY channel_id, message_id, id
  `)

  const countReactionRolesForGuild = db.prepare(`SELECT COUNT(*) AS n FROM reaction_roles WHERE guild_id = ?`)

  const deleteReactionRole = db.prepare(`DELETE FROM reaction_roles WHERE guild_id = ? AND message_id = ? AND emoji_key = ?`)

  const deleteReactionRolesForMessage = db.prepare(`DELETE FROM reaction_roles WHERE message_id = ?`)

  const deleteReactionRolesForRole = db.prepare(`DELETE FROM reaction_roles WHERE guild_id = ? AND role_id = ?`)

  const insertPurgeTranscript = db.prepare(`
    INSERT INTO purge_transcripts (guild_id, channel_id, message_count, parts_gz, created_at_ms)
    VALUES (@guild_id, @channel_id, @message_count, @parts_gz, @created_at_ms)
  `)

  const selectPurgeTranscript = db.prepare(`SELECT * FROM purge_transcripts WHERE id = ?`)

  const prunePurgeTranscripts = db.prepare(`DELETE FROM purge_transcripts WHERE created_at_ms < ?`)

  type PurgeTranscript = {
    guild_id: string
    channel_id: string
    message_count: number
    created_at_ms: number
    parts: string[]
  }

  function savePurgeTranscript({ parts, ...fields }: PurgeTranscript): number {
    return Number(insertPurgeTranscript.run({ ...fields, parts_gz: gzipSync(JSON.stringify(parts)) }).lastInsertRowid)
  }

  function getPurgeTranscript(id: number): PurgeTranscript | undefined {
    const row = selectPurgeTranscript.get(id) as (Omit<PurgeTranscript, 'parts'> & { parts_gz: Buffer }) | undefined
    if (!row) return undefined
    const { parts_gz, ...fields } = row
    return { ...fields, parts: JSON.parse(gunzipSync(parts_gz).toString('utf8')) }
  }

  // one snapshot per day, written to a temp name first so a crash never leaves a half-written file under the real name
  async function backupTo(dir: string, keep = 7): Promise<string> {
    fs.mkdirSync(dir, { recursive: true })
    const dest = path.join(dir, `data-${new Date().toISOString().slice(0, 10)}.sqlite`)
    if (!fs.existsSync(dest)) {
      const tmp = `${dest}.tmp`
      fs.rmSync(tmp, { force: true })
      await db.backup(tmp)
      fs.renameSync(tmp, dest)
    }
    const files = fs.readdirSync(dir).filter((f) => /^data-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort()
    for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(dir, f), { force: true })
    return dest
  }

  return {
    db,
    upsertVoteBallot,
    deleteVoteBallot,
    deleteVoteBallotsForMessage,
    listVoteBallots,
    claimVoteMute,
    getVoteMute,
    getVoteMuteForMessage,
    setVoteMuteStatus,
    setVoteMuteReviewMessage,
    resolveVoteMute,
    countRecentVoteMutes,
    hasRecentVoteMuteFor,
    pruneVoteBallots,
    pruneVoteMutes,
    insertAudit,
    listAuditForUser,
    countAuditForUser,
    insertWarn,
    listWarns,
    countWarns,
    countRecentWarnsByKind,
    getLogOverrides,
    setLogOverride,
    clearLogOverride,
    getAutomodExemptions,
    addAutomodExemption,
    removeAutomodExemption,
    insertAppeal,
    getAppeal,
    listOpenAppealsForUser,
    listAppealsForUser,
    setAppealCase,
    submitAppeal,
    setAppealReviewMessage,
    resolveAppeal,
    revertAppeal,
    setAppealInvite,
    deleteAppeal,
    clearWarns,
    getWarn,
    deleteWarn,
    upsertLockdownSnapshot,
    getLockdownSnapshot,
    deleteLockdownSnapshot,
    scheduleAction,
    cancelScheduledActions,
    listDueScheduled,
    completeScheduled,
    retryScheduledAt,
    failScheduled,
    hasPendingScheduled,
    listLockdownSnapshotsBySource,
    upsertSlowmodeSnapshot,
    listSlowmodeSnapshots,
    deleteSlowmodeSnapshot,
    addModNote,
    listModNotes,
    countModNotes,
    getModNote,
    deleteModNote,
    upsertLinkDomain,
    deleteLinkDomain,
    listLinkDomains,
    countLinkDomains,
    getLinkDomain,
    getGuildSettings,
    updateGuildSettings,
    insertScamHash,
    listScamHashesForGuild,
    getScamHash,
    deleteScamHashById,
    insertScamDetection,
    createModCase,
    createModCases,
    hasAuditEntry,
    listCaseFingerprints,
    countCases,
    listCasesPage,
    getCaseByNumber,
    listCasesForUser,
    updateCaseReason,
    insertWordFilter,
    updateWordFilterPattern,
    listWordFiltersForGuild,
    getWordFilterById,
    deleteWordFilterById,
    upsertCachedMessage,
    getCachedMessage,
    pruneCachedMessages,
    pruneAuditLogs,
    pruneScamDetections,
    pruneStaleAppealOffers,
    upsertReactionRole,
    setReactionRoleExclusive,
    getReactionRole,
    listReactionRolesForMessage,
    listReactionRolesForGuild,
    countReactionRolesForGuild,
    deleteReactionRole,
    deleteReactionRolesForMessage,
    deleteReactionRolesForRole,
    listDynoWarns,
    importDynoData,
    savePurgeTranscript,
    getPurgeTranscript,
    prunePurgeTranscripts,
    backupTo,
  }
}