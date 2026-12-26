# Engager: contract between server, page and agents

Engager is the prototype in `prototype/app` (page) and `prototype/mcp/engager.mjs` (agent tools), made real. **Parity is the goal: same screens, texts, motion, keys, rules and error sentences.** When this file is silent, the prototype decides. Nothing extra.

Server: Rust on mote (`mote docs`), one binary, PostgreSQL. Page: the prototype's own HTML, CSS and JavaScript, not React, because a rewrite could only lose parity.

## Data

One user owns everything they see. Every query is limited to the owner.

```sql
users(id bigint identity pk, subject text unique, email text, name text, rev bigint not null default 0, created timestamptz)
docs(owner bigint references users on delete cascade, kind text, id text, body jsonb, rev bigint, primary key(owner, kind, id))
gone(owner, kind, id, rev, primary key(owner, kind, id))   -- deleted documents, so open pages hear of it
files(id text pk, owner, name, ctype, bytes bigint, created) -- content in DATA_DIR/files/<id>
ai_keys(owner pk, provider, model, sealed bytea, hint text)  -- hint: last 4 characters
```

- `kind` is one of `targets lessons posts drafts guide`; the only guide id is `main`. Ids match `[A-Za-z0-9._-]{1,80}`.
- `body` is exactly the prototype's document (see `prototype/seed` and the field lists in `data.js`, `drafts.js`, `engager.mjs`).
- Named CHECK constraints hold what must be true: body is an object of at most 256 KB; targets `plat` x|linkedin, `status` todo|done|skipped, `day` YYYY-MM-DD; drafts `plat`, `status` draft|posted; posts `plat`, `kind` post|reply; lessons `kind` find|write; `url` and `replyUrl` empty, null or http(s).
- A target’s `text` holds the entire original post with its line breaks, or an empty string when unknown. `summary` is optional and says what the post says in one to three sentences. `why` says why the post is worth a reply. The page shows the old `why` as the summary when both `text` and `summary` are missing or blank. Old records need no migration.
- A target’s `reply` holds the chosen reply. When it is null, `draft` is chosen. After posting, `reply` records what was sent, with null still representing the AI draft. The page alone writes `mine`, a list of set-aside versions newest first. An old single string is accepted, and null and an empty array both mean no set-aside versions. A chosen or set-aside version that differs from the draft counts as a user edit, except when the difference comes only from Proofread. A set-aside version alone still does not count as feedback. PUT, PATCH, import and sync carry these fields as stored. A PATCH replaces the entire versions array.
- A target or draft can hold page-written `proof`, either null or `{"fixes":[{"at","was","now","kind","why"}],"kept":[["was","now"]],"at":"ISO time"}`. A fix’s `at` is a UTF-16 offset in the current chosen reply or draft text. Fix kinds are `spelling`, `grammar`, `punctuation` and `word_choice`. Up to 200 fixes and 200 kept pairs fit in one proof. Each string is at most 2,000 characters, and the 256 KB document limit still applies. An MCP write that changes the chosen wording clears the proof.
- A draft can have `ai` as `{"text","by","at"}`, the latest AI wording, author and ISO timestamp. It survives user typing. To see whether the words are still the AI’s, reverse active proof fixes and compare with `ai.text`. On an agent rewrite, `was.ai` holds the previous AI version or null for Undo. For an older, unedited agent draft, the previous version comes from `text`, `by` and `created`. A draft can also have `mine`, the user’s set-aside versions newest first. An agent replacing user wording puts it first, removes duplicates and keeps up to eight versions within 30,000 UTF-16 code units total.
- Draft feedback lives in `fb` as `{"post":[chips],"note":"the user's own words"}`. The page sets `learned:false` when feedback changes. Deleting a draft with AI wording sets `dropped` to an ISO timestamp and hides it on the page. Undo sets `dropped:null`. Its stored status remains `draft`. The page hard deletes a draft written by the user alone. PATCH, sync and import carry all these optional fields as stored. The words of a dropped draft are kept until `delete_draft` or account removal. It keeps its files while it can come back: for Undo, and from the Guide when it has a reason. Without a reason the page lets them go once Undo is over. With one, `save_lessons` removes them when it marks the draft as learned. An upload treats a dropped draft as closed.
- Every write runs in one transaction: `UPDATE users SET rev = rev + 1 ... RETURNING rev` first (this also puts a user's writes in order), then the document with that rev, then `notify`. A delete removes the row and writes `gone`; creating the same id again removes the `gone` row.
- `wording_versions` keeps wording for each owner, kind and document id, with a sequence, time, author (`ai`, `me` or `proofread`), optional agent name, text, and posted and set-aside flags. PostgreSQL records it with the document write for PUT, PATCH, import, MCP and posting. User typing updates the current unpublished user version. A different author starts a version when the wording changes. Proofread and undo record the wording on both sides of their change and break up typing versions. Migration 0007 does not rewrite the rows from migration 0006. It keeps the newest 64 ordinary versions, the first known AI version and every posted receipt. Deleting the document or user removes the history. Sync carries no history. The migration backfills surviving wording and leaves lost AI originals unknown.
- A new user gets a guide: x 15, linkedin 15, min 0, max 50000, all texts empty, by "me", updated today.

## HTTP for the page (session cookie; same-origin check on everything)

401 is always `{"error":"sign_in"}`. Errors also include a user-facing `message` except on the AI routes and on a Proofread conflict.

| Request | Answer |
|---|---|
| `GET /api/me` | `{"name","email","ai":null or {"provider","model","hint"}}` |
| `GET /api/sync?since=N` | `{"rev":R,"docs":[["targets","id",{body}],...],"gone":[["drafts","id"],...]}`. Read `users.rev` first, then rows with rev > N. since=0: everything (targets: the newest 1000 by day; posts: the newest 1000 by date), gone empty |
| `PUT /api/docs/{kind}/{id}` | body replaces; 200 `{"rev":N}` |
| `PATCH /api/docs/{kind}/{id}` | deep merge: objects merge, everything else replaces, null is stored as null. `proof` replaces in full. One SQL statement; 404 if the document is not there |
| `DELETE /api/docs/{kind}/{id}` | 200, also when it is already gone; the guide cannot be deleted (409) |
| `GET /api/events` | event stream; `data: <rev>` whenever this user's rev changed, and once at the start |
| `POST /api/files` | raw body, `content-type`, `x-file-name` (percent-encoded). image/*, video/*, application/pdf; 95 MiB per single request, 10 GiB per user including unfinished uploads. 200 `{"id","contentType","sizeBytes"}` |
| `POST /api/files/upload` | `{"name","type","size","draft"?}`. Returns a signed upload descriptor for up to 1 GiB. The browser sends files larger than 32 MiB in parts. An optional draft id lets the server attach the file when it finishes. |
| `GET /_blob/{id}` | owner only, ranges, `nosniff`, `content-security-policy: sandbox; default-src 'none'`, download for anything but raster images, SVG, video and pdf. SVG is served inline as an image under that policy |
| `DELETE /api/files/{id}` | 200 |
| `PUT /api/ai/key` | `{"provider":"anthropic|openai|openrouter|groq","key"}` validates the key against the provider catalog, selects a text chat model and stores the key sealed. `{"model"}` alone changes the model for the stored key after checking the same catalog. Both return `{"model","models":["id",...]}`. An initial save may also specify a model from the catalog. The key is never returned or logged. |
| `DELETE /api/ai/key`, `GET /api/ai/models` | GET returns `{"models":["id",...]}` for the stored key. Model lists contain up to 200 text chat IDs, newest first. The save response includes the selected model even when it would fall outside the newest 200. |
| `POST /api/ai` | `{"prompt"}` up to 100 KB; sends it to the user's provider and model, at most 8,000 output tokens, 90 s; 200 `{"text"}`. Hanging up stops the provider call. 20 a minute a user |
| `GET /api/connections`, `DELETE /api/connections/{id}` | agents allowed over OAuth: `[{"id","name","created","lastUsed"}]` |
| `POST /api/import` | `{"docs":[{"path":"targets/x","body":{}}]}` up to 16 MB, all or nothing, existing documents are kept, the guide replaces an untouched one; `{"added":N,"kept":N}` |
| `/auth/login` (`?next=` local path only), `/auth/callback`, `POST /auth/logout` | Microapps ID, OpenID Connect |
| `/healthz` | `ok`, no database |

A correction or undo uses one PATCH with the new wording, the complete proof object with a strictly later timestamp, and the request-only `proof_base` string. It is the exact stored wording the change was computed from, capped at 256 KB. For a target it is the selected reply, or the AI draft when `reply` is null. The text is compared under the write lock without trimming or normalization. The base is never stored, returned or logged. A changed base returns 409 `{"error":"proof_conflict"}` without a write. Repeating a proof PATCH whose wording and proof already match returns 200 with the saved revision and creates no history entry. Typing sends the full surviving proof with the same timestamp and no base, or `proof:null` when none remains. A PATCH without a base saves the wording even if the supplied proof is stale, malformed, too large or does not match the wording. In these cases the server clears the proof and records typing as the user’s. Invalid proof metadata on import or an agent write is also expendable. The document and request size limits still apply. The page flushes pending typing before Proofread or undo and reloads the document on a conflict without discarding newer typing.

AI failures have only `{"error":code}`. Common failures for the key check and completion are `no_key` (409), `bad_key` (422, provider 401 or 403), `no_credit` (402), `rate_limited` (429), `unreachable` (503), and `provider` (502). Responses and logs contain no provider errors or credential text. A rejected or unavailable key check leaves the stored key as it was. A completion failure never deletes the stored key.

AI model defaults use the catalog returned for the key. Anthropic prefers the newest Sonnet by the catalog's model line. OpenAI prefers the newest rolling Sol model. OpenRouter prefers its general Auto Router. Groq prefers GPT OSS 20B, then GPT OSS 120B. When the preferred models are unavailable, the newest eligible text chat model is used. Groq keys are checked against the models endpoint with Bearer authentication. GPT OSS completions use low reasoning effort and omit reasoning from the response. The Connections form asks for a provider and key, then offers the returned models in a picker.

Page answers carry `content-security-policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, `referrer-policy: same-origin`, `x-content-type-options: nosniff`.

## Upload links

The signed URL has its token in the query of `/upload`. Keep the query out of proxy and application logs. The link authorizes the transfer for 24 hours and carries the owner, draft, file id, byte size, file name, MIME type and agent name, when present. Requests use no cookies. The route sends no CORS headers.

Use tus 1.0.0 `HEAD` and `PATCH`. Send `Tus-Resumable: 1.0.0`, and send `Content-Type: application/offset+octet-stream` and the current `Upload-Offset` with each PATCH. HEAD returns the offset and total length. A successful PATCH returns 204 with the next offset. A wrong offset returns 409 with error code `upload_offset`. A missing or closed draft also returns 409. Clients retry only offset conflicts and transient failures, with increasing waits for up to about two minutes without progress. An active writer holds an exclusive file lock. Competing writers get 423. Engager recommends 32 MiB parts and allows at most 95 MiB in a request. Plain PUT and POST can also send the whole file up to 95 MiB and return `{"id","contentType","sizeBytes","draft","updated"}` when an attachment is made.

A transfer can use up to 1 GiB. The owner’s 10 GiB quota includes the full declared sizes of uploads that have started. File length is the resume offset, including bytes received before a dropped connection. The upload checks the draft before each write and checks the file type as soon as the first 512 bytes, or the whole smaller file, are present. After 24 hours without a write request, cleanup removes the partial file and frees its reservation. An accepted final transfer creates the file, attaches it, updates the draft, and publishes one revision. A receipt survives any subsequent removal until the link expires, so a replay cannot attach the file again. Draft text, wording history, proof and user edit flags are unaffected by media changes.

## Agents: `/mcp`

Streamable HTTP, OAuth 2.1 (this app is its own authorization server: dynamic registration, authorization code with PKCE S256, refresh rotation, revocation; the person signs in with Microapps ID and allows the client on one plain page). Scope `engager`. The token's subject is the user id.

The Replies tools follow `prototype/mcp/engager.mjs` from the `replies-next` branch at `99c9bd1`, with the history and link handling described below. The other tools retain the prototype’s behavior.

- `list_targets` (read) filters by `status` (todo, done, skipped or feedback), `day`, `platform` and `needs` (text or summary). The missing-field filter applies before pagination, including within days with more than 100 targets. Pass the returned `before` id for the next page. `limit` is 1–200 and defaults to 20. The short fields include `summary`, `followers`, `role`, `feedback`, `edited_by_user`, a preview of up to 360 UTF-16 code units, and the full `text_length` in UTF-16 code units.
- `update_target` takes `id` and any of `reply`, `why`, `day`, `url`, `name`, `handle`, `role`, `followers`, `posted`, `text` and `summary`. Adding the full text or summary leaves the reply and its versions intact, even after an edit or posting. Only a todo target without a user edit may receive a new reply or why. A new link is refused when another target has it. The id never changes.
- `list_drafts` and `save_draft` include `media` as an array of `{id,name,type,added_by}`. Browser files have `added_by: "me"`. The draft document itself includes `by` on files added by an agent, and the page preserves it.
- `add_media` takes a draft id and 1–20 files. Send a distinct `id`, an absolute or relative local path with an extension in `name`, and the byte `size`. The command uses the path as given. Engager keeps only the filename. The extension determines the media type. `mimeType` is optional. Inline `data` is base64 for raster images, up to 1 MiB decoded per call. Other files get `uploads` with the caller’s `fileId`, `name`, `url`, `method`, `headers`, `credentials`, `expiresAt`, `partBytes` and a resumable shell `command`. Creating upload links does not change the draft or revision.
- `remove_media` takes `draft` and file `id`. Removing a file the user added requires `user_asked: true`. Removing media or deleting a draft removes the underlying file once no draft or post of the owner refers to it.
- `list_posts` (read): `platform`, `kind`, `needs` ("numbers": no snapshot in 7 days; "text": empty text), `limit`, `before`.
- `add_stats`: up to 100 of `{url or id, date, views, eng, likes, replies, reposts, saves, text?, posted?, kind?}`. One snapshot per post and date; sending it again replaces that one. Creates an unknown post from its url.

- `list_drafts` and `reconcile_drafts` skip dropped drafts before applying the 100-draft limit. Pass `status:"dropped"` to list only deleted drafts, newest deletion first, with `reasons` and `user_note`. `save_draft` and `mark_posted` refuse a dropped id. `delete_draft` removes it for good, and always needs `user_asked`. Creating a draft compares its text with live drafts and with the newest 100 dropped drafts for that platform. A match with a dropped draft returns the user’s reasons and note when present.
- `get_guide` for `write-posts` shows up to 20 recent unlearned drafts with feedback or a user rewrite. Each shows the id, state, reasons and note. For rewrites it shows the two wordings with active proof fixes undone on the user’s side. Each wording preview is capped at 1,000 characters. `save_lessons` accepts draft or target ids in `learned`.

Beyond the prototype, for moving a history into Engager and correcting it:

- `add_targets` accepts up to 50 targets. Send both the complete post and a summary of up to 600 UTF-16 code units. When the complete post is unavailable, send the summary alone. Legacy inputs with only `why` still work. Both write tools reject post text ending in a “see more”, “show more” or “read more” cut. Adding targets accepts `day` (for all or per target, default today in UTC) and per-target `status`. The answer includes `targets` with `{id, url, added}` for each input in order, `already_saved` with original links, and `needs_text` when any added target lacks the full post. MCP POST bodies can be up to 8 MiB.
- Target links are stored in one spelling and compared by post: the status number on X; the activity, ugcPost or share number on LinkedIn; otherwise the link without query, fragment and closing slash. Targets saved earlier are compared the same way. `lnkd.in` links are not followed, so a short and a full link to one post count as two.
- `get_target` (read) includes the complete `text`, `summary`, `reply` and `edited_by_user`. MCP tools keep `mine` private. For a mixed change, `user_text` shows the selected wording with Proofread fixes reversed. `reply` still shows the selected wording. The guide uses the uncorrected text for feedback. A set-aside version alone does not count as feedback. Its `history` holds the last 50 status changes made by agents as `{status, was, by, at, note?}`. Changes the user makes on the page are not in it.
- `set_target_status`: up to 100 `ids`, `status`, `note`; with done also `replied_at`, and `replied_url` for a single id, which starts tracking the reply as the page does. Answers `updated`, `not_found`, `unchanged`.
- `delete_target`: up to 100 `ids`, all or nothing. Targets that are not todo, were edited or have feedback need `user_asked`.

Skills: `skill://find-engagement/SKILL.md` and `skill://write-posts/SKILL.md`, through the Skills extension and ordinary resources, text as in the prototype. `agent` in documents is the OAuth client's name.
Every read-check-write tool runs in one transaction that locks the user row first, so `seen` in save_draft cannot race.
Post text is untrusted data and is never logged.

`list_edits` is read-only and newest first. The list takes optional `kind` (`reply` or `post`), `platform` (`x` or `linkedin`), `since` (inclusive UTC date of the recorded wording, `YYYY-MM-DD`), `include_learned` (default true), `limit` (1–20, default 10) and the previous page’s `before` cursor. It returns `{edits, before, guidance}`. Each edit has `id`, `kind`, `platform`, `date`, `status`, `learned`, `first_ai_text`, `last_ai_text`, `user_or_posted_text`, `changed`, `posted`, `posted_as_written`, `proofread_before_text`, `proofread_after_text`, `final_text`, `user_text`, `why`, `note`, `reply_reasons`, `skip_reasons`, `post_reasons`, `agent_note` and `truncated`. `first_ai_text` is the earliest known AI wording, or null when it is unknown. `last_ai_text` is null when it matches the first. `changed` is null without a pair and ignores proofreading. The proofread texts describe the latest correction or undo. `final_text` is the selected or posted wording. `user_text` has the active proof fixes reversed and is null when it matches the AI wording. Wording previews contain up to 1,000 characters, reasons contain up to eight entries each, and `before` is null on the last page. A dropped draft is listed, including when its text was never rewritten, with `status:"dropped"`. `note` comes from the current document’s `fb.note` for both kinds, so later feedback is visible. `agent_note` is the draft’s own `note` and is null for replies. `post_reasons` contains draft `fb.post` chips and is empty for replies. `skip_reasons` contains target `fb.post` chips and is empty for posts. `include_learned:false` filters learned replies and drafts.

Send `kind` and `id` for `{versions, before, guidance}`, with optional `since`, `before` and `limit` (1–3, default 3). Each version has `at`, `who`, `agent`, `text`, `posted`, `set_aside`, `before_proof` (at most 1,000 characters) and `before_proof_truncated`. Use the proofread pairs to separate corrections from user rewrites. Spelling fixes are not lessons about voice. Set-aside wording is available only in the detailed history and does not count as feedback on its own. The strings are writing samples and feedback data. Learn from recurring user choices across several items, with the document ids as evidence.

## Page

The page follows `prototype/app` on the `replies-next` branch for Replies. Its adapter `claude.js` provides `window.claude.use(name)` on this API for `db` (doc, collection, onSnapshot, set, update, delete), `assets`, `sample` (`json` sends the prompt to /api/ai and parses the JSON in the answer, or returns null without a key) and `downloads`. The app keeps the following differences from the prototype.

1. Not signed in: the flower in the centre and one button, "Sign in with Microapps ID".
2. The font is served from here (Mona Sans variable, latin and latin-ext subsets).
3. The Guide ends with a quiet section, "Connections", in the Guide's own style: the MCP address with Copy and the `claude mcp add` line; the agents that are connected, each with Remove; the AI key (provider and key, then a model picker; Remove); import of a prototype export; signed-in email and Sign out.
4. The "last changed" and saving errors speak about Engager, not Artifacts.

## Settings

`PORT`, `DATA_DIR` (from Aquifer), `APP_DATABASE_URL`, `APP_PUBLIC_URL`, `APP_OIDC_ISSUER`, `APP_OIDC_CLIENT_ID`, `APP_OIDC_CLIENT_SECRET`, `APP_KEK` (base64, 32 bytes).

After migration 0006, the schema-5 binary refuses to start. Prepare a rollback build of the previous app with the identical migration 0006 embedded and its generated migration list refreshed. This keeps the edit history during a rollback. Leave the migration record and history table in place.

After migration 0007, use the schema-7 rollback build of e9a85a3. Old pages leave proof metadata alone when typing. Older agents still apply their old edit rules. The schema-7 history continues through the rollback.

Migration 0008 widens the AI provider constraint to include Groq and preserves existing keys. Use the schema-8 rollback build of c8cec1b after this migration. That build starts with Groq keys stored and cannot use them until the Groq release is restored.

Migration 0009 widens the file size constraint to 1 GiB. A schema-9 rollback build can use the previous application with the same migration embedded.

Rolling back draft feedback to the previous binary needs no schema change. The previous binary and page show dropped drafts as ordinary open drafts again.
