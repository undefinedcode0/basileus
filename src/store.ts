import 'dotenv/config'
import { initDb } from './db.js'

// one database handle for the whole bot, shared by index.ts and the modules split out of it
export const DB_PATH = process.env.DB_PATH ?? './data.sqlite'
export const store = initDb(DB_PATH)
