import { Colors, EmbedBuilder, GuildMember, PermissionsBitField } from 'discord.js'
import { evaluateAttachment, type HeuristicResult, type KnownHash, scoreOcrText } from './antiscam.js'
import { appealFields, type AppealOffer, appealOfferText, createAppealOffer } from './appealoffer.js'
import { recordAutomodCase } from './automodcase.js'
import { MAX_DECODE_PIXELS } from './image-inspect.js'
import { client } from './client.js'
import { FETCH_TIMEOUT_MS } from './constants.js'
import { messageLogStamp } from './messagehelpers.js'
import { getLogChannel } from './modlog.js'
import { store } from './store.js'

const { deleteAppeal, getGuildSettings, listScamHashesForGuild, insertScamDetection, createModCase, setAppealCase } = store

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp)$/i
const MAX_SCAM_SCAN_BYTES = 8 * 1024 * 1024

// skip auto-action on admins / roles at or above the bot's own - falls back to alert_only instead
export function isSafeForAutoAction(member: GuildMember): boolean {
  if (member.permissions.has(PermissionsBitField.Flags.Administrator)) return false
  if (member.permissions.has(PermissionsBitField.Flags.ManageGuild)) return false
  const me = member.guild.members.me
  if (!me) return false
  if (member.roles.highest.position >= me.roles.highest.position) return false
  return true
}

function guildScamHashes(guildId: string): KnownHash[] {
  return (
    listScamHashesForGuild.all(guildId) as Array<{
      id: number
      dhash: string
      ahash: string | null
      phash: string | null
      label: string
    }>
  ).map((r) => ({ id: r.id, label: r.label, dhash: r.dhash, ahash: r.ahash, phash: r.phash }))
}

const COMPROMISED_ACCOUNT_DM = (guildName: string, source: 'image' | 'text') =>
  `hey, a message matching a known crypto-scam pattern (${source === 'image' ? 'an image' : 'text'}) was just posted ` +
  `from your account in **${guildName}**. this pattern (fake giveaway impersonating a public figure) almost always ` +
  `means the account has been compromised, not that you sent it on purpose. as a precaution the server has removed ` +
  `your access.\n\n` +
  `to recover from this:\n` +
  `1. change your Discord password immediately (and your email password if you reuse it).\n` +
  `2. enable two-factor authentication in User Settings > My Account.\n` +
  `3. go to User Settings > Authorized Apps and revoke anything you don't recognize.\n` +
  `4. check for and remove any suspicious tokens/webhooks if you use Discord developer tools.\n\n` +
  `once you've secured the account, reach out to the server's moderators to be brought back in.`

type ScamActionDetail = {
  source: 'image' | 'text'
  reason: string
  ocrExcerpt: string
  heuristic: HeuristicResult
  attachmentUrl: string | null
  hashes: { dhash: string; ahash: string; phash: string } | null
  bestMatch: { hash: KnownHash; perAlgo: { algo: string; distance: number }[]; agreeing: { algo: string; distance: number }[] } | null
  imageMatched: boolean
  // a forward may be someone reporting a scam, so only the message goes
  forwarded?: boolean
}

