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
| 2026-12-11 | **Curriculum is the main "product" and is expanded into several sub-pages per program** (at a glance, credit structure, courses, study plans, facilities, careers, admission, downloads). See §5.4. |
| 2026-12-11 | ~~**Curriculum structure** (credit structure, course groups, study plans) is transcribed once from the official curriculum PDF into typed `.ts` data per program and revision (`src/data/curriculum/`).~~ Superseded by the next entry. |
| 2026-12-11 | **No shared curriculum schema.** Curricula change about every 5 years and each program presents itself differently, so each program owns a folder of plain `.astro` pages with its content written into them. Only three things are shared: a small **program registry**, one **`courses.ts` per program** (course ids in groups the program chooses), and a **component toolkit**. Directors send changes to the site maintainer, who edits the files. See §5.4. |
| 2026-12-11 | **Course details** (titles, descriptions, credits, hours, prerequisites) are **not** typed by hand: a `mis.courses` job pulls them from the CMU MIS TQF API, so changes in the university system show up on the site automatically. See §5.3. |
| 2026-12-11 | **Curricula are versioned like software docs.** A version is named by its first intake year (B.E.), e.g. "IEL 2570". Every version keeps **full pages permanently** (current students follow older versions). Program codes: `bachelor-ie`, `bachelor-iel`, `master-ie`, `master-logistics`, `master-im`, `phd-ie`. See §5.4. |
| 2026-12-11 | **The ERPNext API is designed here, for this website only** (same owner on both sides). No WordPress shapes are kept. Contract: [`erpnext_api.md`](erpnext_api.md). |
| 2026-12-11 | **No ERPNext webhooks.** After editing in ERPNext, the admin presses a **"Sync website" button in ERPNext**; a slow cron stays as a safety net. |
| 2026-12-11 | **No user accounts and no admin UI on the website.** Admin actions are a token-protected HTTP API (`/api/admin/*`, `Authorization: Bearer <ADMIN_TOKEN>`), called by the ERPNext button or curl. |
| 2026-12-11 | **Alerts go to Telegram** (the worker sends them): failures and recoveries, persistent partial runs, every manual sync result, and FB token expiry warnings. |
| 2026-12-11 | **Announcements have two kinds:** `news` (aged out after `ANNOUNCEMENT_NEWS_MAX_AGE_MONTHS`) and `permanent` (policies, regulations, standing forms). |
| 2026-12-11 | **Build against a mock upstream first.** A mock HTTP server serves the new ERPNext endpoints, the Graph API and MIS from fixtures, with failure scenarios. Fixtures are captured once from the old WordPress site, the old Scopus JSON, the real Facebook pages and the real MIS API, and are committed (photos and CVs included). See §5.6. |
| 2026-12-11 | **Worker first cut: the real runner, triggered from the CLI** (`pnpm sync <job\|all>`). Cron, the internal HTTP and the admin API come later. |
| 2026-12-11 | **Research centers are static pages in git**, like the curriculum (rarely change, each wants its own presentation). They are not in the ERPNext API; members are listed by person code in the website's research-center registry. |
| 2026-12-11 | **Phase 1 built** (2026-12-11): schema, worker runner, jobs, `pnpm sync`. `FB_GRAPH_URL` and `MIS_URL` have no defaults, so a development `.env` can't reach the real services by accident. Person codes must be unique: the contract rejects a repeated code. |
| 2026-12-11 | **No taxonomies resource.** Research areas come inside each person, announcement types inside each announcement, as `{key, name}` tags. The website rebuilds its `research_area` and `announcement_type` tables from them, and sorts tags by English name. |
| 2026-12-11 | **Facebook de-duplication** by share root (`parent_id ?? id`) plus an image perceptual hash; the copy from the **highest-priority page** is shown. Priority is the order of `FB_PAGES` in env. See §5.2. |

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
| Static text (about, service) | Markdown in `_contents/` | Plain `.astro` pages with both languages in one file |
| Curriculum | One Markdown page per program plus linked PDFs | Several sub-pages per program, written per program in `.astro`; course ids in a `courses.ts` per program, course details synced from CMU MIS |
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
   ERPNext API, Facebook API,     "Sync website" button in ERPNext → POST /api/admin/sync/erp
   CMU MIS TQF API
   (fetched by worker)
