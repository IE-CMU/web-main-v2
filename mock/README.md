# Mock upstream

A local stand-in for the three upstreams the worker reads, on the same paths as the real services. Phase 0 of `_note/migration_plan.md` (§5.6). Not shipped in the Docker image.

```sh
pnpm mock         # http://localhost:4500 (MOCK_PORT to change)
pnpm mock:smoke   # checks every endpoint against the contracts, and every scenario
```

Point the website at it:

```
ERP_URL=http://localhost:4500/erp
FB_GRAPH_URL=http://localhost:4500/graph
MIS_URL=http://localhost:4500/mis
```

## Endpoints

| Upstream | Path | Notes |
| --- | --- | --- |
| ERPNext | `GET /erp/api/method/ie_web.api.v1.<resource>` | `people`, `taxonomies`, `announcements` (needs `news_since=YYYY-MM-DD`), `scopus`. Needs `Authorization: token <key>:<secret>` (any value). |
| | `GET /erp/files/...` | Public files (photos, announcement images). |
| | `GET /erp/private/files/...` | CVs; needs the token header, like ERPNext private files. |
| Facebook | `GET /graph/v25.0/<pageId>/feed` | Needs `access_token` (any value). Picture URLs get a new query string on every request, like the real CDN. |
| | `GET /graph/v25.0/debug_token` | Token expiry, for the expiry warning. |
| | `GET /graph/cdn/...` | Pictures. |
| MIS | `GET /mis/tqf/v1/course-template?courseid=&academicyear=&academicterm=` | All three parameters required (else 404). Unknown course → `[]`. Answers for whichever term is asked. |

## Scenarios

```sh
curl -X POST localhost:4500/_mock/scenario -H 'content-type: application/json' -d '{"source":"erp","mode":"v2"}'
curl -X POST localhost:4500/_mock/scenario -H 'content-type: application/json' -d '{"source":"erp","mode":"error500","resource":"scopus"}'
curl localhost:4500/_mock/scenario          # current state
curl -X POST localhost:4500/_mock/reset     # everything back to ok
curl -X POST localhost:4500/_mock/reload    # re-read the fixtures from disk
```

| Mode | Sources | What happens | The worker should |
| --- | --- | --- | --- |
| `ok` | all | Fixtures as captured | Sync |
| `empty` | all | Empty list | Keep the current data, fail the run (except announcements, which may be empty) |
| `error500` | all | HTTP 500 | Retry, then fail and keep the current data |
| `timeout` | all | No answer for 120 s | Time out (30 s), same as above |
| `bad-shape` | all | One record breaks the contract | Refuse the payload, fail, keep the current data |
| `v2` | erp, facebook | ERPNext: one person removed, one photo replaced, a phone number and a news title edited, one news item withdrawn, Scopus citations up. Facebook: the top page deleted its newest post. | Apply the diff, drop removed rows, download only the changed photo, leave the old file to `media.gc` |
| `fb-token-expired` | facebook | Graph error code 190 | Fail with a clear message, Telegram alert |
| `fb-token-expiring` | facebook | `debug_token` says 3 days left | Telegram warning |
| `mis-partial` | mis | Every 7th course → 500; the next one only exists in an older year | Mark the run `partial`, keep old rows for the failures, fall back to the older year |

`erp` scenarios can be limited to one resource with `"resource"`.

## Fixtures

Committed under `fixtures/`, captured once from the real sources. Re-capture with:

| Command | Source | Writes |
| --- | --- | --- |
| `pnpm capture:facebook` | The five pages in `.env` (`FB_PAGES`, `FB_PAGE_<KEY>_ID/_TOKEN`) | `fixtures/facebook/` (latest 25 posts per page and their pictures, plus one synthetic re-upload for the image-hash de-duplication) |
| `pnpm capture:erp` | Old WordPress GraphQL, `_previous/src/scopus/output`, the old executives page, and `fixtures/facebook` | `fixtures/erp/` in the new contract; `fixtures/legacy/wp-people.json` (old WordPress id → person code) |
| `pnpm capture:mis -- --ids-from <csv>` | CMU MIS, sequential, 1.5 s apart | `fixtures/mis/<courseId>.json` (raw), `fixtures/mis/_index.json` |

Run `capture:facebook` before `capture:erp`. Notes on the ERPNext fixtures:

- WordPress has one announcement (an exam policy), kept as a `permanent` item. The 16 `news` items are made from real Facebook posts, so the text and pictures are realistic.
- Research centers are not in the API (static pages in the website).
- Research areas have no Thai names in WordPress; the English name is used for both.
- Downloads from the old host are paced and cached in `fixtures/erp/_sources.json`, because it answers HTTP 468 when hit too fast.
- The converted ERPNext JSON can serve as the initial import into ERPNext.
