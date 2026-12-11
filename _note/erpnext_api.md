# ERPNext → Website API contract

Status: draft v1. Last updated 2026-12-11 (field changes after checking the real WordPress data: `has_doctorate`, `post_nominal`, `degree_short`; research centers removed: they are static pages in the website).

This is the data the IE website reads from ERPNext. It is written for whoever implements the endpoints in the Frappe app (`ie_web`). The website validates every response against zod schemas in `src/worker/contracts/`; those schemas are the executable form of this document, and can be exported as JSON Schema for tests on the Frappe side. If the two disagree, fix one of them in the same change.

The endpoints exist **only for this website**. They do not mirror the old WordPress shapes.

---

## 1. General rules

### 1.1 Endpoints and auth

```
GET {ERP_URL}/api/method/ie_web.api.v1.<resource>
Authorization: token <api_key>:<api_secret>
```

- One whitelisted method per resource (§3, §6, §7): `people`, `announcements`, `scopus`.
- A dedicated **read-only API user**. The same header is used to download private files (CVs).
- The version is in the module path (`v1`). A breaking change ships as `v2` next to `v1`; the website moves over, then `v1` is removed. Adding an optional field is not breaking.

### 1.2 Envelope

Frappe wraps a whitelisted method's return value in `{"message": ...}`. The return value itself is:

```json
{
  "version": 1,
  "generated_at": "2026-12-11T10:00:00+07:00",
  "data": [ ... ]
}
```

The website refuses a `version` it does not know.

### 1.3 Full snapshot

- Every call returns **everything that should be on the website** for that resource. A record missing from `data` is removed from the site (or hidden), so there is no separate "deleted" event.
- **ERPNext decides visibility**: hidden people, unpublished or expired announcements, and CVs not marked public are simply left out.
- An **empty `data` list is treated as an error** by the website (it keeps its current data), except where noted. If a resource can legitimately be empty, say so here first.

### 1.4 Value conventions

| Kind | Rule |
| --- | --- |
| Bilingual text | `{ "th": string, "en": string \| null }`. Thai is required. A missing English text is `null`, never `""`. |
| Bilingual HTML | Same, with HTML strings. Allowed: paragraphs, headings h2–h4, lists, links, bold/italic, tables, images. The website sanitises it anyway. |
| Dates and times | ISO 8601 **with offset**, e.g. `2026-12-01T10:00:00+07:00`. (Frappe stores naive datetimes: add the system time zone.) Date-only values are `YYYY-MM-DD`. |
| Years | Gregorian (CE) integers. The website shows Buddhist years. |
| Fixed choices | Stable lower-case keys (`"assistant_professor"`), never display text. The website owns the labels. |
| Order | `order`: integer, ascending. Ties are broken by name or date. |
| Empty lists | `[]`, never `null`. |
| Optional values | `null`, never omitted. |
| Strings | Trimmed. No whitespace-only strings. |
| Ids | Stable for the life of the record (the Frappe `name`, or a code). |
| `modified` | The record's last change, ISO 8601 with offset. |

### 1.5 File object

```json
{
  "url": "https://erp.example/files/nr-photo.jpg",
  "hash": "9f2c...e1",
  "size": 183422,
  "mime": "image/jpeg"
}
```

- `url` is absolute. Private files (`/private/files/...`) are fine: the website downloads them with the API token.
- `hash` is Frappe's `File.content_hash`. The website downloads again only when it changes.
- Images: JPEG, PNG or WebP, at most 10 MB. CVs and attachments: PDF, at most 10 MB.
- A file field with no file is `null`.

### 1.6 Triggers

There are **no webhooks**. The website syncs:

- on a schedule (a safety net, every few hours; Scopus daily), and
- when the admin presses **"Sync website"** in ERPNext after editing (§9).

So the endpoints only need to answer `GET` requests. They should respond in a few seconds; the website times out after 30 s.

---

