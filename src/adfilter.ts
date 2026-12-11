import { normalizeForMatching } from './antiscam.js'

export const AD_SCORE_MIN = 60

type AdCategory = { name: string; weight: number; on: 'folded' | 'plain'; patterns: RegExp[] }

const GOODS =
  'followers?|likes|views|subs(?:cribers?)?|members?|accounts?|nitro|robux|v-?bucks|boosts?|boosting|services?|coins?|cheats?|hacks?|proxies|vpn|bots?|leads?|courses?|mentoring|signals?|logs|cvv|fullz|keys?|configs?|scripts?'

// each signal alone stays under AD_SCORE_MIN; only combinations flag a message, so
// "anyone selling nitro?" or "commissions open, dm me" are left alone
const CATEGORIES: AdCategory[] = [
  {
    name: 'selling',
    weight: 40,
    on: 'folded',
    patterns: [
      new RegExp(`\\b(?:selling|sell|buy|buying|cheap|cheapest|discount(?:ed)?|promo|bulk|wholesale)\\b.{0,40}\\b(?:${GOODS})\\b`),
      new RegExp(`\\b(?:${GOODS})\\b.{0,25}\\b(?:for sale|on sale|cheap|cheapest|discount(?:ed)?)\\b`),
    ],
  },
  {
    name: 'contact_cta',
    weight: 30,
    on: 'folded',
    patterns: [
      /\b(?:dm|pm)\s+(?:me|us|for|to)\b/,
      /\b(?:hmu|inbox me|message me|contact me|add me)\b/,
      /\b(?:telegram|whatsapp)\b/,
      /\b(?:t\.me|wa\.me)\//,
      /\b(?:cash\s?app|paypal|venmo|zelle)\b/,
    ],
  },
  {
    name: 'price',
    weight: 20,
    on: 'plain',
    patterns: [/\$\s?\d/, /\b\d{1,5}\s?(?:usd|eur|gbp|dollars?|bucks)\b/, /\bprices?\b/, /\b\d{1,3}\s?%\s?off\b/],
  },
]

export type AdResult = { score: number; hits: string[] }

export function scoreAdText(rawText: string): AdResult {
  const plain = normalizeForMatching(rawText, false)
  const folded = normalizeForMatching(rawText, true)
  const hits: string[] = []
  let score = 0
  for (const category of CATEGORIES) {
    const text = category.on === 'plain' ? plain : folded
    if (category.patterns.some((p) => p.test(text))) {
      hits.push(category.name)
      score += category.weight
    }
  }
  return { score: Math.min(score, 100), hits }
}