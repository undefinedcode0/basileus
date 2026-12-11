// usage: npm run site:commands [-- <site-dir>]
// writes <site-dir>/src/pages/commands.html from the bot's command definitions, site-dir defaults to ./site
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderCommandsPage } from './commandspage.js'

const siteDir = process.argv[2] ? path.resolve(process.argv[2]) : fileURLToPath(new URL('../site', import.meta.url))
const out = path.join(siteDir, 'src/pages/commands.html')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, renderCommandsPage())
console.log(`wrote ${out}`)
