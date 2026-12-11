// Building blocks shared by the upstream contracts.
// Conventions are described in _note/erpnext_api.md §1.4.

import { z } from 'zod'

/** Non-empty text. Surrounding whitespace is trimmed; whitespace-only is rejected. */
export const text = z.string().trim().min(1)

/** Text that may be missing (null). Whitespace-only strings are treated as missing. */
export const optionalText = z
  .string()
  .nullable()
  .transform((s) => (s == null || s.trim() === '' ? null : s.trim()))

/** `{ th, en | null }`: Thai is required, English may be missing. */
export const bilingual = z.object({ th: text, en: optionalText })
export type Bilingual = z.infer<typeof bilingual>

/** Same shape, holding HTML. The worker sanitises it before storing. */
export const bilingualHtml = bilingual

/** ISO 8601 with an offset, e.g. 2026-12-01T10:00:00+07:00. */
export const datetime = z.iso.datetime({ offset: true })

/** YYYY-MM-DD */
export const date = z.iso.date()

/** Stable lower-case key: a-z, 0-9 and dashes. */
export const key = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'expected a lower-case key like "dept-head"')

export const fileRef = z.object({
  url: z.url(),
  hash: text,
  size: z.number().int().nonnegative(),
  mime: text,
})
export type FileRef = z.infer<typeof fileRef>

/** `{ version, generated_at, data }`, version 1. */
export const envelope = <T extends z.ZodType>(data: T) =>
  z.object({
    version: z.literal(1),
    generated_at: datetime,
    data,
  })

/** Frappe wraps a whitelisted method's return value in `{ "message": ... }`. */
export const frappe = <T extends z.ZodType>(inner: T) => z.object({ message: inner })