```

- **web**: Astro SSR with read-only SQLite access. It never calls external APIs during a page request. It serves:
  - pages
  - `/media/*` and `/people/[code]/cv.pdf` (images and CVs, read from the `file` table)
  - `/api/admin/*` (token-protected: start a sync, read run results)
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
| HTML sanitising | `sanitize-html` | Rich-text fields from ERPNext (announcement bodies) |
| i18n | Astro i18n routing plus our own `t()` / `<Bi>` helpers in `src/lib/locale` | See §9 |
| Sitemap | Custom `/sitemap.xml` endpoint built from the DB plus static routes | `@astrojs/sitemap` does not see SSR routes |
| Logging | `pino` | JSON logs, so `docker logs` stays readable |
| Package manager | pnpm | Already in use |
| Runtime | Node ≥ 22 | |

---

## 5. Data sources

### 5.1 ERPNext custom endpoint (main source)

The same person owns ERPNext and this website, so the API is **designed for this website only**. The full contract (resources, fields, examples, conventions) is in **[`erpnext_api.md`](erpnext_api.md)**. The zod schemas in `src/worker/contracts/` are its executable form.

In short:

- One whitelisted method per resource, versioned in the path: `/api/method/ie_web.api.v1.<resource>`, read-only API user, `{ version, generated_at, data }` envelope.
- Resources: `people` (faculty and staff, with their research areas), `announcements` (`news` and `permanent`, with their types), `scopus`. Tags travel inside the records that use them; there is no lookup resource.
- **Full snapshot** on every call: ERPNext leaves out what shouldn't be shown (hidden people, private CVs, drafts, expired or too-old news), and the worker removes whatever is missing. With about 100 people and a few hundred announcements there is no need for incremental sync.
- Bilingual values are `{ th, en | null }`; files are `{ url, hash, size, mime }` with Frappe's `content_hash`, so files are downloaded only when they change.
- **No webhooks.** After editing in ERPNext, the admin presses "Sync website" in ERPNext, which calls the website's admin API (§6). A slow cron is the safety net.

**Until ERPNext is ready** the worker talks to the mock server (§5.6). Switching to the real endpoints only means changing `ERP_URL`.

### 5.2 Facebook pages

Ported from the working sync in `ie-network-2027` (`src/lib/facebook/sync.ts`), extended to several pages.

- **Pages and priority in env.** The order of `FB_PAGES` is the priority used for de-duplication; each key has an id and a token. The env check fails at start-up if a listed key lacks either. Display labels (TH/EN page names) are in code, keyed by the same keys.

  ```
  FB_PAGES=IECMU,UG_TH,GRAD,MASTER_IM,LOGIST
  FB_PAGE_IECMU_ID=...
  FB_PAGE_IECMU_TOKEN=...
  ```

- Graph API **v25.0**, fields `id,created_time,message,permalink_url,full_picture,status_type,parent_id,attachments{type,media_type,target,url}`; latest 25 posts per page per run. Zod contract on the response.
- **Image key:** `full_picture` URLs change on every request, so whether to download again is decided by a stable key: the attachment target id, else the URL path. It is stored as the `file.source_hash`. The bytes go into the shared `file` table and are served from `/media/<hash>`.
- **De-duplication** (probed on 2026-12-11: 51 of 125 posts were shares, and every cross-page duplicate was a share):
  1. Group key: the post-id part of `parent_id ?? id` (ids look like `<pageId>_<postId>`, and a share's `parent_id` uses a different page prefix than the original, so only the part after `_` matches).
  2. Also group posts whose images match by **perceptual hash** (dHash from sharp, small Hamming distance) and were posted within 14 days of each other. This catches the same picture uploaded separately to two pages.
  3. Do **not** group by message text: a revised announcement ("ฉบับที่ 2") has almost the same text but is a different post.
  4. In each group, show the post from the highest-priority page; ties go to the earliest.
  5. Every fetched post is stored, and `canonical_id` is recomputed across all stored posts on each run. That handles a share that arrives a day after the original, a canonical post being deleted, and a priority change (no refetch needed). Images are downloaded only for posts that are shown.
- **Empty feed = API hiccup:** keep the cache. **A failed image download** keeps the old image and makes the run `partial`.
- **Token health:** Graph error code 190 means the token is invalid or expired; the run fails with a clear message and a Telegram alert. A daily `debug_token` check warns 7 days before a token expires.
- Retention: the latest 50 posts per page.
- Use a DB client without the query logger in this job, so image bytes never reach the logs.
- Keep the token-exchange helper from `_previous/src/facebook/index.ts` as a CLI script (`pnpm fb:tokens`), writing the new env names.

### 5.3 CMU MIS TQF API (course details)

Course details come from the university's course registry, so the website never keeps its own copy of course descriptions.

```
GET https://mis-api.cmu.ac.th/tqf/v1/course-template?courseid=259103&academicyear=2569&academicterm=1
```

**What we know (probed 2026-12-11):**

- Public, no auth. Returns a JSON **array** with zero or one course template.
- All three parameters are required (without them: 404). **There is no bulk or list endpoint**, so it is one request per course.
- A course has a template row for **every term** (1, 2 and 3), whether or not it is offered that term. The content can differ between years.
- Unknown course id → `[]` with HTTP 200 (not an error).
- No documented SLA, rate limit or versioning.

**Fields we keep** (the rest is ignored):

| MIS field | Our column | Notes |
| --- | --- | --- |
| `CourseID` | `id` | 6 digits, the join key with each program's `courses.ts` |
| `CourseCodeEng` / `CourseCodeTha` | `prefix_en` / `prefix_th` | `ENGR` / `วศ.ท.` |
| `CourseTitleEng` / `CourseTitleTha` | `title_en` / `title_th` | |
| `CourseDescriptionEng` / `CourseDescriptionTha` | `description_en` / `description_th` | plain text |
| `Credit`, `TotalCredit` | `credit_text`, `credits` | `"3(3-0-6)"`, `3` |
| `LectureHouse` (sic), `LabHour`, `SelfLearning` | `lecture_hours`, `lab_hours`, `self_study_hours` | |
| `PreText` / `PreTextTh` | `prerequisite_en` / `prerequisite_th` | `"None"` and `""` become `null` |
| `IsThesisOrISOrGE`, `GroupTypeGeneralEducationID` | `ge_kind`, `ge_group` | |
| `CourseTemplateCloseTypeID`, `CourseCloseEffectYear/Term`, `TranferToCourseID` (sic) | `closed`, `closed_effective`, `replaced_by` | so the site can mark closed courses and point to the replacement |
| `AcademicYear`, `AcademicTerm` | `source_year`, `source_term` | which template row we used |

The zod contract trims strings, turns blank strings (`"    "`) into `null`, and keeps MIS's misspelled keys (`LectureHouse`, `TranferToCourseID`) inside the contract only.

**`mis.courses` job:**

(Ported from the working script in `iel-mko2-71/src/course_des/S01_collect.py`.)

1. **Which courses:** the union of every course id in `src/curriculum/*/*/courses.ts` (every program and version). Courses that no curriculum references are not fetched. Placeholder ids starting with `999` are skipped.
2. **Which term:** the current CMU academic year and term (Buddhist year), computed from the date, with an env override (`MIS_ACADEMIC_YEAR`, `MIS_ACADEMIC_TERM`). If a course returns `[]`, walk back through terms 2 and 1 only (term 3 is summer), e.g. `(2569,1) → (2568,2) → (2568,1) → (2567,2) → (2567,1)`, before giving up.
3. **Fetch** sequentially, 1.5 s apart (works reliably; MIS is not known to throttle): about 250 courses take about 6 minutes, which is fine for a nightly job.
4. **Partial failure is normal:** one course timing out must not fail the run. Courses that fail or come back empty **keep their last stored row** and get `missing_since` set. The run is recorded as `partial` with the list of ids. If every request fails, the run counts as failed (the API is down).
5. Compare a hash of the normalised payload with `mis_hash` and write only the rows that changed.
6. Never delete a course row because it disappeared from MIS. Rows that no curriculum references any more are pruned by the job.

### 5.4 Curriculum (main product)

The curriculum is what prospective students come for, so each program gets several sub-pages instead of one long page. The **official curriculum document (PDF)** stays the authority; course details come from the MIS API.

**Why there is no shared schema.** A curriculum changes about every 5 years, and each program wants to show different things (one stresses co-op, another its lab partners, the PhD its research tracks). A shared typed structure would turn every director's request into a change to a type that all five programs depend on. So each program **owns its pages**, and only three small things are shared:

| Shared piece | What it is | Why it must be shared |
| --- | --- | --- |
| **Program registry** (`src/curriculum/registry.ts`) | Per program: code, short label, names, degree, card image, legacy slugs, and its **versions** (year, status, ordered sub-pages with key, label, component) | `/curriculum` cards, the program sub-nav, navbar, sitemap, old-URL redirects |
| **`courses.ts`** (one per program version) | Course ids, in groups the program names itself | The `mis.courses` job needs the id list (MIS has no bulk endpoint); `/courses/[id]` and course search need to know which program and group use a course |
| **Component toolkit** | `CourseTable`, `CourseChip`, `StudyPlanGrid`, `CreditBar`, `FactTiles`, `FacilityCard`, `ProgramHero`, ... taking their data as props | Visual consistency without structural coupling |

Everything else (key facts, credit structure tables, study plans, PLOs, careers, admission, facilities text) is **written directly in the program's `.astro` pages**, both languages inline (§9.1). A program can add its own one-off sections or components.

**Where each piece of content comes from:**

| Content | Source | Changes |
| --- | --- | --- |
| Program facts, credit structure, study plans, PLOs, careers, admission | Program's `.astro` pages, transcribed from the PDF | Once per version, or when the director asks |
| Course ids and groups | The version's `courses.ts` | Once per version |
| Course title, description, credits, hours, prerequisites | **MIS API** (`mis.courses`, §5.3) | Any time, synced |
| Facilities and labs | `src/data/facilities.ts` (shared; a page picks the ones it shows) | Rarely |
| Related faculty | DB (ERPNext) | Synced |
| Related research centers | Research-center registry (git, §5.5) | Rarely |
| Official PDFs (curriculum document, study plan charts) | `public/files/curriculum/<program>/<year>/` | Once per version |

**Programs:**

| Code (URL) | Label | Level |
| --- | --- | --- |
| `bachelor-ie` | IE | Bachelor's |
| `bachelor-iel` | IEL | Bachelor's |
| `master-ie` | IE | Master's |
| `master-logistics` | Logistics | Master's |
| `master-im` | IM | Master's |
| `phd-ie` | IE | Ph.D. |

More master's programs will come; adding one means a registry entry and a folder.

**Known versions** (the rest to be confirmed): `bachelor-iel` **2566** (current) and **2571** (upcoming; its มคอ.2 is being prepared in `iel-mko2-71`, whose course list and structure can seed `courses.ts` and the pages).

**Versions**, like versioned software documentation. A version is named by the **first intake year (B.E.)**, shown as e.g. "IEL 2570". Students admitted under an older version still follow it, and old versions are a record of how the program evolved, so **every version keeps its full pages permanently**.

| Status | Meaning | Shown as |
| --- | --- | --- |
| `upcoming` | Approved, first intake not yet reached | Full pages with an "upcoming" banner |
| `current` | What new students are admitted to | `/curriculum/<program>` |
| `previous` | Still has enrolled students | Full pages, banner: "for students admitted 2565–2569; see the current curriculum" |
| `archived` | No students left | Full pages, the same banner worded as historical |

The status is set by hand in the registry (the switchover is a managed event, not a date calculation). A **version switcher** sits in the program sub-nav. A new version starts as a copy of the previous version's folder; old folders are then frozen.

**Folder layout:**

```
src/curriculum/
  registry.ts          programs, versions, sub-pages
  types.ts             Program, ProgramVersion, ProgramCourses
  bachelor-iel/
    2565/
      courses.ts       course ids in groups
      Overview.astro   at a glance
      Structure.astro
      StudyPlan.astro  ... only the sub-pages this version wants
    2570/ ...
  master-ie/ ...