async function applyScamAction(msg: any, settings: ReturnType<typeof getGuildSettings>, detail: ScamActionDetail) {
  const member = await msg.guild.members.fetch(msg.author.id).catch(() => null)
  const canAutoAction = member ? isSafeForAutoAction(member) : false
  // alert_only touches nothing, a forward loses the message but its sender is never punished
  const logOnly = settings.antiscam_action === 'alert_only'
  const actionTaken =
    logOnly || detail.forwarded ? 'alert_only' : !canAutoAction ? 'skipped_hierarchy' : (settings.antiscam_action as 'ban' | 'kick')

  if (!logOnly) await msg.delete().catch(() => {})

  const banKickReason = `Automated: known scam ${detail.source} detected (${detail.reason}) - likely compromised account`
  let offer: AppealOffer = { state: 'off' }
  let dmSent = false
  if (actionTaken !== 'alert_only' && actionTaken !== 'skipped_hierarchy' && settings.antiscam_dm_before_action) {
    offer = await createAppealOffer(
      { guildId: msg.guild.id, userId: msg.author.id, action: actionTaken, reason: banKickReason, moderatorId: client.user?.id ?? 'automod' },
      true,
    )
    dmSent = await msg.author
      .send(COMPROMISED_ACCOUNT_DM(msg.guild.name, detail.source) + appealOfferText(offer))
      .then(() => true)
      .catch(() => false)
  }

  let removed = false
  if (member && actionTaken === 'ban') {
    removed = await member
      .ban({ reason: banKickReason, deleteMessageSeconds: 3600 })
      .then(() => true)
      .catch((err: unknown) => {
        console.error('[antiscam] ban failed:', err)
        return false
      })
  } else if (member && actionTaken === 'kick') {
    removed = await member
      .kick(banKickReason)
      .then(() => true)
      .catch((err: unknown) => {
        console.error('[antiscam] kick failed:', err)
        return false
      })
  }
  if (offer.state === 'offered' && !removed) deleteAppeal.run(offer.id)

  const caseNumber =
    removed && (actionTaken === 'ban' || actionTaken === 'kick')
      ? recordAutomodCase(
          { createModCase, setAppealCase },
          {
            guildId: msg.guild.id,
            action: actionTaken,
            target: { id: msg.author.id, username: msg.author.username },
            reason: banKickReason,
            bot: { id: client.user?.id ?? 'automod', username: client.user?.username ?? 'Basileus' },
            appealId: offer.state === 'offered' ? offer.id : null,
          },
        )
      : null

  const matchDistances = detail.bestMatch
    ? Object.fromEntries(detail.bestMatch.perAlgo.map((a) => [a.algo, a.distance]))
    : null
  const matchedAlgorithms = detail.bestMatch ? detail.bestMatch.agreeing.map((a) => a.algo) : []

  insertScamDetection.run({
    guild_id: msg.guild.id,
    channel_id: msg.channel.id,
    message_id: msg.id,
    user_id: msg.author.id,
    attachment_url: detail.attachmentUrl,
    dhash: detail.hashes?.dhash ?? null,
    ahash: detail.hashes?.ahash ?? null,
    phash: detail.hashes?.phash ?? null,
    matched_hash_id: detail.bestMatch?.hash.id ?? null,
    matched_algorithms: JSON.stringify(matchedAlgorithms),
    match_distances: matchDistances ? JSON.stringify(matchDistances) : null,
    ocr_excerpt: detail.ocrExcerpt.slice(0, 500),
    heuristic_score: detail.heuristic.score,
    heuristic_hits: JSON.stringify(detail.heuristic.hits),
    action_taken: actionTaken,
    created_at_ms: Date.now(),
  })

  const logChannel = await getLogChannel(msg.guild.id, 'automod')
  if (logChannel) {
    const actionLabel =
      logOnly
        ? 'Logged only (alert_only mode). The message is still up and needs review'
        : detail.forwarded
        ? 'Forwarded message removed, no action against the user'
        : actionTaken === 'skipped_hierarchy'
        ? 'Flagged but NOT auto-actioned (user has elevated permissions or role at/above the bot - needs manual review)'
        : actionTaken === 'ban'
        ? 'Banned'
        : actionTaken === 'kick'
        ? 'Kicked'
        : 'Logged only'

    const e = new EmbedBuilder()
      .setTitle(detail.source === 'image' ? 'Scam Image Detected' : 'Scam Message Detected')
      .setColor(actionTaken === 'skipped_hierarchy' ? Colors.Yellow : Colors.Red)
      .addFields(
        { name: 'User', value: `${msg.author.username} (${msg.author.id})`, inline: false },
        { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
        { name: 'Action', value: actionLabel, inline: false },
        ...(logOnly
          ? [{ name: 'Message link', value: `https://discord.com/channels/${msg.guild.id}/${msg.channel.id}/${msg.id}` }]
          : []),
        ...(caseNumber !== null ? [{ name: 'Case', value: `#${caseNumber}`, inline: true }] : []),
        ...(offer.state === 'offered' ? appealFields(offer, dmSent) : []),
        { name: 'Detection reason', value: detail.reason, inline: false },
        ...(detail.hashes
          ? [
              {
                name: 'Perceptual hashes',
                value:
                  `dHash \`${detail.hashes.dhash}\` | aHash \`${detail.hashes.ahash}\` | pHash \`${detail.hashes.phash}\`\n` +
                  (detail.bestMatch
                    ? `closest known: "${detail.bestMatch.hash.label}" - ${detail.bestMatch.perAlgo
                        .map((a) => `${a.algo}=${a.distance}`)
                        .join(', ')}${detail.imageMatched ? ' (agreed)' : ''}`
                    : 'no known hash on file to compare against'),
                inline: false,
              },
            ]
          : []),
        {
          name: 'Heuristic score',
          value: `${detail.heuristic.score}/100 - categories: ${detail.heuristic.hits.join(', ') || 'none'}`,
          inline: false,
        },
        {
          name: detail.source === 'image' ? 'OCR excerpt' : 'Message excerpt',
          value: detail.ocrExcerpt.trim().slice(0, 500) || '(no text)',
          inline: false,
        },
        messageLogStamp(msg.author.id, msg.id),
      )

    if (detail.attachmentUrl) e.setImage(detail.attachmentUrl)
    await logChannel.send({ embeds: [e] }).catch(() => {})
  }
}

const throttledLogAt = new Map<string, number>()
export function logThrottled(key: string, message: string, intervalMs = 60_000) {
  const now = Date.now()
  if ((throttledLogAt.get(key) ?? 0) + intervalMs > now) return
  throttledLogAt.set(key, now)
  console.warn(message)
}

function debugLog(msg: any, source: 'image' | 'text', result: { flagged: boolean; heuristic: HeuristicResult }) {
  if (!process.env.DEBUG_ANTISCAM) return
  console.log(
    `[antiscam debug] ${source} from ${msg.author.tag} in #${msg.channel.name ?? msg.channel.id}: ` +
      `flagged=${result.flagged} ocrScore=${result.heuristic.score} hits=[${result.heuristic.hits.join(',')}]`,
  )
}

async function checkImageAttachments(
  msg: any,
  settings: ReturnType<typeof getGuildSettings>,
  source: any = msg,
): Promise<boolean> {
  const imageAttachments = [...(source.attachments?.values() ?? [])].filter((a: any) => {
    if (!(a.contentType?.startsWith('image/') || IMAGE_EXT_RE.test(a.name ?? ''))) return false
    if (a.size > MAX_SCAM_SCAN_BYTES) return false
    // the header check would catch this too, but there is no need to download it
    if (a.width && a.height && a.width * a.height > MAX_DECODE_PIXELS) {
      logThrottled('oversize', `[antiscam] skipped an image over ${MAX_DECODE_PIXELS} pixels; not scanned`)
      return false
    }
    return true
  })
  if (imageAttachments.length === 0) return false

  const knownHashes = guildScamHashes(msg.guild.id)

  for (const att of imageAttachments as any[]) {
    let buffer: Buffer
    try {
      const res = await fetch(att.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (!res.ok) continue
      buffer = Buffer.from(await res.arrayBuffer())
    } catch {
      continue
    }

    let result
    try {
      result = await evaluateAttachment(buffer, knownHashes, {
        phashDistanceMax: settings.antiscam_phash_distance_max,
        ocrScoreMin: settings.antiscam_ocr_score_min,
      })
    } catch (err) {
      console.error('[antiscam] evaluation failed:', err)
      continue
    }

    if (result.decodeError) {
      const skipped = /^(animated|unsupported|image has)/.test(result.decodeError)
      const fallback = skipped ? 'not scanned' : 'scanned by OCR only'
      logThrottled(`decode:${att.contentType ?? 'unknown'}:${result.decodeError}`, `[antiscam] could not decode ${att.contentType ?? 'image'} (${result.decodeError}); ${fallback}`)
    }
    debugLog(msg, 'image', result)
    if (!result.flagged) continue

    await applyScamAction(msg, settings, {
      source: 'image',
      reason: result.reason,
      ocrExcerpt: result.ocrSkipped ? '(OCR skipped - image already matched by hash)' : result.ocrText,
      heuristic: result.heuristic,
      attachmentUrl: att.url,
      hashes: result.hashes,
      bestMatch: result.bestMatch,
      imageMatched: result.imageMatched,
      forwarded: source !== msg,
    })
    return true // one flagged image is enough; stop scanning
  }
  return false
}

async function checkTextContent(
  msg: any,
  settings: ReturnType<typeof getGuildSettings>,
  source: any = msg,
): Promise<boolean> {
  const content: string = source.content ?? ''
  if (!content.trim()) return false

  const heuristic = scoreOcrText(content, { aggressive: true })
  debugLog(msg, 'text', { flagged: heuristic.score >= settings.antiscam_ocr_score_min, heuristic })
  if (heuristic.score < settings.antiscam_ocr_score_min) return false

  await applyScamAction(msg, settings, {
    source: 'text',
    reason: `text heuristic scored ${heuristic.score} on [${heuristic.hits.join(', ')}]`,
    ocrExcerpt: content,
    heuristic,
    attachmentUrl: null,
    hashes: null,
    bestMatch: null,
    imageMatched: false,
    forwarded: source !== msg,
  })
  return true
}

async function findScam(msg: any, settings: ReturnType<typeof getGuildSettings>): Promise<boolean> {
  if (await checkImageAttachments(msg, settings)) return true
  if (await checkTextContent(msg, settings)) return true
  for (const forwarded of msg.messageSnapshots?.values() ?? []) {
    if (await checkImageAttachments(msg, settings, forwarded)) return true
    if (await checkTextContent(msg, settings, forwarded)) return true
  }
  return false
}

export async function handlePotentialScam(msg: any, settings: ReturnType<typeof getGuildSettings>): Promise<boolean> {
  if (!settings.antiscam_enabled) return false
  const found = await findScam(msg, settings)
  // a message that was left up still has to go through the other filters
  return found && settings.antiscam_action !== 'alert_only'
}
