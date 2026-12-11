export function ownerIds(): Set<string> {
  return new Set((process.env.OWNER_IDS ?? '').split(/[\s,]+/).filter((id) => /^\d{17,20}$/.test(id)))
}

export const isOwner = (userId: string) => ownerIds().has(userId)