```

**`courses.ts` shape** (the only per-program data with a fixed shape, kept minimal):

```ts
// src/curriculum/bachelor-iel/2570/courses.ts
export default {
  groups: [
    { key: 'core', name: { th: '…', en: 'Core courses' }, ids: ['259103' /* ... */] },
    { key: 'major-elective', name: { th: '…', en: 'Major electives' }, ids: [/* ... */] },
  ],
} satisfies ProgramCourses
```

Group keys and names are free per program. Pages import the groups (`<CourseTable ids={courses.groups[0].ids} />`) or write ids inline (study plan chips), but **every id used on a page must be in that version's `courses.ts`**, or the job never fetches it.

**URLs and rendering:**

```
/curriculum/<program>                    current version (canonical)
/curriculum/<program>/<section>
/curriculum/<program>/<year>             a pinned version, e.g. /curriculum/bachelor-iel/2565
/curriculum/<program>/<year>/<section>
```

The year is numeric, so it never clashes with a section key. One route, `/curriculum/[program]/[...rest]`, resolves the version and sub-page from the registry and renders its component. The pinned URL of the current version redirects to the unversioned one. Course components read the `course` table by id; a course that isn't synced yet shows its id with a muted "details pending" state, never an error.

**Checks** (`pnpm check:curriculum`, run in CI; light, because the structure is no longer data):

- every id in `courses.ts` has 6 digits, with no duplicates inside a group (`999xxx` placeholders allowed, never fetched);
- every 6-digit course id that appears in a version's `.astro` files is in that version's `courses.ts`;
- every version and sub-page in the registry has a folder and a component;
- each program has exactly one `current` version.

Credit sums are not checked automatically; the director's review against the PDF replaces that. Each `mis.courses` run records ids MIS doesn't know and courses MIS marks as closed in its run stats (`GET /api/admin/runs/<id>`).

**Editing workflow:** directors send changes (marked-up PDF, document, or message) to the site maintainer, who edits the files (possibly with Claude) and sends back a preview link. No director edits files directly, so plain `.astro` is fine (no MDX).

**Course details in old versions:** MIS only serves the current template of a course, not the text in force when the version was written. A course that has since closed shows "closed, replaced by 2xxxxx"; a changed description shows the new text. The version's PDF is the authority for the original wording.

**Sub-pages** are a menu each program picks from, not a template. A sticky sub-nav that looks like tabs, but each tab is a real URL, so it can be shared and indexed:

| Sub-page | Typical contents |
| --- | --- |
| At a glance (`/curriculum/<program>`) | hero, key facts (degree, duration, credits, tuition, language, intake), highlights, PLOs, CTA to admission |
| Structure | credit structure as a table and a stacked bar; each category links to its course list |
| Courses | the program's course groups, with search and filter; each row expands to show the MIS description, hours and prerequisites, and links to `/courses/[id]` |
| Study plan | year-by-year, term-by-term layout, credits per term, print-friendly |
| Facilities | labs and equipment, with photos |
| Careers | career paths, alumni, partner companies, co-op |
| Admission | intake rounds, requirements, fees, links to CMU admission |
| Downloads | official PDFs |

A program can leave sub-pages out or add its own (for example a research-tracks page for the PhD). The sub-nav is built from the registry.

**Cross-program course pages:**

- `/courses`: search and filter across all programs (by program, version, group, prefix, text), from the `course` table joined with every `courses.ts`.
- `/courses/[id]`: one course from the `course` table, plus every program, version and group that uses it.

### 5.5 Static content (in git)

- Pages are **plain `.astro` files** with both languages in the same file (§9).
- Repeated content (former faculty, contact, program summaries) goes in `.ts` data files under `src/data/`, using `Bilingual` fields.
- **Research centers** follow the curriculum pattern (§5.4): a small registry (`src/research-centers/registry.ts`: slug, names, logo, card image, **member codes with role**, legacy slugs) plus one folder of `.astro` pages per center, free in layout. The person profile and the faculty filter read memberships from the registry; member names and photos come from the `person` table by code. A `check` warns when a registry member code isn't in the `person` table.
- Long prose from `_contents/*.md` is ported into `.astro` with `<Bi>` blocks.
- **Curriculum:** see §5.4.
- If any of this turns out to change often, move it to ERPNext and add a job. Pages read through `lib/repo/*` or `src/data/*`, so the switch is local.

### 5.6 Mock upstream (development without ERPNext)

All work starts against a **mock HTTP server** that serves the same paths as the real upstreams. The real clients run unchanged; only base URLs differ:

```
ERP_URL=http://localhost:4500/erp
FB_GRAPH_URL=http://localhost:4500/graph
MIS_URL=http://localhost:4500/mis
```

So the whole pipeline (HTTP client, auth header, envelope, zod, file download, sharp, diffing, DB) is exercised long before ERPNext exists.

| Source | Mocked path | Fixtures from (captured once, committed) |
| --- | --- | --- |
| ERPNext | `/erp/api/method/ie_web.api.v1.*` and `/erp/files/*` | Old WordPress GraphQL (`ieadmin.eng.cmu.ac.th/graphql`) and `_previous/src/scopus/output/*.json`, **converted to the new contract** ([`erpnext_api.md`](erpnext_api.md)), with real photos and CVs |
| Facebook | `/graph/v25.0/<pageId>/feed` and image URLs | The five real pages, read with the tokens in `.env` (posts and images) |
| MIS | `/mis/tqf/v1/course-template` | The real MIS API, raw JSON per course (ids seeded from `iel-mko2-71/src/course_des/S01_course_info.csv` until `courses.ts` files exist) |

- **Realistic quirks:** FB image URLs get a new query string on every request (as the CDN does), so the image-key logic is really tested; MIS returns `[]` for unknown ids with HTTP 200.
- **Scenarios**, switchable at runtime with `POST /_mock/scenario { source, mode }`: `ok`, `empty`, `error500`, `timeout`, `bad-shape`, `fb-token-expired` (Graph code 190), `fb-token-expiring` (debug_token says 3 days left), `mis-partial` (some ids fail, some only exist in an older year), `v2` (one person removed, one photo replaced, one announcement edited, one FB post deleted). These test the promise that the site keeps serving the last good data.
- The converted ERPNext fixtures double as the **initial data import into ERPNext**.
- Pictures are shrunk on capture (portraits ≤ 800 px wide, covers ≤ 1600 px, Facebook ≤ 1200 px; JPEG quality 80) so the committed fixtures stay around 30 MB (Facebook pictures 14 MB, CVs 9 MB, portraits 5 MB).
- `mock/` and `scripts/capture/` are not shipped in the Docker image.

---

## 6. Job framework (expandability)

**Decision: a thin in-house job registry on `croner` and SQLite.**

What we need is about 5 to 10 **periodic, idempotent "fetch everything, replace snapshot" syncs**, triggered by a timer or a manual click. That is a scheduler with logging, not a queue.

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
2. Run `fetch` and `parse` **outside** any transaction (never hold the write lock during a network call), then download files (rule 7). Finally run `write` and insert the new file rows **inside one `BEGIN IMMEDIATE` transaction**. Any error rolls back, so the previous data keeps serving.
3. Upsert by external id/code. Hide or delete rows that are missing from the payload.
4. Record every run in `sync_run` (job, trigger, started/finished, status, counts, error, duration). Status is `ok`, `partial` (some items failed and kept their old data; used by fan-out jobs like `mis.courses`), `failed`, or `skipped` (the job was already running). Runs left `running` by a worker that died are marked failed at the next start.
5. Keep the last N raw payloads in `sync_payload`, so data can be re-parsed after a transform bug fix without calling the API again.
6. **Empty payload = upstream problem:** a list that comes back empty keeps the current data and fails the run, unless the contract says the resource may be empty (announcements).
7. **File step** (before the write transaction): download the images and CVs from `files()`, skipping any whose source hash hasn't changed. Images go through sharp to WebP. PDFs are stored as-is, with a size limit (e.g. 10 MB) and a MIME check. The bytes are inserted into `file` in the same transaction as the rows that reference them, so a row never points to a missing or half-written file.

### Triggers

- **Manual (first):** `pnpm sync <job|all>` (CLI; on the VM: `docker compose exec worker pnpm sync <job>`). This is the only trigger in the first worker cut.
- **Admin API** (replaces webhooks and any admin UI; there are no user accounts):

  ```
  POST /api/admin/sync/<job>      job name, or "erp" (all ERPNext jobs) or "all"  → 202 { run_id }
  GET  /api/admin/runs            recent sync_run rows (status, counts, errors)
  GET  /api/admin/runs/<run_id>   one run
  Authorization: Bearer <ADMIN_TOKEN>
  ```

  Only names from the job registry are accepted, and no other parameters, so a leaked token can at worst start syncs (and the job lock stops overlaps). The token is read from a header only, never a URL, and compared in constant time; rotate it by changing `.env` and restarting. Web forwards to `worker:4400` on the compose network; the worker still has no public port. Callers: the **"Sync website" button in ERPNext** ([`erpnext_api.md`](erpnext_api.md) §9) and curl.
- **Cron:** from each job's `schedule`, as a safety net. Also one run on worker start for jobs whose tables are empty.
- Retries with exponential backoff, as in the BullMQ setup of `ie-network-2027`.

### Alerts (Telegram)

The worker sends alerts through a Telegram bot (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`; alerts are off when either is missing, e.g. in development).

| Event | Sent |
| --- | --- |
| A scheduled job goes from ok to failed | Once, on the transition (not on every failing run) |
| A failed job recovers | Once |
| A job stays `partial` for 3 runs in a row | Once, with the failing items |
| Any manual sync (ERPNext button or curl) | Always: result and counts, as confirmation |
| A Facebook page token expires within 7 days | Daily `debug_token` check |

Error text is stripped of secrets before sending (Graph URLs carry `access_token`). A failed Telegram send is logged and never fails the job. The VM can reach `api.telegram.org` (confirmed 2026-12-11).

### Adding a new source

Create `src/worker/jobs/<name>.ts`, add a zod contract, add Drizzle tables and a migration, register the job in `src/worker/jobs/index.ts`, and add a `lib/repo` read function. Nothing else changes.

### Proposed schedules

| Job | Schedule | Also triggered by |
| --- | --- | --- |
| `erp.announcements` (with announcement types) | every 6 h | ERPNext button, admin API |
| `erp.people` (faculty and staff, research areas, photos, CVs) | every 6 h | ERPNext button, admin API |
| `erp.scopus` | daily 03:00 | ERPNext button, admin API |
| `facebook.feed` | every 30 min | admin API |
| `mis.courses` (course details from CMU MIS) | daily 04:00 | manual; also on worker start if `course` is empty |
| `media.gc` (delete unreferenced `file` rows, then `PRAGMA incremental_vacuum`) | weekly | |

---

## 7. Database schema

As built in phase 1: [`src/db/schema.ts`](../src/db/schema.ts), migration `src/db/migration/*_init`. Times are ISO 8601 UTC strings.

Bilingual content uses `_th` / `_en` column pairs. If `_en` is empty, display falls back to `_th` (the `t()` helper does this).

```
person             code PK (e.g. "NR", stored upper-case), type ('faculty'|'staff'),
                   rank, has_doctorate, post_nominal, honorific_th/en, first_name_th/en, last_name_th/en,
                   full_name_th/en (computed in worker), emails (json), phones (json),
                   education (json), links (json), photo_hash, cv_hash,
                   display_order, erp_modified, synced_at
person_position    person_code, kind ('admin'|'job'), key, title_th/en, display_order
research_area      key PK, name_th/en          -- rebuilt by erp.people from the tags it receives
person_research_area      person_code, research_area_key
announcement       id PK (ERPNext id), kind ('news'|'permanent'), title_th/en,
                   body_th/en (sanitised html, ERPNext image links rewritten to /media),
                   summary_th/en, cover_hash, published_at, expires_at, pinned,
                   display_order, legacy_wp_id, erp_modified
announcement_type  key PK, name_th/en          -- rebuilt by erp.announcements
announcement_type_link    announcement_id, type_key
announcement_attachment   announcement_id, position, file_hash, filename, label_th/en
course             id PK (6-digit CourseID), prefix_th/en, title_th/en, description_th/en,
                   credits, credit_text, lecture_hours, lab_hours, self_study_hours,
                   prerequisite_th/en, ge_kind, ge_group, closed, closed_effective, replaced_by,
                   source_year, source_term, mis_hash, missing_since, synced_at
scopus_author      person_code PK, scopus_id, orcid, fetched_at
scopus_metrics     person_code PK, from_year, to_year, scholarly_output, citations,
                   h_index, fwci, citations_per_pub
publication        id PK, source ('scopus'|'manual'), type, title, authors, venue, year, date,
                   doi, url, scopus_eid, cited_by, extra (json)   -- common core; Scopus fields optional
person_publication person_code, publication_id, display_order

facebook_post      id PK (Graph id), page_key, created_time, message, permalink_url,
                   status_type, root_id (post-id part of parent_id ?? id), image_key,
                   image_hash, canonical_id (recomputed each run), fetched_at

legacy_redirect    from_path PK, to_path               -- old WP ids/paths → new URLs (301)
sync_run           id, job, trigger, status, started_at, finished_at, duration_ms, stats (json), error
sync_payload       id, job, run_id, fetched_at, payload (json)   -- last 5 per job
job_lock           job PK, holder, run_id, locked_until
file               hash PK (sha256 of the stored bytes), kind ('img'|'cv'|'fb'|'attachment'),
                   mime, size, width, height, phash (Facebook dHash), data BLOB, created_at
file_source        (kind, source_key) PK, hash, source_url, created_at
```

Columns ending in `_hash` reference `file.hash`, so identical files are stored once. `file_source` maps a source key (ERPNext's `content_hash`, the Facebook image key, or the URL for images inside announcement bodies) to the stored file, so the worker skips re-downloading unchanged files; several sources can share one file. Images are stored as WebP at a maximum width (portraits 800, covers and body images 1600, Facebook 1200); CVs and attachments as they are. `media.gc` deletes files nothing references, 7 days after they were stored, then runs `PRAGMA incremental_vacuum`. Never select `data` in list queries: only the media and CV routes read it.

The web opens the database read-only (`query_only`); only the worker migrates and writes. Each run writes in one `BEGIN IMMEDIATE` transaction.

---

## 8. Routes and URLs

Thai is the default with no prefix; English is under `/en/...` (matches `astro.config.mjs`). Each route is two thin files (`src/pages/x.astro` and `src/pages/en/x.astro`) that render one shared page component (§9).

| Route | Render | Data |
| --- | --- | --- |
| `/` | SSR | hero (static), latest announcements and FB posts (DB), programs (static data) |
| `/announcements` | SSR | DB, two tabs as real URLs: `?tab=news` (default, newest first, pinned on top, filter by type, paginated) and `?tab=permanent` (policies, regulations, forms, by `order`). The home page card list shows news and links here |
| `/announcements/[id]` | SSR | DB |
| `/people/faculty` | SSR | DB, filter by research area or center |
| `/people/staff` | SSR | DB |
| `/people/executive` | SSR | DB (from admin positions) or static data |
| `/people/former` | prerender | static data |
| `/people/[code]` | SSR | DB: profile, education, centers, Scopus metrics and publications, CV link. Lower-case in URL (`/people/nr`); `/people/NR` 301s to lower case. |
| `/research-centers`, `/research-centers/[slug]` | SSR | registry and per-center `.astro` pages (git); member cards from the `person` table |
| `/curriculum` | SSR | program cards (registry) |
| `/curriculum/[program]/[...rest]` | SSR | `[<year>/][<section>]`: version and sub-page component from the registry (no year = current version, no section = at a glance); course components read the `course` table |
| `/courses` | SSR | course search across all programs (`course` table plus every `courses.ts`) |
| `/courses/[id]` | SSR | one course from the `course` table, plus the programs, versions and groups that use it |
| `/about`, `/service`, `/contact` | prerender | static |
| `/media/[hash].[ext]` | SSR endpoint | image or attachment from the `file` table, immutable cache |
| `/people/[code]/cv.pdf` | SSR endpoint | the person's current CV from the `file` table; stable URL, `ETag` = hash |
| `/api/admin/sync/[job]`, `/api/admin/runs[/id]` | SSR endpoint, bearer token | start a sync (forwarded to the worker), read run results (§6) |
| `/sitemap.xml`, `/robots.txt` | SSR endpoint | DB and static list |

**Media URLs:** images and attachments are content-addressed (`/media/<hash>.webp`). The URL changes whenever the file changes, so `Cache-Control: public, max-age=31536000, immutable` is safe, and the route accepts only a well-formed hash (no paths). CVs need a link people can share, so they use the stable `/people/nr/cv.pdf`, served with `ETag: <hash>` and `Cache-Control: no-cache` (browsers revalidate and get `304` until the CV changes), plus `Content-Disposition: inline; filename="NR-CV.pdf"`.

**Redirects from the old site (301, via middleware and `legacy_redirect`):**

- `/people/faculty/[wpId]` → `/people/[code]` (map built once from the WP export: wpId to ieCode)
- `/research_centers/...` → `/research-centers` (WordPress has no published centers today, so no per-id map is needed)
- `/announcements/[wpId]` → `/announcements/[newId]` via `legacy_wp_id` (kept from the initial import into ERPNext), otherwise `/announcements`
- `/curriculum/undergrad_th` etc. → new program codes (static map in the registry)
- old curriculum PDF paths (`/files/undergrad_th/*.pdf`, ...) → the new `/files/curriculum/*` files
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
- **Curriculum pages are the priority for the revamp** (the old ones were called too plain). Sub-pages and content are in §5.4. The design pieces below are a toolkit that each program's pages compose freely, not a fixed template: program hero, key-fact stats, credit-structure bar, study-plan grid (years × terms, course chips coloured by category), course list with expandable rows, facility cards, the related faculty from the DB, and the related research centers from the registry.
- Component inventory: Navbar (desktop and mobile, started), Footer, Hero/Carousel, NewsCard, FBPostCard, PersonCard, PersonProfile, MetricTiles, PublicationList, ResearchCenterCard, ProgramCard, ProgramHero, ProgramSubNav, CreditStructure, CourseList, CourseChip, StudyPlanGrid, FacilityCard, Breadcrumbs, LanguageSwitcher (exists), Pagination, EmptyState.
- Requirements: mobile first, WCAG AA contrast, `prefers-reduced-motion`, Lighthouse ≥ 90.
- SEO: `<html lang>` per locale, per-page title and description in both languages, `hreflang` alternates (absolute URLs, so configure `site` in `astro.config.mjs`), OG images, JSON-LD (`CollegeOrUniversity`, `Person`).

---

## 10. Project layout

```
src/
  pages/                 thin route files (th at root, en/ mirror), plus media/ and api/ (incl. api/admin/)
  components/
    site/                shared page components (PageHome, PageAbout, PageCurriculum, ...)
    locale/              Bi.astro
    layouts/, navbar/, cards/, people/, news/, ...
  data/                  static bilingual data (.ts): former faculty, contact, programs, facilities, ...
  curriculum/            registry.ts, types.ts, and <program>/<year>/: courses.ts + that version's .astro sub-pages (§5.4)
  research-centers/      registry.ts (names, members by person code) and one folder of .astro pages per center (§5.5)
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
      mis.ts             CMU MIS TQF client: course-template, academic year/term helper
    jobs/
      index.ts           registry
      erp-people.ts, erp-announcements.ts, erp-scopus.ts,
      facebook-feed.ts, mis-courses.ts, media-gc.ts
    contracts/           zod schemas = ERPNext ↔ website contract
scripts/
  fb-tokens.ts
  capture/               one-off: WordPress + old Scopus JSON → mock/fixtures/erp (new contract),
                         Facebook pages → mock/fixtures/facebook, MIS → mock/fixtures/mis
mock/                    mock upstream server (§5.6), not shipped
  server.ts, scenarios.ts
  fixtures/erp/, fixtures/facebook/, fixtures/mis/
  check-curriculum.ts    course ids in courses.ts, ids used in pages, registry components (run in CI)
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
- There is no admin UI and no user login. `/api/admin/*` checks a bearer token (§6).
- Backups: nightly `sqlite3 data/site.sqlite ".backup ..."` (cron on the host, or a tiny job in the worker). Files are in the DB, so one backup covers everything. The DB is a cache and can be rebuilt with `pnpm sync all`.
- Secrets in `.env` next to the compose file, never in the image: `ERP_URL`, `ERP_API_KEY`, `ERP_API_SECRET`, `FB_PAGES` with each page's `FB_PAGE_<KEY>_ID` / `_TOKEN`, `ADMIN_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `DB_FILE_NAME`.
- Release: build and push the image (locally or CI) → on the VM `docker compose pull && docker compose up -d`.

---

## 12. Phases

| # | Phase | Output | Depends on |
| --- | --- | --- | --- |
| 0 ✅ | **Contract and mock**: zod schemas from [`erpnext_api.md`](erpnext_api.md), Graph and MIS contracts; capture scripts; mock server with scenarios | `worker/contracts`, `mock/` serving all sources from committed fixtures | |
| 1 ✅ | **Foundation**: schema and migrations, DB client (WAL), worker runner (registry, lock, sync_run, files) and CLI (`pnpm sync`); cron and internal HTTP later | `pnpm sync all` works against the mock, every scenario behaves as §6 says | 0 |
| 2 ▶ | **Design** (next; see "Phase 2 plan" below): theme, layout shell, navbar/footer, core components on mock data, one full page wired to SQLite. Bilingual helpers done (`t()`, `<Bi>`) | Style guide page `/dev/styleguide`, one real page | 1 |
| 3 | **Static pages**: about, service, contact, former faculty | Prerendered pages | 2 |
| 3a | **Curriculum scaffolding**: registry, types, `courses.ts` per program (ids and groups from each PDF), `check:curriculum`, facilities data | Registry and `courses.ts` files that pass `check:curriculum` | 0 |
| 3b ✅ | **MIS courses job**: contract, client, `mis.courses`, `course` table (built in phase 1; reads the placeholder IEL 2571 list until 3a) | Details for every referenced course in SQLite | 1, 3a |
| 3c | **Curriculum pages**: toolkit components, then each program's sub-pages (one program at a time, reviewed by its director), `/courses`, `/courses/[id]` | Full curriculum section on live MIS data | 2, 3a, 3b |
| 4 | **Dynamic pages**: home, announcements, people lists, `/people/[code]`, executives; `/media` and CV routes. Research-center pages are static, alongside phase 3 | All SSR pages on mock data | 1, 2 |
| 5 ✅ | **Facebook job** with media download and de-duplication (built in phase 1; home page display is in phase 4) | Live FB posts on home | 1 |
| 6 | **ERPNext endpoint live**: point `ERP_URL` at ERPNext; initial import of the converted fixtures into ERPNext; cron, internal HTTP, admin API, Telegram alerts, "Sync website" button in ERPNext | Live data | ERPNext endpoint |
| 7 | **Scopus via ERPNext** | Metrics and publications on profiles | ERPNext Scopus module |
| 8 | **SEO and launch prep**: sitemap, hreflang, OG, JSON-LD, legacy redirects, 404/500 | | 4 |
| 9 | **Cutover**: staging subdomain, content parity check against the old site, point the VM nginx at the new container port, keep the old container ready for rollback for 2 weeks | | all |

Phase 7 can come after launch. Until it does, profiles show Scopus data from the fixtures, or hide the section.

### Phase 2 plan (design), written 2026-12-11

Design **in code**, not in a separate mockup tool: daisyUI themes and Tailwind make trying a look in the browser cheap, and nothing is designed twice. Design against **real mock data** (`pnpm mock`, then `pnpm sync all`): 48 people with photos, 17 announcements, 125 Facebook posts, 243 courses. That shows the hard cases early: long Thai names, missing English names, people without photos, long course descriptions.

Steps:

1. **Theme**: colours (CMU / Engineering), Thai-friendly font (IBM Plex Sans Thai, Noto Sans Thai or Anuphan), type scale, spacing, line heights tuned for Thai. One custom daisyUI theme (dark mode optional, decide later).
2. **Layout shell**: `BaseLayout`, navbar (desktop and mobile), footer, page container, breadcrumbs, language switcher; works in `th` and `/en`; `<html lang>`, title and description per page.
3. **Web reads SQLite**: the read-only `db` in pages (`src/db/client.ts`), the `/media/<hash>.<ext>` route (immutable cache headers) and the CV route. First time the web side uses the database, so prove it here.
4. **`/dev/styleguide`** (not in production builds): colours, type, buttons, and core components rendered from the database: PersonCard, NewsCard, FBPostCard, Breadcrumbs, Pagination, EmptyState. Curriculum toolkit pieces too (CreditStructure bar, StudyPlanGrid, CourseChip, CourseList), using the placeholder IEL 2571 course list, because curriculum is the priority for the redesign.
5. **One complete page** to validate the look and the data path together: `/people` (faculty list with research-area filter) or the home page.

Then phase 4 (dynamic pages) and 3a/3c (curriculum) build on these components.

Waiting on the owner before step 1 (see §14, questions 6, 15, 16, 17):

- Brand guideline (colours, logo use) and department logo files, ideally SVG.
- 2 or 3 reference university or department sites whose look is liked, and what to avoid from the old site besides the plain curriculum pages.
- Navigation: keep the old top menu, or a fresh outline? Offer: draft one from the routes in §8 for review.
- Review format: working pages in the dev server (proposed), or a static visual mockup first to approve the direction.

---

## 13. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| ERPNext endpoint slips or changes shape | Mock server on the agreed contract; versioned envelope; zod fails the run and old data keeps serving |
| FB token expires or app review changes | Token health in `sync_run`; home page degrades to announcements only |
| SQLite write contention | Single writer (worker), WAL, `busy_timeout`, `BEGIN IMMEDIATE`, no network calls inside a transaction |
| DB grows from file BLOBs | FB image retention, weekly `media.gc` with `incremental_vacuum`, download size limit |
| Person code reused in future | Codes are unique now. If a code is ever reused, `legacy_redirect` and a `former` flag handle it. Confirm the policy with the department. |
| Private CVs exposed | The endpoint returns only CVs marked public; the worker clears `cv_hash` when a CV is no longer returned, so the CV route returns 404 at once and `media.gc` deletes the bytes |
| MIS API down, slow, or changes shape (no SLA, no versioning) | Per-course failures keep the last stored row; zod fails the run on shape changes; the site never calls MIS during a request |
| Transcription errors from the PDF (credit sums are not checked automatically) | Each director reviews their program's pages against the PDF before launch; `check:curriculum` catches bad or unlisted course ids |
| A page uses a course id missing from `courses.ts` (never synced) | `check:curriculum` fails in CI; the page shows "details pending" meanwhile |
| A `courses.ts` references a course that MIS doesn't know or has closed Recorded in the run stats after each sync; the page shows the id with "details pending" |
| SEO loss on URL change | Full 301 map from the WP export, sitemap submitted at cutover |
| Path traversal on `/media` | Not possible: files are looked up by hash in the DB, and the route rejects anything that isn't a well-formed hash |

---

## 14. Open questions

1. ~~ERPNext people resource~~: decided, one `people` resource with `type` ([`erpnext_api.md`](erpnext_api.md) §3).
2. ~~Announcement shape~~: decided, `news`/`permanent`, attachments, expiry, bilingual body ([`erpnext_api.md`](erpnext_api.md) §6); one `/announcements` page with two tabs.
3. Scopus in ERPNext: will it still include **SciVal metrics** (FWCI etc.) or only Scopus search data? Publications become a curated list (Scopus plus manual entries with different fields); the contract is pending ([`erpnext_api.md`](erpnext_api.md) §7).
4. ~~Admin auth~~: decided, no user accounts; a bearer-token admin API called from ERPNext (§6). The VM reaches `api.telegram.org` (confirmed 2026-12-11).
5. ~~Executives~~: derived from `positions` with `kind: admin` in ERPNext; fixed key list in [`erpnext_api.md`](erpnext_api.md) §2 (from the old hard-coded page). Old "Thai" bachelor's = `bachelor-ie`, "International" = `bachelor-iel` (confirmed).
6. Existing CMU / Engineering brand guideline (colours, logo usage) for the redesign?
7. ~~Curriculum content format~~: decided, per-program `.astro` pages plus a `courses.ts` per program; no shared schema (§5.4).
8. Other future sources to keep in mind: events/calendar, student awards, theses, job postings?
9. MIS API: can we get a bulk endpoint (by faculty or by curriculum), and is there a rate limit to respect? Does MIS (TQF) also expose the **curriculum structure and study plans** (มคอ.2)? If so, the `courses.ts` lists could be generated from it.
10. MIS term: use the current term's template, or always term 1 of the current academic year? (Descriptions can differ between years.)
11. ~~Which curriculum versions get full pages~~: decided, all of them, permanently (§5.4). Still needed: the version years of each program.
12. Who owns the facilities, careers and admission content, and how often does it change (stay in git, or move to ERPNext later)?
13. **Code `TY` is used twice in WordPress**: lecturer Tanyanuparb Anantana and staff member Thunyaluk Kitiviriyachai. Codes must be unique in ERPNext; the fixtures give the staff member the placeholder `TYS` until the real code is chosen. The lecturer's fixture photo was lost (both were saved as `ty.jpg`) and comes back on the next `capture:erp` (WordPress was down, HTTP 502, on 2026-12-11).
14. Facebook token expiry warnings (`debug_token`) arrive with the Telegram alerts in phase 6; until then an expired token shows as a failed `facebook.feed` run.
15. **Design references**: 2 or 3 sites whose look is liked, and what to avoid from the old site (phase 2).
16. **Navigation**: keep the old site's top menu structure, or a fresh outline drafted from §8 (phase 2)?
17. **Design review format**: working pages in the dev server, or a static mockup first (phase 2)?
