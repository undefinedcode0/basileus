// a forwarded message has no text of its own, it sits in the snapshot
export function readable(msg: any): { content: string; forwarded: boolean } {
  const own: string = msg.content ?? ''
  if (own) return { content: own, forwarded: false }
  const text = [...(msg.messageSnapshots?.values() ?? [])]
    .map((s: any) => s.content ?? '')
    .join('\n')
    .trim()
  return { content: text, forwarded: text !== '' }
}