## 2. Shared keys

**Academic rank** (`rank`):

`lecturer`, `assistant_professor`, `associate_professor`, `professor`, `professor_emeritus`, `professor_practice`. `null` for staff.

**Position kind** (`positions[].kind`):

| Key | Meaning |
| --- | --- |
| `admin` | An administrative role (head of department, deputy head, program chair, ...). Used to build the executives page. |
| `job` | A job title (mostly staff, e.g. "Academic officer"). |

**Admin position keys** (`positions[].key` when `kind` is `admin`). A fixed list; the website owns the titles, grouping and order on the executives page, so `title` is optional for these. Taken from the old executives page (`_previous/pages/people/executive/index.tsx`, where the list was hard-coded):

| Key | Group | Title (en) | Old key |
| --- | --- | --- | --- |
| `dept-head` | Department | Head of Department | `HEAD_DEPT` |
| `dept-vice-head` | Department | Vice Head of Department | `VICE_HEAD_DEPT` |
| `dept-assistant-head` | Department | Assistant Head of Department | `ASSIST_HEAD_DEPT` |
| `chair-phd-ie` | Program | Director of the Ph.D. Program | `HEAD_PHD` |
| `chair-master-ie` | Program | Director of the Master's Program (IE) | `HEAD_MASTER_IE` |
| `chair-master-logistics` | Program | Director of the Master's Program (Logistics) | `HEAD_MASTER_LOGISTIC` |
| `chair-master-im` | Program | Director of the Master's Program (IM) | `HEAD_MASTER_IM` |
| `chair-bachelor-ie` | Program | Director of the Bachelor's Program (IE) | `HEAD_IE_THAI`, `HEAD_IE_THAI_2` |
| `chair-bachelor-iel` | Program | Director of the Bachelor's Program (IEL) | `HEAD_IE_INTER` |

- **A key can be held by more than one person** (the old page had two Thai-program directors, `HEAD_IE_THAI` and `HEAD_IE_THAI_2`). The website lists all holders, by `order`.
- `chair-<program>` keys use the curriculum program codes, so each program's page can show its director automatically.
- A new program adds a `chair-<program>` key here and in the website's label table.

**Announcement kind**: see §6.

---

## 3. `people`

`GET .../ie_web.api.v1.people`

Faculty and staff in one list, about 100 records. Only people shown on the website.

