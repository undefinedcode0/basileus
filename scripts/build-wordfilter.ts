// usage:
//   npx tsx scripts/build-wordfilter.ts list.txt [--leet] [--gap] [--repeat 3] [--no-boundaries]
//   npx tsx scripts/build-wordfilter.ts list.txt --insert <guildId> [--label slurs]
//
// list.txt: one term per line or comma separated, # for comments, discord
// style *wildcards* at either end turn off the word boundary on that side.
// without --insert the patterns are only printed. the running bot caches
// compiled filters, so restart it after inserting.
import 'dotenv/config'
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { planWordAdd } from '../src/wordfilter.js'
import { validateRegexSafety } from '../src/regex-safety.js'
import { initDb } from '../src/db.js'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    leet: { type: 'boolean' },
    gap: { type: 'boolean' },
    'no-boundaries': { type: 'boolean' },
    repeat: { type: 'string' },
    max: { type: 'string' },
    insert: { type: 'string' },
    label: { type: 'string', default: 'slurs' },
  },
})

const file = positionals[0]
if (!file) {
  console.error('missing list file')
  process.exit(1)
}

const { patterns, entries, skipped, unsafe } = planWordAdd(fs.readFileSync(file, 'utf8'), {
  leet: values.leet,
  gap: values.gap,
  repeat: values.repeat ? Number(values.repeat) : undefined,
  boundaries: !values['no-boundaries'],
  maxLength: values.max ? Number(values.max) : undefined,
})

async function main() {
  for (const p of patterns) {
    const r = await validateRegexSafety(p, 'i')
    if (!r.safe) {
      console.error(`rejected: ${r.reason}\n${p}`)
      process.exit(1)
    }
  }

  if (skipped.length) console.error(`skipped (too long for one pattern): ${skipped.join(', ')}`)
  if (unsafe.length) console.error(`skipped (unsafe or empty): ${unsafe.join(', ')}`)

  if (!values.insert) {
    for (const p of patterns) console.log(p)
    console.error(`${patterns.length} pattern(s)`)
    return
  }

  const { insertWordFilter } = initDb(process.env.DB_PATH ?? './data.sqlite')
  entries.forEach((entry, i) => {
    insertWordFilter({
      guild_id: values.insert!,
      pattern: entry.pattern,
      flags: 'i',
      label: `${values.label} ${i + 1}`,
      added_by: 'build-wordfilter',
      source: JSON.stringify(entry.source),
      created_at_ms: Date.now(),
    })
  })
  console.error(`inserted ${patterns.length} pattern(s) for guild ${values.insert}`)
}

main()