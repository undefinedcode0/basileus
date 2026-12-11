// standalone test harness for the antiscam pipeline - no Discord, no bot process needed
//
//   npx tsx scripts/debug-antiscam.ts <image-path> [--against <other-image-path>]
//   npx tsx scripts/debug-antiscam.ts <image-path> --db ./data.sqlite --guild <guild-id>
//
// with --db/--guild, matches against that guild's real scam_hashes rows.
// with --against, computes both images' hashes and prints the distance between them directly.
// with neither, just prints the hashes/OCR/heuristic score for the one image, no matching.

import fs from 'fs'
import path from 'path'
import Database from 'better-sqlite3'
import { computeAllHashes, evaluateImage, hammingDistance, type KnownHash } from '../src/antiscam.js'

function parseArgs(argv: string[]) {
  const imagePath = argv[2]
  const opts: { against?: string; db?: string; guild?: string; phashMax: number; ocrMin: number } = {
    phashMax: 10,
    ocrMin: 60,
  }
  for (let i = 3; i < argv.length; i++) {
    if (argv[i] === '--against') opts.against = argv[++i]
    else if (argv[i] === '--db') opts.db = argv[++i]
    else if (argv[i] === '--guild') opts.guild = argv[++i]
    else if (argv[i] === '--phash-max') opts.phashMax = Number(argv[++i])
    else if (argv[i] === '--ocr-min') opts.ocrMin = Number(argv[++i])
  }
  return { imagePath, opts }
}

async function main() {
  const { imagePath, opts } = parseArgs(process.argv)
  if (!imagePath) {
    console.error('usage: npx tsx scripts/debug-antiscam.ts <image-path> [--against <path> | --db <path> --guild <id>] [--phash-max N] [--ocr-min N]')
    process.exit(1)
  }

  const buffer = fs.readFileSync(path.resolve(imagePath))

  if (opts.against) {
    const otherBuffer = fs.readFileSync(path.resolve(opts.against))
    const [a, b] = await Promise.all([computeAllHashes(buffer), computeAllHashes(otherBuffer)])
    console.log('image A:', a)
    console.log('image B:', b)
    console.log('distance:', {
      dhash: hammingDistance(a.dhash, b.dhash),
      ahash: hammingDistance(a.ahash, b.ahash),
      phash: hammingDistance(a.phash, b.phash),
    })
    process.exit(0)
  }

  let knownHashes: KnownHash[] = []
  if (opts.db && opts.guild) {
    const db = new Database(opts.db, { readonly: true })
    knownHashes = db
      .prepare(`SELECT id, label, dhash, ahash, phash FROM scam_hashes WHERE guild_id IS NULL OR guild_id = ?`)
      .all(opts.guild) as KnownHash[]
    db.close()
    console.log(`loaded ${knownHashes.length} known hash(es) from ${opts.db} for guild ${opts.guild}`)
  }

  const result = await evaluateImage(buffer, knownHashes, { phashDistanceMax: opts.phashMax, ocrScoreMin: opts.ocrMin })

  console.log('hashes:', result.hashes ?? `(unavailable: ${result.decodeError})`)
  console.log('ocr passes:', result.ocrSkipped ? 0 : result.ocrText.split('\n|\n').length)
  console.log('ocr text:', JSON.stringify(result.ocrText))
  console.log('heuristic:', result.heuristic)
  console.log(
    'best match:',
    result.bestMatch
      ? { label: result.bestMatch.hash.label, perAlgo: result.bestMatch.perAlgo, agreeing: result.bestMatch.agreeing }
      : null,
  )
  console.log('imageMatched:', result.imageMatched)
  console.log('flagged:', result.flagged)
  console.log('reason:', result.reason)

  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})