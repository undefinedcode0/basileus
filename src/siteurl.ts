export function siteUrl(): string | null {
  const raw = (process.env.SITE_URL ?? '').trim().replace(/\/+$/, '')
  return /^https:\/\/[^\s/]+(\/\S*)?$/.test(raw) ? raw : null
}
