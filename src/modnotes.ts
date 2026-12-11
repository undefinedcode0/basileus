import { NOTE_MAX_LENGTH } from './commands.js'
import { clip } from './util.js'

export type ModNoteRow = { id: number; author_id: string; content: string; created_at_ms: number }

export function formatModNote(n: ModNoteRow, maxChars = NOTE_MAX_LENGTH): string {
  return `**#${n.id}** | <@${n.author_id}> | <t:${Math.floor(n.created_at_ms / 1000)}:f>\n${clip(n.content, maxChars)}`
}
