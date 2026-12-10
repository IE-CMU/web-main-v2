# IE Website v2: Migration Plan

Status: draft for discussion. Last updated 2026-12-11.

Move from the Next.js site in `_previous/` to Astro. Dynamic content, including downloaded images and CVs, is read from a local SQLite database that a background worker keeps up to date, so content changes never need a rebuild.

## Decision log

| Date | Decision |
| --- | --- |
| 2026-12-10 | CMS moves from WordPress to **ERPNext**. ERPNext exposes a **custom API endpoint that mimics the old site's data shapes** (still subject to change). |
| 2026-12-10 | The **person code** (NR, AC, SR, ...) is the URL slug. It is unique across faculty and staff. |
| 2026-12-10 | Announcements use `/announcements/[id]` (ERPNext id). |
| 2026-12-10 | The worker downloads **images and CVs (PDF)** from ERPNext. |
| 2026-12-10 | Downloaded media is served by an **Astro route**, not from `public/` and not by nginx. |
| 2026-12-10 | **Self-contained docker compose**: only the `web` container exposes a port. The VM nginx keeps its single `proxy_pass` and needs no changes. |
| 2026-12-10 | Job framework: thin in-house registry on `croner`. Not Sidequest (its SQLite backend is not meant for production) and not BullMQ (Redis isn't worth it for about 10 cron jobs). It can be swapped later. |
| 2026-12-10 | Static pages are **plain `.astro` files** (daisyUI usable). **Thai and English live in the same file** (`t()`, `<Bi>`, data objects; see §9). |
| 2026-12-10 | Modern redesign. The **curriculum pages get a visual revamp**; their content format is still open. |
| 2026-12-11 | **Stay on SQLite.** PostgreSQL was considered (to store files in the DB and to use BullMQ) and rejected: the site accepts no user input, BullMQ is not needed (and would need Redis, not PostgreSQL), and SQLite can store files too. Revisit only if the site ever has to run on more than one machine. |
| 2026-12-11 | **Files (images, CVs, FB pictures) are stored as BLOBs in SQLite**, in a content-addressed `file` table, not on the filesystem. One transaction updates rows and files together, there are no paths to traverse, GC is a SQL `DELETE`, and one backup covers everything. |

---

## 1. Goals and non-goals

**Goals**

- Content changes show up without a rebuild or redeploy.
- The site keeps serving the last good data when an upstream (ERPNext, Facebook) is down.
- Adding a new data source means adding one module, with no infrastructure changes.
- A modern redesign, bilingual (Thai by default, English under `/en`), with readable slugs.
- One self-contained docker compose project on the shared university VM.

**Non-goals for v1**

- Editing content in the website. ERPNext is the CMS.
- User login on the public site.
- Fetching from Scopus directly. ERPNext will own that.

---

## 2. What changes from the old site

| Area | Old (`_previous`) | New |
| --- | --- | --- |
| Framework | Next.js 15 pages router, React, Mantine | Astro 7 SSR (`@astrojs/node` standalone), Vue islands only where needed |
| Styling | Tailwind 3 and Mantine | Tailwind 4 and daisyUI 5 |
| CMS | Headless WordPress (WPGraphQL) | **ERPNext** custom endpoint (JSON, shaped like the old types) |
| Data flow | ISR calls WordPress/Facebook on each revalidate | Worker syncs into SQLite and pages read SQLite |
| Scopus | Local script writes JSON into the repo and needs a rebuild | ERPNext stores it and the worker syncs it |
| CVs | Linked to WordPress media URL | Worker stores the PDF in the DB and the site serves it |
| Facebook | Called at ISR time; images use expiring FB CDN URLs plus an image proxy | Worker syncs posts and **stores the images in the DB** |
| Static text (about, curriculum, service) | Markdown in `_contents/` | Plain `.astro` pages with both languages in one file |
| Hardcoded data (former faculty, executives, contact) | Inside `.tsx` files | `.ts` data files that pages loop over |
| URLs | `/people/faculty/[wpDatabaseId]` | `/people/[code]` (e.g. `/people/nr`) plus 301s from old ids |

---

## 3. Architecture

```
 ┌──────────── docker compose project "ieweb" (on the shared VM) ─────────────┐
 │                                                                              │
 │   worker (no published port)            volume ./data                        │
 │   ┌───────────────────────┐            ┌────────────────────────┐            │
 │   │ scheduler (croner)    │──writes───►│ site.sqlite (WAL)      │            │
 │   │ job registry, jobs/*  │            │ content tables and     │            │
 │   │ internal HTTP :4400   │            │ `file` BLOBs           │            │
 │   └──────────▲────────────┘            └──────────┬─────────────┘            │
 │              │ http://worker:4400/run/<job>       │ reads                    │
 │              │ (compose network only)             ▼                          │
 │              │                       ┌───────────────────────────┐          │
 │              └───────────────────────│ web (Astro SSR) :4321      │◄─────────┼── VM nginx (unchanged:
 │                                      │  pages, /media/*, /api/*   │          │     proxy_pass → host port)
 │                                      └───────────────────────────┘          │
 └──────────────────────────────────────────────────────────────────────────────┘
        ▲                         ▲
   ERPNext API, Facebook API      ERPNext webhook → https://<site>/api/hooks/erpnext
   (fetched by worker)
```

- **web**: Astro SSR with read-only SQLite access. It never calls external APIs during a page request. It serves:
  - pages
  - `/media/*` and `/people/[code]/cv.pdf` (images and CVs, read from the `file` table)
  - `/api/hooks/erpnext` (checks the webhook secret, then forwards to the worker)
  - `/admin/*` (sync status, "run now")
- **worker**: a separate Node process from the same image and codebase, and the only writer to SQLite. Its HTTP port (`/run/:job`, `/health`) is reachable only on the compose network.
- **SQLite in WAL mode**: one writer and many readers at the same time. Reads take well under a millisecond, so SSR is cheap and no cache layer is needed for this traffic.
- **Both containers run on the same Linux host** with `./data` on local disk. SQLite locking is not safe on network filesystems (NFS/SMB) or across machines.

---

## 4. Technology stack

| Concern | Choice | Notes |
| --- | --- | --- |
| Framework | Astro 7, `@astrojs/node` standalone | Already set up |
| UI islands | Vue 3 | Only for the carousel, tabs, filters, and the mobile menu if needed |
| Styling | Tailwind 4 and daisyUI 5 | Custom daisyUI theme for the redesign |
| DB | SQLite with Drizzle ORM and `@libsql/client` | Already set up. Set `PRAGMA journal_mode=WAL`, `busy_timeout=5000`, and `auto_vacuum=INCREMENTAL` (must be set before the first table is created) so space from deleted files can be reclaimed. Files are stored as BLOBs (§7). |
| Validation | `zod` | Every external payload is validated before it is written. The schemas are the **contract with ERPNext**. |
| Scheduling | `croner` behind our own `scheduler.ts` | See §6 |
| HTTP | Native `fetch` with a small retry/timeout helper | Drops `axios` |
| Images | `sharp` | Resize and convert to WebP on download |
| HTML sanitising | `sanitize-html` | Rich-text fields from ERPNext (announcement bodies, research center descriptions) |
| i18n | Astro i18n routing plus our own `t()` / `<Bi>` helpers in `src/lib/locale` | See §9 |
| Sitemap | Custom `/sitemap.xml` endpoint built from the DB plus static routes | `@astrojs/sitemap` does not see SSR routes |
| Logging | `pino` | JSON logs, so `docker logs` stays readable |
| Package manager | pnpm | Already in use |
| Runtime | Node ≥ 22 | |

---

## 5. Data sources

### 5.1 ERPNext custom endpoint (main source)

ERPNext will expose a custom whitelisted API (`/api/method/<app>.website_api.<resource>`) that returns JSON shaped like the old site's data. The old types in `_previous/src/api/types/manual.ts` (`FacultyType`, `StaffType`, `AnnouncementDataType`, `ResearchCenterType`, `ResearchAreaType`) and the Scopus files in `_previous/src/scopus/output/*.json` are the **starting point for the contract**. The zod schemas in `src/worker/contracts/` turn that contract into code.

**Requests to the ERPNext endpoint (fix the WordPress workarounds while it's being written):**

1. **Real arrays and objects, not JSON in strings.** The old `emailJson` / `phoneThJson` / `educationJson` / `adminPositionThJson` were strings, and `emailJson` even needed single quotes replaced with double quotes.
2. Every record has a stable `id`, the person `code` where relevant, and `modified` (ISO timestamp).
3. Files are returned as `{ url, hash | modified, size, mime }`, so the worker re-downloads only what changed.
4. CVs: include `cv` **only when the person has marked it public**. The worker never decides what is public.
5. Include `show_on_website` / `display_order`, or filter server-side. Pick one and document it.
6. Include a top-level `{ "version": 1, "generated_at": ..., "data": [...] }`. The worker refuses versions it doesn't know.
7. Auth: `Authorization: token <api_key>:<api_secret>` for a dedicated read-only API user.

**Expected resources (tentative):**

| Resource | Contents |
| --- | --- |
| `people` (or `faculty` + `staff`) | code, type (faculty/staff), names th/en, rank, is_phd, name suffix, title th/en, positions/admin positions th/en, emails, phones th/en, education[], links (Scholar, ResearchGate, LinkedIn, homepage), photo file, CV file, display_order, research_area ids, research_center ids |
| `announcements` | id, title th/en, body th/en (HTML), cover file, types[], published_at, expires_at?, attachments[]? |
| `research-centers` | id, slug/abbreviation, name th/en, description th/en, logo, cover, member codes |
| `research-areas` | id, slug, name th/en |
| `scopus` | per person code: author (scopus id, orcid), metrics (period, scholarly output, citations, h-index, FWCI, citations/pub), publications[] (eid, title, venue, cover_date, cited_by, link) |

**Incremental vs full:** with about 100 people and a few hundred announcements, **always fetch everything** (one request per resource) and diff locally. That is simpler, and deletions are handled for free. Revisit only if payloads grow large.

**Webhooks:** ERPNext's *Webhook* DocType posts to `https://<site>/api/hooks/erpnext` on insert, update or trash of the relevant DocTypes. Web checks the HMAC secret and forwards to the worker, which runs the matching job (debounced). The scheduled sync stays as a safety net.

**Until ERPNext is ready:** the ERPNext jobs read **fixture JSON** in the agreed shape (`src/worker/fixtures/`), generated once from the old WordPress data and `_previous/src/scopus/output/*.json` by `scripts/import-legacy.ts`. Switching to the live endpoint only means changing `ERP_URL`.

### 5.2 Facebook pages

- Five pages (UG TH, Master IM, Grad, IE, Logist), with page tokens stored in env.
- Upgrade from Graph API v19 to the current version.
- Store posts in SQLite and store `full_picture` in the `file` table, because FB CDN URLs expire.
- Retention: keep images only for the latest N posts per page (e.g. 50), so the DB doesn't grow without limit.
- Keep the old de-duplication rule (the same picture cross-posted to several pages).
- Token health: when a request fails on the token, mark the run failed and show it on `/admin/status`.
- Keep the token-exchange helper from `_previous/src/facebook/index.ts` as a CLI script (`pnpm fb:tokens`).

### 5.3 Static content (in git)

- Pages are **plain `.astro` files** with both languages in the same file (§9).
- Repeated content (former faculty, executives if hand-curated, contact, program summaries) goes in `.ts` data files under `src/data/`, using `Bilingual` fields.
- Long prose from `_contents/*.md` is ported into `.astro` with `<Bi>` blocks.
- **Curriculum is open:** it gets a visual revamp (overview, highlights, careers, fees, study plan, courses), using daisyUI tabs, cards, timelines and stats. Whether the course lists live in `.ts` data or imported Markdown is decided in the design phase.
- If any of this turns out to change often, move it to ERPNext and add a job. Pages read through `lib/repo/*` or `src/data/*`, so the switch is local.

---

## 6. Job framework (expandability)

**Decision: a thin in-house job registry on `croner` and SQLite.**

What we need is about 5 to 10 **periodic, idempotent "fetch everything, replace snapshot" syncs**, triggered by a timer, a webhook, or a manual click. That is a scheduler with logging, not a queue.

- **Sidequest.js:** its docs position the SQLite backend for development and testing, recommending PostgreSQL in production. Cron schedules are also in-memory and re-registered on start, so we would gain little over `croner`.
- **BullMQ + Redis:** proven, and already familiar, but it adds Redis for a handful of cron jobs. It pays off with high fan-out, several workers, rate-limited queues, or user-triggered background work.
- Jobs are written against **our own interface**, so moving to BullMQ later only means replacing `scheduler.ts`.

### Job interface

```ts
// src/worker/types.ts
export interface SyncJob<TRaw = unknown, TParsed = unknown> {
  name: string                       // "erp.people", "facebook.feed", ...
  schedule: string                   // cron, e.g. "*/10 * * * *"
  timeoutMs?: number
  retries?: number                   // with exponential backoff
  dependsOn?: string[]               // e.g. "erp.people" before "erp.scopus"
  fetch(ctx: JobContext): Promise<TRaw>
  parse(raw: TRaw): TParsed          // zod; throws on contract violation
  write(data: TParsed, tx: Tx, ctx: JobContext): Promise<WriteStats>
  files?(data: TParsed): FileRef[]   // images/CVs to download after commit
}
```

### Runner rules

1. **Lock per job:** a row in `job_lock` with a TTL, so a slow run never overlaps the next one.
2. Run `fetch` and `parse` **outside** any transaction (never hold the write lock during a network call), then download files (rule 6). Finally run `write` and insert the new file rows **inside one `BEGIN IMMEDIATE` transaction**. Any error rolls back, so the previous data keeps serving.
3. Upsert by external id/code. Hide or delete rows that are missing from the payload.
4. Record every run in `sync_runs` (job, trigger, started/finished, status, counts, error, duration).
5. Keep the last N raw payloads in `sync_payloads`, so data can be re-parsed after a transform bug fix without calling the API again.
6. **File step** (before the write transaction): download the images and CVs from `files()`, skipping any whose source hash hasn't changed. Images go through sharp to WebP. PDFs are stored as-is, with a size limit (e.g. 10 MB) and a MIME check. The bytes are inserted into `file` in the same transaction as the rows that reference them, so a row never points to a missing or half-written file.

### Triggers

- **Cron:** from each job's `schedule`.
- **Webhook:** ERPNext posts to web `/api/hooks/erpnext`, web forwards to `worker:4400/run/<job>`, and the job runs, debounced.
- **Manual:** `pnpm sync <job|all>` (CLI), or "Run now" on `/admin/status`.

### Adding a new source

Create `src/worker/jobs/<name>.ts`, add a zod contract, add Drizzle tables and a migration, register the job in `src/worker/jobs/index.ts`, and add a `lib/repo` read function. Nothing else changes.

### Proposed schedules

| Job | Schedule | Also triggered by |
| --- | --- | --- |
| `erp.announcements` | every 10 min | webhook |
| `erp.people` (faculty and staff, photos, CVs) | hourly | webhook |
| `erp.research` (centers, areas) | hourly | webhook |
| `erp.scopus` | daily 03:00 | manual |
| `facebook.feed` | every 30 min | manual |
| `media.gc` (delete unreferenced `file` rows, then `PRAGMA incremental_vacuum`) | weekly | |

---

## 7. Database schema (first pass)

Bilingual content uses `_th` / `_en` column pairs. If `_en` is empty, display falls back to `_th` (the `t()` helper does this).

```
person             code PK (e.g. "NR", stored upper-case), type ('faculty'|'staff'),
                   rank, is_phd, title_th/en, first_name_th/en, last_name_th/en, name_suffix_en,
                   full_name_th/en (computed in worker), positions_th/en (json),
                   admin_positions_th/en (json), emails (json), phones_th/en (json),
                   education (json), links (json), photo_hash, cv_hash,
                   display_order, visible, erp_modified, synced_at
research_center    id, slug UNIQUE (abbreviation), name_th/en, abbreviation, description_th/en (html),
                   logo_hash, cover_hash, display_order, visible
research_area      id, slug, name_th/en
person_research_center    person_code, research_center_id, role
person_research_area      person_code, research_area_id
announcement       id PK (ERPNext id), title_th/en, body_th/en (sanitised html), excerpt_th/en,
                   cover_hash, published_at, expires_at, visible, erp_modified
announcement_type  id, slug, name_th/en
announcement_announcement_type
announcement_attachment   announcement_id, file_hash, filename, label_th/en
scopus_author      person_code PK, scopus_id, orcid
scopus_metrics     person_code, period_start, period_end, scholarly_output, citation_count,
                   h_index, fwci, citations_per_pub, fetched_at
scopus_publication eid PK, title, venue, cover_date, cited_by, scopus_url
person_publication person_code, eid

legacy_redirect    from_path PK, to_path               -- old WP ids/paths → new URLs (301)
sync_runs          id, job, trigger, status, started_at, finished_at, stats (json), error
sync_payloads      job, fetched_at, payload (json)
job_lock           job PK, locked_until, holder
file               hash PK (sha256 of the stored bytes), kind ('img'|'cv'|'fb'|'attachment'),
                   mime, size, width, height, data BLOB, source_url, source_hash, created_at
```

Columns ending in `_hash` reference `file.hash`, so identical files are stored once. `source_hash` (from ERPNext's `{ hash | modified }`) lets the worker skip re-downloading unchanged files. Never select `data` in list queries: only the media and CV routes read it.

The existing `users_table` placeholder migration is dropped and replaced by the real schema.

---

## 8. Routes and URLs

Thai is the default with no prefix; English is under `/en/...` (matches `astro.config.mjs`). Each route is two thin files (`src/pages/x.astro` and `src/pages/en/x.astro`) that render one shared page component (§9).

| Route | Render | Data |
| --- | --- | --- |
| `/` | SSR | hero (static), latest announcements and FB posts (DB), programs (static data) |
| `/announcements` | SSR | DB, filter by type, paginated |
| `/announcements/[id]` | SSR | DB |
| `/people/faculty` | SSR | DB, filter by research area or center |
| `/people/staff` | SSR | DB |
| `/people/executive` | SSR | DB (from admin positions) or static data |
| `/people/former` | prerender | static data |
| `/people/[code]` | SSR | DB: profile, education, centers, Scopus metrics and publications, CV link. Lower-case in URL (`/people/nr`); `/people/NR` 301s to lower case. |
| `/research-centers`, `/research-centers/[slug]` | SSR | DB |
| `/curriculum/[program]` | prerender | static (`undergrad`, `master-ie`, `master-im`, `master-logistics`, `phd`) |
| `/about`, `/service`, `/contact` | prerender | static |
| `/media/[hash].[ext]` | SSR endpoint | image or attachment from the `file` table, immutable cache |
| `/people/[code]/cv.pdf` | SSR endpoint | the person's current CV from the `file` table; stable URL, `ETag` = hash |
| `/api/hooks/erpnext` | SSR endpoint | HMAC-verified, forwards to the worker |
| `/admin/status` | SSR, protected | `sync_runs`, run-now buttons |
| `/sitemap.xml`, `/robots.txt` | SSR endpoint | DB and static list |

**Media URLs:** images and attachments are content-addressed (`/media/<hash>.webp`). The URL changes whenever the file changes, so `Cache-Control: public, max-age=31536000, immutable` is safe, and the route accepts only a well-formed hash (no paths). CVs need a link people can share, so they use the stable `/people/nr/cv.pdf`, served with `ETag: <hash>` and `Cache-Control: no-cache` (browsers revalidate and get `304` until the CV changes), plus `Content-Disposition: inline; filename="NR-CV.pdf"`.

**Redirects from the old site (301, via middleware and `legacy_redirect`):**

- `/people/faculty/[wpId]` → `/people/[code]` (map built once from the WP export: wpId to ieCode)
- `/research_centers/[wpId]` → `/research-centers/[slug]`
- `/announcements/[wpId]` → `/announcements/[newId]` if they can be matched, otherwise `/announcements`
- `/curriculum/undergrad_th` etc. → new program slugs (static map)
- the same for `/en/...`

---

## 9. Bilingual authoring and redesign

### 9.1 Bilingual pattern (Thai and English in one file)

- **Routing:** two thin route files per page (TH root, `/en` mirror), each rendering the same shared page component in `src/components/site/`. No `locale` prop is needed: helpers read `Astro.currentLocale`.
- **Short strings:** `t({ th: '…', en: '…' })` from `useT(Astro)`. The `Bilingual` type requires both keys, so a missing translation is a type error. The same helper handles DB values and falls back to Thai when English is empty.
- **Rich blocks:** `<Bi>` with `slot="th"` and `slot="en"` children, kept side by side. In dev, a missing `en` slot logs a warning, and the Thai version is shown as a fallback.
- **Structured or repeated content:** a data object (in the page front matter, or in `src/data/*.ts`) with `Bilingual` fields, rendered with `t()`.
- The menu already uses `{ th, en }` labels, the same `Bilingual` shape.

### 9.2 Redesign

- Pick a direction before building pages: a moodboard of 2 or 3 reference university or department sites, then a custom daisyUI theme with CMU / Engineering colours, Thai-friendly fonts (IBM Plex Sans Thai, Noto Sans Thai, or Anuphan), and line heights tuned for Thai.
- **Curriculum pages are a priority for the revamp** (the old ones were called too plain): program hero, key facts (stats), highlights, career paths, a year-by-year study plan (timeline/steps), a course list (tabs or collapse), fees and admission CTA, and the related faculty and research centers pulled from the DB.
- Component inventory: Navbar (desktop and mobile, started), Footer, Hero/Carousel, NewsCard, FBPostCard, PersonCard, PersonProfile, MetricTiles, PublicationList, ResearchCenterCard, ProgramCard, ProgramHero, StudyPlanTimeline, Breadcrumbs, LanguageSwitcher (exists), Pagination, EmptyState.
- Requirements: mobile first, WCAG AA contrast, `prefers-reduced-motion`, Lighthouse ≥ 90.
- SEO: `<html lang>` per locale, per-page title and description in both languages, `hreflang` alternates (absolute URLs, so configure `site` in `astro.config.mjs`), OG images, JSON-LD (`CollegeOrUniversity`, `Person`).

---

## 10. Project layout

```
src/
  pages/                 thin route files (th at root, en/ mirror), plus media/, api/, admin/
  components/
    site/                shared page components (PageHome, PageAbout, PageCurriculum, ...)
    locale/              Bi.astro
    layouts/, navbar/, cards/, people/, news/, ...
  data/                  static bilingual data (.ts): former faculty, contact, programs, ...
  lib/
    env/                 env parsing (exists)
    locale/              getLocale, useT, pick, Bilingual (exists, extended)
    repo/                read-only queries for pages: getPerson(code), listAnnouncements(...)
    media/               file lookup by hash and the response helper (headers, ETag, 304)
    seo/
  db/
    schema.ts            Drizzle schema (shared by web and worker)
    client.ts            WAL pragmas; read-only for web
    migration/
  worker/
    index.ts             entry: migrate → register jobs → start scheduler → start internal HTTP
    scheduler.ts         croner + lock + run recording (the only part to swap for BullMQ)
    runner.ts
    files.ts             download, hash, sharp, size and MIME checks
    http.ts              /run/:job, /health (compose network only)
    sources/
      erpnext.ts         typed client: auth, versioned envelope, file download
      facebook.ts
    jobs/
      index.ts           registry
      erp-people.ts, erp-announcements.ts, erp-research.ts, erp-scopus.ts,
      facebook-feed.ts, media-gc.ts
    contracts/           zod schemas = ERPNext ↔ website contract
    fixtures/            sample payloads until ERPNext is ready
scripts/
  fb-tokens.ts
  import-legacy.ts       one-off: WP export + old Scopus JSON → fixtures and legacy_redirect
```

Pages read data only through `lib/repo/*` or `src/data/*`, never through raw Drizzle calls.

---

## 11. Deployment (self-contained docker compose)

```yaml
# docker-compose.yml (sketch)
services:
  worker:
    image: iecmu/ieweb:${TAG:-latest}
    command: ["node", "dist/worker/index.js"]
    env_file: .env
    volumes: ["./data:/app/data"]
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://localhost:4400/health"] }
    restart: unless-stopped
  web:
    image: iecmu/ieweb:${TAG:-latest}
    command: ["node", "dist/server/entry.mjs"]
    env_file: .env
    environment: { DB_READONLY: "1", WORKER_URL: "http://worker:4400" }
    volumes: ["./data:/app/data"]
    ports: ["127.0.0.1:${PORT:-3000}:4321"]
    depends_on: { worker: { condition: service_healthy } }
    restart: unless-stopped
```

- **One image, two commands.** The worker runs Drizzle migrations on start; web waits for the worker to be healthy.
- **Only web publishes a port**, bound to `127.0.0.1` so the VM nginx's existing `proxy_pass` is the only entry. No VM nginx changes. The worker has no published port.
- `/admin/*` is protected inside Astro (basic auth from env for now; see open questions).
- Backups: nightly `sqlite3 data/site.sqlite ".backup ..."` (cron on the host, or a tiny job in the worker). Files are in the DB, so one backup covers everything. The DB is a cache and can be rebuilt with `pnpm sync all`.
- Secrets in `.env` next to the compose file, never in the image: `ERP_URL`, `ERP_API_KEY`, `ERP_API_SECRET`, `ERP_WEBHOOK_SECRET`, FB page ids and tokens, `ADMIN_USER`, `ADMIN_PASSWORD`, `DB_FILE_NAME`.
- Release: build and push the image (locally or CI) → on the VM `docker compose pull && docker compose up -d`.

---

## 12. Phases

| # | Phase | Output | Depends on |
| --- | --- | --- | --- |
| 0 | **Contract**: write zod schemas from the old types; generate fixtures from the legacy data; share with the ERPNext endpoint work | `worker/contracts`, `worker/fixtures` | |
| 1 | **Foundation**: schema and migrations, DB client (WAL), worker skeleton (registry, runner, lock, sync_runs, files, CLI), Dockerfile and compose | `pnpm sync all` works on fixtures | 0 |
| 2 | **Design**: moodboard, daisyUI theme, layout, navbar/footer, core cards, bilingual helpers (done: `t()`, `<Bi>`) | Style guide page `/dev/styleguide` | runs alongside 1 |
| 3 | **Static pages**: about, service, contact, former faculty; **curriculum revamp** | Prerendered pages | 2 |
| 4 | **Dynamic pages**: home, announcements, people lists, `/people/[code]`, executives, research centers; `/media` and CV routes | All SSR pages on fixture data | 1, 2 |
| 5 | **Facebook job** with media download | Live FB posts on home | 1 |
| 6 | **ERPNext endpoint live**: switch from fixtures to the API; webhooks via `/api/hooks/erpnext` | Live data | ERPNext endpoint |
| 7 | **Scopus via ERPNext** | Metrics and publications on profiles | ERPNext Scopus module |
| 8 | **SEO and launch prep**: sitemap, hreflang, OG, JSON-LD, legacy redirects, 404/500, `/admin/status` | | 4 |
| 9 | **Cutover**: staging subdomain, content parity check against the old site, point the VM nginx at the new container port, keep the old container ready for rollback for 2 weeks | | all |

Phase 7 can come after launch. Until it does, profiles show Scopus data from the legacy JSON fixtures, or hide the section.

---

## 13. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| ERPNext endpoint slips or changes shape | Fixtures in the agreed contract; versioned envelope; zod fails the run and old data keeps serving |
| FB token expires or app review changes | Token health in `sync_runs`; home page degrades to announcements only |
| SQLite write contention | Single writer (worker), WAL, `busy_timeout`, `BEGIN IMMEDIATE`, no network calls inside a transaction |
| DB grows from file BLOBs | FB image retention, weekly `media.gc` with `incremental_vacuum`, download size limit |
| Person code reused in future | Codes are unique now. If a code is ever reused, `legacy_redirect` and a `former` flag handle it. Confirm the policy with the department. |
| Private CVs exposed | The endpoint returns only CVs marked public; the worker clears `cv_hash` when a CV is no longer returned, so the CV route returns 404 at once and `media.gc` deletes the bytes |
| SEO loss on URL change | Full 301 map from the WP export, sitemap submitted at cutover |
| Path traversal on `/media` | Not possible: files are looked up by hash in the DB, and the route rejects anything that isn't a well-formed hash |

---

## 14. Open questions

1. ERPNext endpoint: one `people` resource with `type`, or separate `faculty` and `staff`?
2. Announcements: attachments (PDF)? expiry dates? Separate TH and EN bodies, or one body?
3. Scopus in ERPNext: will it still include **SciVal metrics** (FWCI etc.) or only Scopus search data?
4. `/admin` auth: basic auth from env (simplest), or CMU OAuth later?
5. Executives: derived from admin positions in ERPNext, or a hand-curated data file?
6. Existing CMU / Engineering brand guideline (colours, logo usage) for the redesign?
7. Curriculum content format (`.ts` data vs imported Markdown for course lists), to be decided in the design phase.
8. Other future sources to keep in mind: events/calendar, student awards, theses, job postings?
