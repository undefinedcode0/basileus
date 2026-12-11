import { Colors, EmbedBuilder, type APIEmbed } from 'discord.js'

const MAX_EMBED_FIELDS = 25

const isStamp = (f: { name: string; value: string }) => f.name === '\u200b' && f.value.startsWith('-# <t:')

// every embed the bot sends ends with the same small-text time line. it is added when the embed is
// serialized, so it always lands after whatever fields the caller added, in whatever order they
// chained them. an embed that is already at discord's field limit goes out without it
export class StampedEmbed extends EmbedBuilder {
  private stampMs: number | null = null

  /** pins the time to something other than "when it was sent", like when an appeal was submitted */
  stampAt(ms: number): this {
    this.stampMs = ms
    return this
  }

  override toJSON(): APIEmbed {
    const data = super.toJSON()
    const fields = data.fields ?? []
    if (fields.length >= MAX_EMBED_FIELDS || (fields.length > 0 && isStamp(fields[fields.length - 1]!))) return data
    const at = Math.floor((this.stampMs ?? Date.now()) / 1000)
    return { ...data, fields: [...fields, { name: '\u200b', value: `-# <t:${at}:f>`, inline: false }] }
  }
}

/** Consistent embed factory. Pass a colour, title, and optional description. */
function makeEmbed(color: number, title: string, description?: string): StampedEmbed {
  const e = new StampedEmbed().setColor(color).setTitle(title)
  if (description) e.setDescription(description)
  return e
}

export const embed = {
  success: (title: string, description?: string) => makeEmbed(Colors.Green, title, description),
  error: (title: string, description?: string) => makeEmbed(Colors.Red, title, description),
  info: (title: string, description?: string) => makeEmbed(Colors.Blurple, title, description),
  warning: (title: string, description?: string) => makeEmbed(Colors.Yellow, title, description),
}