```json
{
  "code": "NR",
  "type": "faculty",
  "order": 12,
  "rank": "assistant_professor",
  "has_doctorate": true,
  "post_nominal": "Ph.D.",
  "honorific": null,
  "first_name": { "th": "นิรันดร์", "en": "Nirand" },
  "last_name": { "th": "พิสุทธอานนท์", "en": "Pisutha-Arnond" },
  "emails": ["nirand.p@example.ac.th"],
  "phones": [
    { "number": "053-94-4xxx", "label": { "th": "สำนักงาน", "en": "Office" } }
  ],
  "positions": [
    {
      "kind": "admin",
      "key": "dept-head",
      "title": { "th": "หัวหน้าภาควิชา", "en": "Head of Department" },
      "order": 1
    }
  ],
  "education": [
    {
      "degree": { "th": "ปรัชญาดุษฎีบัณฑิต", "en": "Doctor of Philosophy" },
      "degree_short": { "th": "ปร.ด.", "en": "Ph.D." },
      "field": { "th": "…", "en": "Materials Science and Engineering" },
      "institution": { "th": "…", "en": "University of Michigan" },
      "year": 2013
    }
  ],
  "links": {
    "scholar": "https://scholar.google.com/citations?user=…",
    "researchgate": null,
    "linkedin": null,
    "homepage": null,
    "orcid": "0000-0001-6101-3217"
  },
  "research_areas": [
    { "key": "optimization", "name": { "th": "การหาค่าที่เหมาะสมที่สุด", "en": "Optimization" } },
    { "key": "data-analytics", "name": { "th": "การวิเคราะห์ข้อมูล", "en": "Data Analytics" } }
  ],
  "photo": { "url": "…", "hash": "…", "size": 183422, "mime": "image/jpeg" },
  "cv": null,
  "modified": "2026-12-01T10:00:00+07:00"
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `code` | string, 2–4 upper-case letters | Unique across faculty and staff. Used in URLs (lower-cased). |
| `type` | `"faculty"` \| `"staff"` | |
| `order` | integer | Display order within its type. |
| `rank` | rank key \| null | Faculty only. |
| `has_doctorate` | boolean | Any doctorate (Ph.D., D.Eng., ...). The Thai prefix "ดร." is derived from it. |
| `post_nominal` | string \| null | Shown after the English name: `"Ph.D."`, `"D.Eng."`, `"M.Eng."`. With a trailing dot. |
| `honorific` | bilingual \| null | Staff: นาย / นาง / นางสาว, Mr / Mrs / Ms. Faculty: `null` (rank is used). |
| `first_name`, `last_name` | bilingual | English required in practice; `null` only if truly unknown. |
| `emails` | string[] | |
| `phones` | `{ number, label: bilingual \| null }[]` | |
| `positions` | `{ kind, key, title: bilingual \| null, order }[]` | `admin`: `key` from the fixed list in §2, `title` optional. `job`: `key` is a free stable slug, `title` required. |
| `education` | `{ degree: bilingual; degree_short: bilingual \| null; field: bilingual \| null; institution: bilingual; year: int \| null }[]` | Highest degree first. `degree` is the full name ("Doctor of Philosophy"), `degree_short` the abbreviation ("Ph.D."). `year` is **CE**: some old WordPress entries hold Buddhist years in this field (e.g. 2548) and must be converted on import. |
| `links` | object, every key present, each `string \| null` | `orcid` is the bare id, no brackets or URL. |
| `research_areas` | tag[] (§5) | The person's research areas. Order doesn't matter: the website sorts by English name. |
| `photo` | file \| null | Portrait, ideally 4:5, at least 800 px wide. |
| `cv` | file \| null | **Only when the person has marked it public.** |
| `modified` | datetime | |

---

## 4. Research centers (not in this API)

Research centers change rarely and each wants its own presentation, so they are **static pages in the website's git repository**, like the curriculum. Their members are listed there by person `code`; nothing about research centers is read from ERPNext.

---

## 5. Tags (research areas, announcement types)

There is no separate lookup resource. A tag travels **inside the record that uses it**: research areas in each person (`research_areas`), announcement types in each announcement (`types`).

```json
{ "key": "optimization", "name": { "th": "…", "en": "Optimization" } }
```

- In ERPNext each tag list is its own doctype (e.g. *IE Research Area*, *IE Announcement Type*), linked from the person or announcement, so one key always has one name. The website rejects a payload where the same key comes with two different names, or a record lists a key twice.
- The website builds its lists from what it receives: a tag nobody uses doesn't appear.
- No `order` field: the website sorts tags by English name (Thai if there is no English name).
- Keys are stable slugs. Renaming a key is a breaking change for any URL or filter that uses it; change the `name` instead.

---

## 6. `announcements`

`GET .../ie_web.api.v1.announcements?news_since=2024-12-11`

There are two kinds:

| `kind` | Meaning | Lifetime |
| --- | --- | --- |
| `news` | Time-bound: events, admission rounds, calls, results | Returned only if `published_at >= news_since` and not expired |
| `permanent` | Standing content: departmental policies, regulations, standard forms and procedures | Always returned while published; never aged out |

**Query parameter:**

- `news_since` (`YYYY-MM-DD`, required): the website computes it from its `ANNOUNCEMENT_NEWS_MAX_AGE_MONTHS` setting. ERPNext returns every published `permanent` item plus the `news` items published on or after this date. The age policy is the website's; ERPNext only applies it.

**ERPNext leaves out:** drafts, items scheduled in the future (`published_at` later than now), and `news` whose `expires_at` has passed.

```json
{
  "id": "ANN-2026-00123",
  "legacy_wp_id": null,
  "kind": "news",
  "title": { "th": "…", "en": null },
  "body": { "th": "<p>…</p>", "en": null },
  "summary": { "th": "…", "en": null },
  "cover": { "url": "…", "hash": "…", "size": 0, "mime": "image/jpeg" },
  "types": [{ "key": "undergraduate", "name": { "th": "ปริญญาตรี", "en": "Undergraduate" } }],
  "published_at": "2026-12-01T09:00:00+07:00",
  "expires_at": "2027-01-15T23:59:59+07:00",
  "pinned": false,
  "order": null,
  "attachments": [
    {
      "file": { "url": "…", "hash": "…", "size": 0, "mime": "application/pdf" },
      "label": { "th": "ประกาศฉบับเต็ม", "en": "Full announcement" }
    }
  ],
  "modified": "2026-12-02T14:30:00+07:00"
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Frappe `name`. Used in URLs (`/announcements/<id>`). |
| `legacy_wp_id` | integer \| null | WordPress id, kept from the initial import, so old URLs can redirect. `null` for new items. |
| `kind` | `"news"` \| `"permanent"` | |
| `title` | bilingual | |
| `body` | bilingual HTML | Images inside the body may point to ERPNext files; the website downloads them and rewrites the links. |
| `summary` | bilingual \| null | Plain text for cards. If `null`, the website makes one from the body. |
| `cover` | file \| null | Ideally 16:9, at least 1200 px wide. |
| `types` | tag[] (§5) | Order doesn't matter: the website sorts by English name. |
| `published_at` | datetime | |
| `expires_at` | datetime \| null | `news` only; always `null` for `permanent`. |
| `pinned` | boolean | `news` only: kept at the top of lists until unpinned or expired. |
| `order` | integer \| null | `permanent` only: order within the permanent list. `null` for `news`. |
| `attachments` | `{ file, label: bilingual \| null }[]` | PDFs and images. |
| `modified` | datetime | For `permanent`, shown as "last revised". |

`data` may be empty (no announcements at all) without being treated as an error.

---

## 7. `scopus`

> **Pending redesign.** ERPNext will hold a **curated publication list** per person, fed from Scopus and also entered by hand. Hand-entered items (books, book chapters, Thai journals, conference papers not in Scopus, patents, ...) will not have Scopus fields such as `eid` or `cited_by`. The likely direction (to settle once the ERPNext side is designed):
>
> - Split this resource in two: **`research_profiles`** (per person: `scopus_id`, `orcid`, metrics) and **`publications`** (the curated list).
> - Each publication gets an **ERPNext id** (not the Scopus `eid`) and `source: "scopus" | "manual"`, a common core (`type`, `title`, `authors` as text, `venue`, `year`, optional `date`, `doi`, `url`), and optional source-specific fields (`scopus.eid`, `scopus.cited_by`; manual extras such as `publisher`, `isbn`, `pages`).
> - ERPNext merges a Scopus record with a hand-entered duplicate; the website does not de-duplicate.
>
> Until then the mock serves the shape below, and the website's publication table is built for the common core, with Scopus fields optional.

`GET .../ie_web.api.v1.scopus`

One entry per faculty member with a Scopus profile. ERPNext calls the Scopus (and SciVal) APIs on its own schedule; the website syncs this daily.

```json
{
  "code": "NR",
  "scopus_id": "36477610600",
  "orcid": "0000-0001-6101-3217",
  "fetched_at": "2026-12-10T03:00:00+07:00",
  "metrics": {
    "from_year": 2021,
    "to_year": 2026,
    "scholarly_output": 12,
    "citations": 85,
    "h_index": 6,
    "fwci": 0.84,
    "citations_per_pub": 7.1
  },
  "publications": [
    {
      "eid": "2-s2.0-105051923302",
      "title": "Teaching–learning and work-based learning conditions in …",
      "venue": "Heliyon",
      "cover_date": "2026-10-01",
      "cited_by": 0,
      "doi": null,
      "type": "article"
    }
  ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `code` | string | Must match a `people[].code`. |
| `scopus_id` | string (digits) | |
| `orcid` | string \| null | Bare id. |
| `fetched_at` | datetime | When ERPNext last refreshed it from Scopus. |
| `metrics` | object \| null | `null` if SciVal metrics are unavailable. Numbers are numbers, not strings. |
| `publications` | object[] | Newest first. A co-authored paper appears under each author with the same `eid`; the website stores it once. |
| `publications[].cover_date` | date | |
| `publications[].cited_by` | integer | |
| `publications[].doi` | string \| null | |
| `publications[].type` | string \| null | Scopus subtype, lower-case (`article`, `conference-paper`, `review`, ...). |

The website builds the Scopus link from `eid`.

---

## 8. Not in this API

- **Facebook posts**: fetched by the website directly from the Graph API.
- **Course details**: fetched by the website from the CMU MIS TQF API.
- **Curriculum, research centers, former faculty, contact, static pages**: in the website's git repository.

---

## 9. "Sync website" button (ERPNext → website)

The one call in the other direction: ERPNext asks the website to sync now. Nothing fires automatically; the admin presses the button after editing.

**Website side** (already part of the website):

```
POST {website_url}/api/admin/sync/<job>       → 202 { "run_id": 123, "job": "erp" }
GET  {website_url}/api/admin/runs/<run_id>    → { "run_id", "job", "status": "running"|"ok"|"partial"|"failed",
                                                   "started_at", "finished_at", "stats", "error" }
Authorization: Bearer <admin token>
```

`<job>` is `erp` (all ERPNext resources, the usual choice), or one of `erp.people`, `erp.announcements`, `erp.scopus`. A run already in progress returns its `run_id` instead of starting another.

**ERPNext side** (to build in `ie_web`):

- **`IE Website Settings`** (single doctype): `website_url`, `admin_token` (Password field), and read-only `last_sync_status` / `last_sync_at`.
- Whitelisted methods `ie_web.sync.trigger(job="erp")` and `ie_web.sync.status(run_id)` that call the website **from the server**. The token never reaches the browser.
- A **"Sync website"** button on the workspace and on the list views of the doctypes the website uses. It calls `trigger`, then polls `status` every 2 s and shows "Syncing…" → "Done: 2 changed" or the error.
- The website also confirms every manual sync on Telegram.

## 10. Development without ERPNext

Until the endpoints exist, the website runs against a mock server (`pnpm mock`) that serves these exact paths from fixture files in `mock/fixtures/erp/`. The fixtures are generated once from the old WordPress site and the old Scopus JSON, converted into this shape. The same JSON can serve as the **initial import into ERPNext**.

Mock scenarios (`POST /_mock/scenario`): `ok`, `empty`, `error500`, `timeout`, `bad-shape`, `v2` (one person removed, one photo replaced, one announcement edited and one withdrawn). See `mock/README.md`.

The schema for testing on the Frappe side is generated from the zod contract: `pnpm contracts:schema` → [`erpnext_api.schema.json`](erpnext_api.schema.json).

---

## 11. Open questions

1. SciVal metrics (FWCI): available from ERPNext's Scopus integration, or Scopus search data only?
2. ~~Admin position keys~~: confirmed, old "Thai" bachelor's = `bachelor-ie`, "International" = `bachelor-iel` (§2).
3. ~~Permanent announcements~~: decided, one `/announcements` page with two tabs (news, permanent). No API change.
4. Publications: curated list from Scopus plus manual entries (§7, pending).
