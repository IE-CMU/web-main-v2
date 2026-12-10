import { getRelativeLocaleUrlList } from 'astro:i18n'

// Make sure that this order is the same as the order of locales in astro.config.mjs
export const localeList = ['th', 'en'] as const

// Make sure that this default locale is the same as the defaultLocale in astro.config.mjs
export const defaultLocale = 'th' as const

export type Locale = (typeof localeList)[number]

/**
 * A value in both languages. Both keys are required, so forgetting a
 * translation in a literal is a type error:
 *   t({ th: 'หน้าแรก', en: 'Home' })
 * Values may be null/empty (e.g. DB columns); `pick` then falls back to Thai.
 */
export type Bilingual<T = string> = Record<Locale, T>

// Only the part of the Astro global we need; works in pages and components.
type HasCurrentLocale = { currentLocale?: string | undefined }

export function isLocale(value: unknown): value is Locale {
  return (localeList as readonly unknown[]).includes(value)
}

export function getLocale(Astro: HasCurrentLocale): Locale {
  const locale = Astro?.currentLocale ?? defaultLocale
  if (!isLocale(locale)) {
    throw new Error(`Unsupported locale: ${locale}`)
  }
  return locale
}

function isEmpty(value: unknown) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '')
  )
}

/**
 * Pick the value for `locale`, falling back to the default locale (Thai) and
 * then to any other non-empty value.
 */
export function pick<T>(
  locale: Locale,
  value: Bilingual<T | null | undefined>
): T | undefined {
  const order = [
    locale,
    defaultLocale,
    ...localeList.filter((l) => l !== locale && l !== defaultLocale),
  ]
  for (const l of order) {
    const v = value[l]
    if (!isEmpty(v)) return v as T
  }
  return undefined
}

/**
 * Returns a `t()` bound to the current request's locale.
 *
 *   const t = useT(Astro)
 *   <h1>{t({ th: 'ยินดีต้อนรับ', en: 'Welcome' })}</h1>
 *   <p>{t({ th: person.nameTh, en: person.nameEn })}</p>   // falls back to th
 */
export function useT(Astro: HasCurrentLocale) {
  const locale = getLocale(Astro)
  function t<T = string>(value: Bilingual<T | null | undefined>): T {
    return (pick(locale, value) ?? '') as T
  }
  t.locale = locale
  return t
}

export function getUrlListCustom(pathname: string) {
  // Remove the locale prefix from the pathname to get the relative path.
  const normalizedPathname =
    pathname.replace(new RegExp(`^/(${localeList.join('|')})(?=/|$)`), '') ||
    '/'
  // Get the list of URLs for each locale based on the relative path.
  const urlList = getRelativeLocaleUrlList(normalizedPathname)
  // Create an object that maps each locale to its corresponding URL.
  const urlObj = {} as Record<Locale, string>
  urlList.forEach((item, idx) => {
    urlObj[localeList[idx]] = item
  })
  return urlObj
}
