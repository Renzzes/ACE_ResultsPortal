# Security implementation log — patient data-privacy hardening

Branch `candidate/ae-issues-2026-10-21`, started from `d104456` on 2026-11-11.

This log records why the patient-privacy controls are shaped the way they are. Each
workstream ships as its own commit. For every change it lists the goal, the files, the
decision and the rejected alternatives, new env keys (names only), migrations, the proof,
and what was deliberately left for later.

Ground rules that apply to every entry:

- LiveDB_ACE stays SELECT-only. Nothing in this log writes to it; every new table and
  column lives in `ACE_ResultsPortal`.
- Migrations are delivered as numbered scripts under `docs/migration/sql/` for the
  operator to run in SSMS. The application never runs them.
- Production env lives at `E:\ACERPTS\app\.env` and is never propagated by the deploy
  tool. New keys are listed by name only; every new key has a safe default, so a missing
  key never stops the service.
- `pnpm run build` was green at `d104456` before any change (baseline).

Commits (local only, not pushed):

| Workstream | Commit |
| --- | --- |
| 1 — Client IP integrity and origin exposure | `6b2ec03` |
| 2 — Short-lived result reveal | `5d49445` |
| 3 — Camera photo as an accountability record | `4d162cb` |
| 4 — Valid ID front and back at onboarding | `0c7cb32` |

Test suites added: `test-client-ip-integrity`, `test-result-reveal-grants`,
`test-identity-capture`, `test-identity-documents` (all run without a database:
`pnpm -C scripts run <name>`). Suites updated for renamed APIs: `test-portal-document-access-fix`,
`test-staff-desk-document-header`, `test-result-document-access-codes`, `test-contract`.
Database-backed suites in `scripts/` were **not** run: this clone has no database configured,
and running them would execute SQL against `ACE_ResultsPortal`.

---

## Operator runbook (what to click, in order)

Each workstream lists its own steps; the consolidated order is at the end of this file
("Consolidated operator runbook").

---

## Workstream 1 — Client IP integrity and origin exposure

**Goal.** Every recorded IP address is trustworthy. No request can obtain a fresh rate-limit
bucket or a false audit trail by writing its own headers.

### What was wrong (verified in code at `d104456`)

- `clientIp()` in `lib/errors.ts` returned the **left-most** `X-Forwarded-For` entry, which
  is whatever the client wrote. That value went into `dbo.audit_logs.ip_address`.
- `express-rate-limit` keyed on `req.ip` with `trust proxy = 1`, i.e. the right-most XFF
  entry regardless of who sent it. A LAN client talking straight to port 3003 could put any
  address there and get a fresh bucket per request.
- So audit and rate-limiting used two different IPs, and both were forgeable from the LAN.
- `support.ts` hashed `req.ip` for its own per-IP limits — a third consumer.
- The brief also said `HOST` is not read; confirmed. Note that
  `scripts/validate-production-env.mjs` lists `HOST` as *required* even though the server
  never reads it. Left alone (binding is out of scope by decision 1), recorded here.

### Decision

- **One resolver**, `artifacts/api-server/src/lib/client-ip.ts → clientIp(req)`. The old
  implementation in `lib/errors.ts` is deleted. Callers: audit writer (`auditRowFor` in
  `lib/audit.ts`), every rate limiter, session origin (`requestSessionOrigin`), the Get-Result
  serve log (`appointment-serve.ts`) and the support intake IP hash.
- **Trusted peers are an explicit list**, not a hop count. `TRUST_PROXY_ADDRESSES`
  (comma-separated IPs, CIDRs, or the keywords `loopback` and `local-interfaces`). Default
  `loopback,local-interfaces`: only this machine may assert forwarding, because cloudflared
  runs on this host. `local-interfaces` covers the case where the tunnel's ingress points at
  the host's own LAN address rather than `localhost` — without it, a tunnel configured that
  way would put every patient into one rate-limit bucket. A LAN client cannot complete a TCP
  handshake that appears to come from this host's own address, so this does not widen trust.
  Invalid entries are logged and dropped (fewer trusted peers is the safe direction).
- **Resolution order**: untrusted peer → the peer, every header ignored. Trusted peer →
  `CF-Connecting-IP` (Cloudflare overwrites it; it cannot be appended to), else the right-most
  XFF entry that is not itself a trusted proxy, else the peer.
- `app.set("trust proxy", trustProxySetting)` uses the **same predicate**, so Express's own
  request IP agrees with `clientIp()`.
- **Limiters** are all built by `lib/rate-limit.ts → createRateLimiter()`, whose
  `keyGenerator` is `ipKeyGenerator(clientIp(req))` (IPv6 grouped by /56 as the library
  advises). Six limiters converted: portal login/verify, identity verify/register, staff
  login/refresh, legacy patient verify, portal message send, support intake. Window and limit
  values are unchanged.
- **Origin peer guard**, `middlewares/origin-peer-guard.ts`, mounted before CORS and every
  route. `ORIGIN_PEER_GUARD_MODE=observe` (default) serves the request and logs
  `origin_peer_guard_observed` with peer, method and path (at most once per peer per 10
  minutes, so a busy LAN client cannot flood the log). `enforce` answers 403
  `{ code: "DIRECT_ORIGIN_ACCESS" }`.
- **Session origin**: migration 030 adds `ip_address` and `user_agent` to `dbo.auth_sessions`.
  Login writes them. Refresh writes them only where still NULL (sessions opened before the
  migration), so a refresh from elsewhere never rewrites where the session was opened. The
  repo detects the columns once (same pattern as `users.his_datacenter_id`), so login works
  unchanged before the migration runs.

### Alternatives rejected

- *Keep `trust proxy 1`, just fix the left-most parsing.* Still lets a LAN peer pick its own
  bucket and audit IP; the hop count says nothing about *who* the hop is.
- *Trust only `loopback`.* Correct if cloudflared's ingress is `http://localhost:3003`, but the
  ingress URL is not visible from this repo. If it is the host's LAN IP, every request would
  resolve to that one address and the limiter would lock everybody out together.
- *Trust Cloudflare's published edge ranges.* The edge never connects to this origin; the
  local connector does. Those ranges would be dead configuration.
- *Overwrite the session origin on every refresh.* Loses the one fact the column exists for.
  A separate "last seen from" column is a reasonable follow-up, not part of this brief.

### Files

`artifacts/api-server/src/lib/client-ip.ts` (new), `lib/rate-limit.ts` (new),
`middlewares/origin-peer-guard.ts` (new), `app.ts`, `lib/errors.ts`, `lib/audit.ts`,
`lib/appointment-serve.ts`, `lib/issue-auth-session.ts`, `routes/auth.ts`, `routes/portal.ts`,
`routes/portal-messages.ts`, `routes/support.ts`, `lib/db/src/repos/auth-sessions.ts`,
`lib/db/src/types.ts`, `scripts/validate-production-env.mjs` (new optional keys listed),
`scripts/src/test-client-ip-integrity.ts` (new), `scripts/package.json`.

### Env keys (optional; safe defaults)

- `TRUST_PROXY_ADDRESSES` — default `loopback,local-interfaces`.
- `ORIGIN_PEER_GUARD_MODE` — default `observe`.

### Migration

- `docs/migration/sql/030_auth_sessions_origin.sql` — adds `dbo.auth_sessions.ip_address
  NVARCHAR(64) NULL` and `user_agent NVARCHAR(512) NULL`. Idempotent column guards. No
  backfill. Restart the service afterwards so the API detects the columns.

### Proof

`pnpm -C scripts run test-client-ip-integrity` (9 tests, real HTTP over loopback):

- forged XFF through the tunnel (`6.6.6.6, <real>` + `CF-Connecting-IP: <real>`) produces an
  audit row (`auditRowFor`, the exact object `logAudit` inserts) with the real IP, and
  Express's request IP agrees;
- three requests with three different forged XFF heads through the tunnel share one bucket
  (`200, 200, 429`);
- a direct LAN peer forging both `CF-Connecting-IP` and XFF is recorded as itself and stays in
  one bucket (`200, 200, 429`);
- the guard serves LAN peers in observe mode and returns 403 `DIRECT_ORIGIN_ACCESS` in
  enforce mode while still serving the tunnel peer;
- a repo scan finds exactly one `export function clientIp(`, no left-most XFF parsing, no
  `req.ip`, and no `express-rate-limit` import outside `lib/rate-limit.ts`.

### Operator steps for this release

1. Run `030_auth_sessions_origin.sql` in SSMS against `ACE_ResultsPortal`, then deploy and
   restart the service.
2. Leave `ORIGIN_PEER_GUARD_MODE` unset (observe) for at least one full working day.
3. Search the service log for `origin_peer_guard_observed`. Every entry is a client that
   reached port 3003 without the tunnel. Expect none from patients. If staff PCs, a monitor,
   or a printer integration appear, decide per peer whether that path should move to the
   portal address.
4. **The single flip:** append `ORIGIN_PEER_GUARD_MODE=enforce` to `E:\ACERPTS\app\.env` and
   restart the service. Undo by removing the line.
5. If the log shows the tunnel connector itself as an observed peer (it should not — the
   default trusts this host's own addresses), set `TRUST_PROXY_ADDRESSES` to include the
   address shown, never a whole LAN range.

### Deliberately left for later

- Binding to `127.0.0.1` instead of all interfaces (decision 1: binding stays as-is).
- The `HOST` key being "required" by the production validator but unused.
- A "last seen from" column on sessions.

---

## Workstream 2 — Short-lived result reveal

**Goal.** The long-lived access code is spent once. Every document read is authorised by a
fresh, result-bound, short-lived grant. Opening a result after the grant ends needs the code
again.

### What was wrong (verified at `6b2ec03`)

- `verifyPortalResultAccessCode` accepted either the unlock grant **or** the raw
  `X-Portal-Access-Code` header, so the long-lived code itself worked as a bearer credential
  on the download route, forever.
- The browser kept the plaintext code in a per-result `Map` and `customFetch` attached it to
  every document request, alongside the grant.
- The grant was a bare 15-minute JWT: the server could not refuse it early (sign-out, idle),
  and the 5-minute download URL was not tied to it.
- When a grant died, the results page still showed the document as unlocked and the View
  button failed silently (the React Query hooks swallowed the 403).
- Callers of the verifier: only `GET /portal/results/:id/download`. Staff and doctor paths use
  their own routes (`/results/:id/download`, `/physician/results/:id/download`) with their own
  download tokens (`forType` staff/physician) and are untouched.

### Decision

- **Only the grant opens a document.** `lib/portal-result-access.ts →
  authorizePortalResultGrant()` reads `X-Portal-Result-Unlock` and nothing else. The bcrypt
  comparison (`verifyResultAccessCode`) is called exactly once in `routes/portal.ts`, on
  `POST /portal/verify`. `PORTAL_ACCESS_CODE_HEADER` and the dead patient-level
  `verifyPortalResultsAccessCode` are deleted.
- **Grants are registered server-side**, `lib/result-grants.ts`. A grant has a random id
  (JWT `jti`), patient, result, the sign-in session id (`sid`) and an absolute 15-minute life.
  The download route checks signature **and** registry **and** that patient, result and
  session all match. Refusals are distinct: `RESULTS_LOCKED` (no grant, or someone else's) and
  `UNLOCK_EXPIRED` (a grant that has ended). The grant check now runs before any database
  lookup, so a code-only request is refused without touching SQL Server.
- **Bearer URL bound to its grant.** `signPortalDownloadToken` carries the grant id and expires
  at the earlier of 5 minutes or the grant's end. `GET /portal/file/:token` re-checks the grant
  in the registry, so the URL dies the moment its grant does, even inside its own 5 minutes.
  It stays usable for repeated fetches within that window (the viewer probes the first bytes,
  then the iframe, "Open" and "Save" fetch the same URL), so it is not single-use.
- **Mechanism: in-process registry, not a database table.** This is a single-instance Windows
  service. A `Map` keyed by grant id costs nothing per read, needs no migration, and has the
  right failure direction: **on process restart every grant and every outstanding file URL
  is refused** (`UNLOCK_EXPIRED` / `DOWNLOAD_TOKEN_INVALID`) and patients simply type the code
  again. Expired grants are pruned on every issue and the map is capped at 20 000 entries
  (oldest dropped first). *Rejected:* a `dbo.result_unlock_grants` table (adds a write per
  unlock, a migration, and survives restarts, which is not wanted); single-use file tokens
  (break the viewer's probe → iframe → save sequence); keeping the JWT-only design (cannot be
  revoked).
- **Revocation.** `POST /portal/logout`, `POST /auth/session/:sid/logout` and the new
  `POST /portal/results/lock` drop every grant of that session.
- **Idle re-lock: 15 minutes.** The client (`startPortalResultIdleLock`, mounted in
  `PatientLayout`) treats pointer, key, touch, wheel and scroll as activity; after 15 minutes
  without any it drops every held grant, closes an open document, and calls
  `POST /portal/results/lock` so the server refuses those grants too. Each grant also has its
  own client timer at its `expiresAt`, so an open document closes and the prompt returns the
  moment the 15 minutes end. *Why 15:* it matches the grant, so a patient never sees a document
  locked by idleness that the server would still have honoured; the absolute 15-minute grant is
  the server-side bound. A shorter idle window was rejected because activity inside the PDF
  iframe is invisible to the parent page, so a patient reading a long report would be locked
  out mid-read.
- **Client holds only the grant.** `portal-results-access.ts` stores `{token, expiresAt}` per
  result, never the code. `customFetch` attaches only `X-Portal-Result-Unlock`
  (`setPortalResultGrantGetter`; the old `setPortalAccessCodeGetter` is gone). The unlock
  dialog clears its input whenever it closes.
- **Re-prompt instead of silent failure.** View/Download buttons fetch a fresh URL on every
  click (no cached URL from an older grant can be replayed) and report errors to the page. On
  `RESULTS_LOCKED`, `UNLOCK_EXPIRED` or `DOWNLOAD_TOKEN_INVALID` the page drops the grant and
  reopens the code prompt with: "Your 15-minute access to this document has ended. Enter the
  access code again to open it." (or the idle wording). No retries.
- **Login, refresh, the 4-hour portal token and the 7-day session are unchanged.**

### Proposal for a separate reviewed change (not implemented)

Server-enforced idle for the *whole portal session* (not just documents) would need either a
shorter portal access token (e.g. 15 minutes, refreshed silently on activity — staff already
work this way) or a `last_activity_at` check on `auth_sessions` in `requirePortalAuth`. Both
change login/refresh behaviour, which this workstream must not touch. Recommendation: shorten
`PORTAL_TOKEN_EXPIRY` from 4h to 15m and let the existing refresh path renew it, so an
abandoned tab loses its session after 15 minutes plus one refresh window. Review separately.

### Correction to the brief / incidental fix

- `GET /portal/file/:token`'s denial path wrote the **patient id** into `audit_logs.user_id`,
  which is a foreign key to `dbo.users`. That attributes the event to an unrelated staff or
  patient *user* with the same number. It now records no user id (the grant, not a user, is
  the actor there). This is an identity-accuracy fix, recorded here because it touches audit.

### Files

`artifacts/api-server/src/lib/auth.ts`, `lib/result-grants.ts` (new),
`lib/portal-result-access.ts` (rewritten), `routes/portal.ts`, `routes/auth.ts`,
`lib/api-client-react/src/custom-fetch.ts`, `lib/api-client-react/src/index.ts`,
generated verify-response types (hand-aligned: `expiresAt`), `lib/api-spec/openapi.yaml`,
`artifacts/ace-results-portal/src/lib/portal-results-access.ts` (rewritten), `App.tsx`,
`lib/auth.tsx`, `components/layout/patient-layout.tsx`,
`components/portal/result-preview.tsx`, `components/portal/results-unlock-dialog.tsx`,
`pages/portal/results.tsx`, `pages/portal/dashboard.tsx`, `pages/portal/messages.tsx`.

### Contract (`lib/api-spec/openapi.yaml`)

- `POST /portal/verify`: response gains required `expiresAt`; description states it is the
  only code comparison and how grants end.
- `GET /portal/results/{id}/download`: requires `X-Portal-Result-Unlock` (described, not a
  declared parameter, because `customFetch` attaches it and a declared header would change the
  generated function signature on the next regeneration); documents 403 codes.
- `GET /portal/file/{token}`: bound to the grant.
- `POST /portal/results/lock`: new.

Generated code note: `orval` at the pinned version does **not** reproduce the committed
generated files from the committed spec (2 229 changed lines on an unchanged spec), so the
generated files were edited by hand for the one changed schema rather than regenerated.

### Env keys / migrations

None.

### Proof

`pnpm -C scripts run test-result-reveal-grants` (8 tests):

- **A1** (real Express app): `GET /api/portal/results/42/download` with a valid portal token
  and only `x-portal-access-code` → 403 `RESULTS_LOCKED`; a forged grant → 403
  `UNLOCK_EXPIRED`. No database is involved.
- **A2** (real app): a file URL whose grant was revoked → 401 `DOWNLOAD_TOKEN_INVALID`.
- **B1** end to end at the grant layer: real client store + real `customFetch` over HTTP:
  unlock → read bytes → server clock +15 min → 403 `UNLOCK_EXPIRED` → client drops the grant
  and produces the "15-minute access … ended" prompt → the earlier file URL is now 401 →
  re-enter code → read bytes. Every document request is checked to carry no
  `x-portal-access-code`.
- **B2** no getter/setter for a stored code exists; the store holds only the grant.
- **B3** idle: no lock at 14:59, every grant dropped at 15:00 with reason `idle`, and the server
  lock endpoint called.
- **B4** restart (`clearResultGrants`) and session revocation refuse grants and file URLs.
- **B5** a download URL never outlives its grant.
- **C** wiring: grant check precedes the first DB lookup on `/download`; `/file` uses
  `authorizePortalFileToken`; both logouts revoke; exactly one `verifyResultAccessCode(` call
  in `routes/portal.ts`; no `x-portal-access-code` anywhere server-side.

Updated stale assertions (coverage kept, names changed to the grant API):
`test-portal-document-access-fix` (tests 1–5, 10, 11 and the download-route test now assert
the raw code is *refused*), `test-staff-desk-document-header`,
`test-result-document-access-codes`. `test-contract`: the "pre-existing undocumented routes"
list was already stale at `d104456` (11 routes added since without documentation, one of them
registered twice); the list now reflects reality and is compared order-independently, so any
*new* undocumented route still fails.

Known environment-only failure, unchanged from baseline: `test-result-document-access-codes →
"code A verifies only hash A"` needs a `JWT_SECRET` this clone does not have.

### Release notes for staff

- After a patient types a document's access code, the document stays open for **15 minutes**.
  After that — or after 15 minutes without touching the screen, or after signing out — the
  portal asks for the same code again. This is expected; the code has not changed and does
  not need to be reissued.
- A service restart also asks every patient to re-enter codes for documents they had open.
- Patients who say "it asked for my code again" need no action from staff unless the code is
  rejected.

### Deliberately left for later

- Whole-session idle (see proposal above).

---

## Workstream 3 — Camera photo as an accountability record

**Goal.** When a patient opens a result, keep evidence of who was holding the device: a photo,
the document, the trustworthy IP, the user agent and the time, in one attributable record.
Accountability, not identity proof: no face matching, liveness or biometric comparison.

### Decision

- **One record per unlock grant.** `POST /portal/verify` inserts a `pending` row in
  `dbo.identity_captures` keyed by the grant id (unique) as soon as the grant exists, with the
  unlock IP (from `clientIp`), user agent and time. The row then moves exactly once to
  `captured` (photo stored) or `declined` (with a reason). A row still `pending` is shown on
  the review screen as **missing** — the system states what it knows and does not guess.
  Capture is per grant, not per page view: re-opening the same document within the grant does
  not ask again.
- **Never blocks the unlock or the result.** If the table or the evidence store is missing,
  verify answers `identityCapture: "unavailable"` and the portal does not ask. Document reads
  never consult capture status.
- **Decline is first-class** (decided by the operator): skipping, permission denied, no camera,
  non-HTTPS context, no browser support, camera failure and upload failure are each recorded
  as `declined` with a reason and audited as `identity_capture_declined`. The portal records the
  decline without waiting for it and opens the result immediately.
- **Upload endpoint authorised by the grant itself.** `POST
  /portal/results/{id}/identity-capture` requires the portal session **and** the live grant for
  that result in `X-Portal-Result-Unlock`, checked before the body is read, so a photo cannot be
  attributed to a grant the caller does not hold. Body: raw `image/jpeg`, verified by magic
  bytes, at most `IDENTITY_CAPTURE_MAX_BYTES` (default 512 KiB, hard ceiling 2 MiB). Caps: one per
  grant (unique key + `WHERE status = 'pending'`), 30 per patient per 24 h, plus a 30/15 min
  per-IP limiter.
- **Storage.** `lib/sealed-evidence-store.ts`: own root `IDENTITY_EVIDENCE_ROOT` (default
  `artifacts/api-server/data/identity-evidence`, git-ignored), refused if it equals, sits
  inside, or contains `RESULT_STORAGE_ROOT`. Files are named `captures/YYYY/MM/<32 random
  hex>.sealed`; the browser's filename is never sent or stored. Contents are AES-256-GCM via
  `lib/sealed-bytes.ts`, which is the existing access-code envelope (same layout, same
  `sha256("<purpose>:" + JWT_SECRET)` key derivation) lifted into one helper with a per-purpose
  key. `result-access-code.ts` now calls it; existing stored envelopes still decrypt (tested).
  The row keeps the SHA-256 of the plaintext JPEG.
- **Retention.** `lib/retention-purge.ts`, started next to the scheduled-release worker,
  hourly. Deletes photos older than `IDENTITY_CAPTURE_RETENTION_DAYS` (default 90, clamped to
  7–365 so the window is always bounded), sets `file_key = NULL` and `image_purged_at`; the row
  (who, which document, IPs, user agents, times, SHA-256) stays and shows "Photo deleted after
  retention".
- **Audit actions.** Migration 031 extends `CK_audit_logs_action` with `identity_capture` and
  `identity_capture_declined` rather than overloading `view`.
- **Review screen** `/identity-review` (staff layout; also linked from the admin sidebar):
  search by Hospital Patient ID, see every opened result with status, document, unlock IP/UA,
  capture IP/UA, times, and view the photo. API `GET /identity-captures` and
  `GET /identity-captures/{id}/image-url` require a staff token **and** role `super_admin` or
  `medical_records`; other staff get 403 (audited `access_denied`), patient tokens get 401.
  Every list and every photo view is audited as `view`. The image is served by
  `GET /identity-evidence/{token}`: a 60-second token naming one record and one reviewer, who
  must still be active and a reviewer; `no-store`, `nosniff`, `CSP: default-src 'none'; sandbox`,
  content type from magic bytes only.
- **Camera UI** `components/portal/identity-capture-dialog.tsx`: explanation first, then
  `getUserMedia` (front camera, 640×480 ideal, no audio), live preview, capture to a canvas
  scaled to 640 px on the long edge, JPEG at quality 0.72 → 0.55 → 0.40 until under 400 KiB,
  review with Retake / Use. The camera is stopped on every exit, including a close that races
  a pending permission prompt.

### Alternatives rejected

- *Blocking the result until a photo exists.* Decided against by the operator; it would deny
  care to patients without cameras.
- *Multer for the capture upload.* A single small JPEG needs no temp file; `express.raw` with a
  size cap keeps the bytes in memory until they are encrypted, so plaintext never touches disk.
- *A dedicated `IDENTITY_EVIDENCE_KEY`.* Stronger separation from the JWT secret, but a new
  required secret the operator must generate and back up, and a new way for the feature to
  fail on deploy. The per-purpose derivation already separates evidence from access codes.
  Consequence recorded: **rotating `JWT_SECRET` makes all stored photos unreadable** (and all
  stored access-code envelopes, as today). Follow-up if rotation becomes routine.
- *Serving photos to the review page with the staff bearer as a blob.* Workable, but ID
  documents (workstream 4) must use a short-lived signed URL, and one mechanism is easier to
  audit than two.

### Files

API: `lib/sealed-bytes.ts` (new), `lib/sealed-evidence-store.ts` (new),
`lib/identity-capture.ts` (new), `lib/retention-purge.ts` (new), `routes/identity-review.ts`
(new), `routes/portal.ts`, `routes/index.ts`, `index.ts`, `lib/auth.ts` (evidence view token),
`lib/rbac.ts`, `lib/result-access-code.ts`. DB: `lib/db/src/repos/identity-captures.ts` (new),
`index.ts`, `types.ts`. Portal: `components/portal/identity-capture-dialog.tsx` (new),
`pages/staff/identity-review.tsx` (new), `lib/identity-review-api.ts` (new),
`lib/portal-results-access.ts`, `pages/portal/results.tsx`, `pages/portal/dashboard.tsx`,
`App.tsx`, `components/layout/staff-layout.tsx`, `components/layout/admin-layout.tsx`,
`pages/audit-logs/index.tsx`, `pages/admin/history.tsx`. Contract: `openapi.yaml` and the
hand-aligned generated audit-action enums and verify response.

### Env keys (optional; safe defaults)

- `IDENTITY_EVIDENCE_ROOT` — default `artifacts/api-server/data/identity-evidence` under the app
  root. **Recommended in production:** an absolute path on the data drive *outside*
  `RESULT_STORAGE_ROOT`, e.g. a sibling folder `identity-evidence`. Back it up with the same
  care as results.
- `IDENTITY_CAPTURE_MAX_BYTES` — default `524288`.
- `IDENTITY_CAPTURE_RETENTION_DAYS` — default `90`, clamped 7–365.

### Migration

- `docs/migration/sql/031_identity_captures.sql` — (1) drops and re-creates
  `CK_audit_logs_action` only if it does not already allow `identity_capture_declined`,
  keeping every existing action; (2) creates `dbo.identity_captures` with unique `grant_id`,
  status/reason/file consistency CHECKs, `ON DELETE SET NULL` to patients and results so it
  never blocks a deletion, and indexes for the patient lookup, the daily cap and retention.

### Proof

`pnpm -C scripts run test-identity-capture` (10 tests):

- stored file has no JPEG header and no plaintext, opens with the right key, not with another
  purpose's key nor a key derived from a different `JWT_SECRET`; random name; remove works;
- the evidence root is refused inside the results root and keys cannot traverse;
- an access-code envelope built with the old inline code decrypts through the new helper;
- **retention**: of two photos (100 and 10 days old, window 90) only the old one is deleted and
  its record reports `image_purged`; retention clamps to 7–365;
- **declined is visible**: the review formatter reports `declined` with its reason and a
  pending row as `missing`; the page labels both;
- **declined never blocks viewing**: the download route does not reference capture state, a
  capture failure returns `unavailable` from verify, every dialog decline path calls `onDone`
  without awaiting the save, and both pages open the document from `onDone`;
- **patient token cannot reach review**: real app answers 401 to `GET /api/identity-captures`
  and `/image-url` with a portal token, and 401 to `/api/identity-evidence/` with a patient file
  token or a portal token; the client route is limited to the two reviewer roles;
- capture and decline answer 403 without a grant, with another patient's grant, or with a grant
  for another result (real app);
- migration keeps all nine original actions and adds the two new ones idempotently.

### Operator steps for this release

1. Run `031_identity_captures.sql` in SSMS against `ACE_ResultsPortal`.
2. Append `IDENTITY_EVIDENCE_ROOT=<absolute path outside RESULT_STORAGE_ROOT>` to
   `E:\ACERPTS\app\.env` (recommended; the default works but lives under the app folder).
3. Deploy and restart. Open a result as a test patient on a phone: the photo step appears
   after the code; tap "Skip" once and "Take photo" once.
4. Sign in as Medical Records → **Identity review** → search the test patient's Hospital
   Patient ID: one row "Declined — Patient skipped the photo", one "Photo on file" with a View
   button.

### Deliberately left for later

- Orphan-file sweep (a file written whose row update then failed is deleted inline; a crash
  between the two would leave one encrypted orphan).
- A dedicated evidence key (see rejected alternatives).

---

## Workstream 4 — Valid ID front and back at onboarding

**Goal.** At registration, collect a government ID (front and back) so the hospital can prove
a human reviewed who opened the account. Onboarding only; nothing here touches result viewing.

### Decision

- **Registration is now three steps:** verify hospital record → **add ID (front and back)** →
  create login. The ID step uses `<input type="file" accept="image/jpeg,image/png"
  capture="environment">`: phones open the rear camera directly, desktops show the file
  picker; no `getUserMedia` needed. The browser re-encodes each photo to a JPEG of at most
  1600 px / ~1.8 MiB, which also strips EXIF metadata (phone photos carry GPS location).
- **Upload endpoint** `POST /portal/registration/identity-documents`, authorised by the
  15-minute registration token from verify-identity in `X-Registration-Token`, checked
  **before** any body is read. Allowed for a new registration, an activation of an existing
  hospital record, or a re-submission after a rejection; an already-registered account gets
  409. A newer upload replaces an older pending one (old images deleted at once). At most 5
  submissions per Hospital Patient ID per 24 h, plus a 10/15 min per-IP limiter.
- **A second, separate multer instance** (`identityDocumentUpload()` in
  `lib/identity-documents.ts`): **memory storage**, exactly two file parts named `front` and
  `back`, no other fields, JPEG/PNG only by extension *and* declared type, then magic bytes
  checked again in the route, per-file cap `IDENTITY_DOCUMENT_MAX_BYTES` (default 2 MiB,
  ceiling 5 MiB). Its own root `IDENTITY_DOCUMENT_ROOT` (default
  `artifacts/api-server/data/identity-documents`), refused if inside the results root. The
  results upload (`lib/storage.ts`, `RESULT_MAX_FILE_BYTES`, PDF allowed) is untouched.
  Memory storage was chosen over a temp directory so an ID image never exists unencrypted on
  disk, even briefly; the small cap keeps memory use bounded.
- **Gates.** `POST /portal/register` requires a complete pending submission (both sides) for
  the token's HIS id before any account is created (409 `IDENTITY_DOCUMENTS_REQUIRED`), and
  answers 503 `IDENTITY_DOCUMENTS_UNAVAILABLE` until migration 032 has run — it fails closed,
  because registering without the ID step would defeat the control. `POST /portal/login`, only
  after the password matched, refuses a **pending** submission (403 `IDENTITY_REVIEW_PENDING`)
  and a **rejected** one (403 `IDENTITY_REVIEW_REJECTED`, with the reviewer's reason). Accounts
  with no submission at all — everyone registered before this release and every patient
  created at the desk — sign in exactly as before.
- **"Registered" is derived, not flagged.** A submission becomes reviewable once
  `dbo.patients` has a portal account for its HIS id. An earlier draft stamped a
  `registration_completed_at` column after account creation; that second write could fail
  after the account existed, leaving the submission to be purged as "abandoned" and the account
  then passing the sign-in gate unreviewed. Deriving it from `patients.portal_user_id` at query
  time removes that failure mode. `patient_id` on the document row is set best-effort for
  display only.
- **Re-submission after rejection:** verify-identity for an existing account whose latest
  submission was rejected returns `needsIdentityResubmission` with a registration token; the
  portal goes straight to the ID step and shows "ID submitted"; the account then waits for
  review again. Without this a rejected applicant would be locked out permanently.
- **Review queue** (Identity review → *ID documents* tab, `super_admin` and
  `medical_records`): pending submissions oldest first, front and back side by side via
  60-second signed URLs (same `/identity-evidence/{token}` route and headers as workstream 3,
  rendered only inside an `<img>` with `referrerPolicy="no-referrer"`), approve or reject.
  Rejecting requires a 3–500 character reason, which the patient sees at sign-in. The decision
  stores reviewer id, reviewer name (snapshot) and time. Approve/Reject are disabled until the
  reviewer has opened the images. Every list, image view and decision is audited (`view`,
  `view`, `identity_document_review`); uploads are audited as `identity_document_upload`.
- **Hash-and-delete** (decided by the operator): after approval the images are deleted when
  `IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS` (default **24**, 0–168) has passed; the
  SHA-256, size, verdict, reason, reviewer and all times stay. Rejected images go after
  `IDENTITY_DOCUMENT_REJECTED_RETENTION_DAYS` (default 7, max 30), long enough to answer "why
  was I rejected", short enough not to become an archive. Registrations never completed are
  deleted after 24 h and marked `expired`. The purge runs on the same hourly worker as
  workstream 3 and once immediately after each review decision.
- **No patient read path exists.** No portal route reads an ID image or mints an image URL;
  the only reader is the staff-only signed URL.

### Untrusted-upload handling (no virus scanning in this stack)

Done: memory-only parsing; strict allowlist (JPEG/PNG) by extension, declared type and magic
bytes; small size and count caps; encrypted at rest with random names outside the web root and
the results root; never executed, never offered as a download, never rendered except as an
`<img>` for a reviewer; served `no-store`, `nosniff`, `CSP: default-src 'none'; sandbox`, typed
from magic bytes; deleted on a short schedule.
Still open: no malware scanning and no image re-encoding on the server. A crafted file that is
a valid JPEG/PNG header followed by a payload is stored (encrypted) and shown to a reviewer's
browser as an image; the risk is a browser image-decoder exploit. Mitigation for later:
server-side re-encode (needs an image library — a new dependency, not added here) or an
AV scan hook on the Windows host (Defender `MpCmdRun -Scan -File`).

### Files

API: `lib/identity-documents.ts` (new), `routes/portal.ts` (upload, register gate, login
gate, re-submission), `routes/identity-review.ts` (queue, image URL, review; image route
handles ID documents), `lib/retention-purge.ts`, `lib/portal-his-verify.ts` (returns the HIS
id for existing accounts). DB: `lib/db/src/repos/identity-documents.ts` (new), `index.ts`,
`types.ts`. Portal: `components/portal/id-document-step.tsx` (new),
`components/staff/id-document-queue.tsx` (new), `pages/register.tsx`, `pages/access.tsx`
(sign-in messages), `pages/staff/identity-review.tsx` (tabs), `lib/identity-review-api.ts`,
audit filter labels. Contract: `openapi.yaml` (four new paths, register/verify-identity
descriptions, `IdentityDocumentSubmission`, audit enum) and the hand-aligned generated enums
and verify-identity result.

### Env keys (optional; safe defaults)

- `IDENTITY_DOCUMENT_ROOT` — default `artifacts/api-server/data/identity-documents`.
  **Recommended:** an absolute path outside `RESULT_STORAGE_ROOT` and separate from
  `IDENTITY_EVIDENCE_ROOT`.
- `IDENTITY_DOCUMENT_MAX_BYTES` — default `2097152`.
- `IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS` — default `24` (the grace period after approval).
- `IDENTITY_DOCUMENT_REJECTED_RETENTION_DAYS` — default `7`.

### Migration

- `docs/migration/sql/032_patient_identity_documents.sql` — re-creates `CK_audit_logs_action`
  (only if it lacks `identity_document_review`) with all 13 actions; creates
  `dbo.patient_identity_documents` (unique submission+side, status/type/side CHECKs, a
  rejection requires a reason, reviewed rows require reviewer name and time, `ON DELETE SET
  NULL` to patients). `reviewed_by_id` deliberately has **no** foreign key: users → patients →
  documents plus users → documents would be two cascade paths (SQL Server error 1785), and
  `NO ACTION` would block deleting a staff account; `reviewed_by_name` keeps the reviewer
  readable.

### Proof

`pnpm -C scripts run test-identity-documents` (8 tests):

- **approved images gone, verdict kept:** with grace 24 h, an approval 25 h old has its file
  deleted while a 1-hour-old one is kept; the row still has `approved`, its SHA-256, reviewer
  name and times; rejected (8 days) and abandoned (25 h) images are deleted, abandoned rows
  become `expired`; the repository's delete statement never touches hash, reviewer or reason;
- grace period config: default 24, `0` allowed, capped at 168, invalid falls back;
- **rejected cannot complete registration:** a rejected or one-sided submission yields no
  submission for account creation, the register route checks before `registerPortalAccount`
  and fails closed without the table, and the sign-in gate refuses pending and rejected (with
  the reason) only after the password matched and before any session is issued;
- **separate parser:** a real multipart request with front and back is accepted in memory; a
  PDF is refused; a 1 KiB cap refuses a larger file with `LIMIT_FILE_SIZE`; the results
  upload limits are unchanged;
- **no patient path:** with a portal token the queue, image-URL and review endpoints answer 401;
  `/identity-evidence/` refuses portal and registration tokens; the upload refuses a missing
  or non-registration token; `routes/portal.ts` never reads an ID image or mints an image URL;
- **staff-only and audited:** every queue route requires a staff token and a reviewer role and
  writes an audit row; a rejection requires a reason;
- migration keeps all 13 audit actions and has no foreign key to `dbo.users`.

### Release notes for staff

- New patients now photograph the front and back of a valid government ID while registering.
  **They cannot sign in until Medical Records approves it.** Please work the *Identity review
  → ID documents* queue at least daily.
- Reject only with a reason the patient can act on ("Photo is blurred", "Name does not match
  the hospital record"). The patient sees it when trying to sign in and can submit again from
  *Register*.
- About a day after you approve, the ID photos are deleted automatically. The approval itself,
  who gave it and when, is kept permanently.
- Patients registered before this release, and patients created at the desk, are not affected.

### Deliberately left for later

- Malware scanning / server-side re-encode of uploads (see above).
- Notifying Medical Records when a new ID is waiting (the queue must be checked).

---

## Follow-up after first test (2026-11-11 afternoon)

- **"Portal registration is temporarily unavailable" on the ID step.** Diagnosed from
  `E:\ACERPTS\logs\service.log`: every upload logged `identity_documents_unavailable` with
  `patient_identity_documents missing`. The deployed code was correct; migration 032 had not
  been applied to `ACE_ResultsPortal`. No code change; run 030 → 031 → 032 (runbook step 1).
  The API re-checks for a missing table on every request, so no restart is needed after 031
  and 032 (030 still needs one).
- **ID scanner with crop.** Phones (and any device with a camera on https) now get *Scan*: a
  full-screen rear-camera view with an ID-1-card-shaped frame (85.60 × 53.98 mm), corner guides,
  optional torch, capture → review → *Use photo*. Only the framed region is kept: the crop maps
  the on-screen frame back through the video's `object-fit: cover` scaling
  (`lib/id-card-frame.ts`). *Upload* opens the file picker / gallery (no `capture` attribute
  any more) for desktops or when the camera is refused. Both paths still re-encode to JPEG and
  drop EXIF. The scanner renders into `document.body` and the registration dialog ignores taps
  and Escape inside it. Rejected: automatic card-edge detection — it needs a computer-vision
  library (new dependency); a fixed frame with guides gives the same cropped output when the
  card is lined up.
- **Dropdowns.** The calendar's month and year pickers were react-day-picker's native select
  elements, which open the operating system's list (a long blue panel on desktop). They now use
  the app's `OptionSelect`, so every date picker (date of birth at registration, audit filters,
  staff month views) has the same rounded, scrollable list as the other dropdowns.
- **Sign-in "Invalid credentials" after registering an existing hospital record (14:42).**
  The log showed the ID upload succeeding (201), then `POST /portal/register` failing with
  `portal_account_activation_failed` after a 30 s `ETIMEOUT`, so no portal login existed and
  every sign-in was a correct 401. Cause, **pre-existing** in `lib/portal-activation.ts`: when
  the patient typed an email different from the one on the record, the email was written with
  `patientsRepo.updatePatient(...)` *without* the transaction, on a second pooled connection,
  while the transaction already held the lock on that `dbo.patients` row. Each waited on the
  other (SQL Server cannot see an application-side wait, so no deadlock victim) until the
  request timed out and the transaction rolled back. Fix: the email is set in the same
  `UPDATE` that links `portal_user_id`, inside the transaction. Test: `test-identity-documents
  → "activating an existing hospital record writes the new email inside its own transaction"`
  (fails on the old code: every repository call inside the transaction must carry `tx`).
- Proof: `test-identity-documents` (11 tests) adds the crop geometry for portrait and landscape
  cameras (crop stays inside the video and keeps the card shape), the scanner wiring, and the
  calendar no longer rendering a native select.

## One email per patient (requested 2026-11-11 afternoon)

**Goal.** The email staff keep on the hospital record and the email on the patient's portal
login are the same value, entered once, editable by staff, and never duplicated.

- **Found:** the patient's own profile edit and both registration paths already wrote both
  copies, but the three staff paths that change the email (full patient edit, contact edit,
  "send diagnostic access code" with a new address) wrote only `dbo.patients.email`. The portal
  login (`dbo.users.email`, used e.g. when staff issue a temporary password) kept the old
  address, and no staff path checked whether another patient already used the email.
- **Staff edits:** all three now go through `patientsRepo.updateContactWithPortalLogin`, which
  updates the hospital record and that patient's portal login (only a `role = 'patient'` user
  linked by `portal_user_id`) in one transaction, after `patientEmailTaken` refuses an address
  belonging to another patient or account (409). Demographics in the full edit are still saved
  by `updatePatient`; only email and mobile moved.
- **Registration after staff entered an email:** verify-identity returns `emailOnFile` for
  activations, **masked** (`j***@gmail.com`). Decision (operator, 2026-11-11): masked, because
  verify-identity is public and only needs Hospital Patient ID + last name + date of birth; the
  full address never reaches the browser. The form preselects "Use the email on file" and
  sends `useEmailOnFile: true`; the server resolves the address itself. "Use a different email"
  (allowed by the operator) replaces it on both copies, as before. A brand-new record (no staff
  entry) still types an email, which staff then see on the patient record.
- **No migration, no env keys.**
- Proof: `test-patient-email-sync` (5 tests): parsing with and without the on-file choice; the
  verify route never reads a full email and only forwards the masked value; every staff path
  calls the duplicate guard and the synced update; the sync touches only the linked patient
  login inside one transaction; the form offers the masked email first.

## Staff account creation refused with "HIS Datacenter ID must be a whole number…" (2026-11-11)

Not part of the security workstreams; pre-existing since `bb2d7d49` (2026-11-10).
Root cause, proven: the staff form correctly omits `hisDatacenterId`. On `POST /api/users`,
`parseHisDatacenterIdInput` short-circuited only `null`, so the missing value reached
`normalizeHisDatacenterId(undefined)`, which computes `Number("") === 0` and reports it as invalid
→ 400. Every account created without a payroll link (all staff, and doctors not yet linked)
failed. Fix: absent and `null` both mean "no link" (`value == null`), as the neighbouring
ShanScheduler parser already did; `PATCH /api/users/:id` was unaffected because it guards
`undefined` first. Test: `test-account-create-his-link` (fails on the old code);
`test-doctor-payments` still passes (26).

The browser console's "Refused to apply style … MIME type text/html" in the same report was a
tab left open across a deploy: its old page asked for an asset hash that no longer exists and
the SPA fallback answered with `index.html`. A hard refresh (Ctrl+F5) clears it.

## Photo required, one view per unlock, view-only full-screen viewer (2026-11-11 16:00)

**Operator decision reversed.** Workstream 3 shipped "camera declined → log and still show the
result". On 2026-11-11 the operator decided the photo is a **requirement**: no photo, no
document. Consequence, accepted by the operator: a patient without a working camera, or who
refuses camera access, cannot open results online and must get them from Medical Records.

- **Server-enforced, not just hidden in the UI.** `POST /portal/verify` refuses (503
  `IDENTITY_CAPTURE_UNAVAILABLE`, before the code is compared) when a photo cannot be recorded,
  and revokes the grant if the pending record cannot be written. `GET
  /portal/results/{id}/download` answers 403 `CAPTURE_REQUIRED` unless the grant's
  `identity_captures` row is `captured`. Declines are still recorded with their reason.
- **One unlock, one view.** `GET /portal/file/{token}` ends the grant as it serves the bytes
  (`consumeResultGrant`), and serves them `Content-Disposition: inline` with no file name. Closing
  the viewer (or pressing Back) drops the grant on the client and on the server and brings back
  the access-code prompt; the next open needs the code and a new photo.
- **Viewer.** The old viewer put the PDF in an `<iframe>`; Android Chrome cannot show PDFs inline
  and showed an "Open" link instead (the user's screenshot). The new viewer fetches the bytes
  once and draws the pages itself with PDF.js (already a dependency, `loadPdfjs` shared with the
  staff viewer), full screen, with zoom and **Close only** — no Open, no Save, no link to hand to
  another app. Long-press, right-click, drag and printing are blocked (`print:hidden`).
- **Screenshots cannot be blocked from a web page** (Android's screenshot block exists only for
  native apps). Mitigation, forensic: every page has a watermark **burned into the pixels**:
  patient name, HIS ID, date/time opened, `Ref <first 8 of grant id>`, "Confidential". The same
  Ref is shown in Identity review next to that unlock's photo, IP, device and times, so a leaked
  screenshot or photo of the screen leads to the exact unlock. The document is also covered
  while the app is in the background or loses focus, and on PrintScreen / Ctrl+P / Ctrl+S.
- Tests: `test-identity-capture` (11) now proves the photo is required on the server and that
  the viewer is view-only, watermarked and locks on close; `test-result-reveal-grants` (8) proves
  a second read with the same unlock is refused and needs the code again.

**Working-copy incident, same session.** At 15:49:11–14 34 files in this clone were rewritten
by something other than this agent (partial undo of committed work; `lib/auth.ts` left
uncompilable). The state was saved to
`E:\ACERPTS\backup\ae-candidate-uncommitted-20261111-155341\` and, on the operator's
instruction, all files were restored to `22cbd4d` before this change was made.

---

## Follow-up — location tag, patient Messages switch, admin Identity review, install popup

**Location tag on the result-open photo.** Goal: every photo also says where the device was,
like a GPS-camera stamp.

- Optional, by the operator's choice: the browser asks for location when the camera starts. If
  the patient refuses, the device has no fix, or nobody answers the prompt within 12 seconds,
  the photo is still taken and the record says why there is no position (`denied`,
  `unavailable`, `timeout`, `unsupported`). The browser's own geolocation timeout only starts
  after the prompt is answered, hence the separate hard deadline.
- The position is **what the device reported**, not a verified location (it can be spoofed),
  and the review screen labels it "Location (device-reported)" with its accuracy radius.
- Sent as `X-Capture-Location` (JSON) with the photo. `parseCaptureLocation` accepts only real
  numbers in range; a missing or malformed coordinate is stored as "no tag", never as 0,0. An
  out-of-range accuracy and a fix time more than a day from server time are dropped and the
  rest kept. Coordinates are rounded to 6 decimals (about 0.1 m).
- The stored JPEG gets a stamp band **below** the picture (so it never covers the face):
  "ACE Results Portal · result opened", date/time with offset, `Lat … Long … ±… m` or the
  reason there is none, and the document title.
- Identity review shows the tag per photo with an "Open map" link (OpenStreetMap, opened by the
  reviewer only; nothing is sent to a map service by the app).
- Migration `033_capture_location_and_portal_settings.sql` adds the five columns and a CHECK
  that a `captured` status always has both coordinates in range and the other statuses have
  none. Until it runs, photos are stored without the tag (detected by `COL_LENGTH`).

**Patient Messages switch.** Goal: administrators decide whether patients have Messages.
Patients are not a staff role in the permission matrix, so this is a hospital-wide switch in
Admin → Roles & Permissions → *Patient portal*.

- Server-enforced: every `/portal/messages` route sits behind `portalMessagesGate`, which
  answers 403 `PORTAL_MESSAGES_DISABLED` when the switch is off. `GET /portal/features` tells
  the patient app; the app hides the menu item, the dashboard card and the "Messages" links in
  the doctors popover, and stops polling the unread count. Opening `/portal/messages` directly
  shows "Messages are not available".
- The app shows Messages only after the server has said it is on (no flash of a page that would
  then be refused).
- The value is cached for 30 s per server process; a change made on the same server applies at
  once. A read failure keeps the last known value (on by default).
- `GET`/`PUT /admin/portal-settings`, `super_admin` only, changes audited as `edit`
  (`portal_setting`). Stored in `dbo.portal_settings` (migration 033). Before the migration
  Messages stay on and the switch is shown disabled with the script name.
- Staff and doctor messaging are not affected.

**Admin Identity review.** The admin sidebar linked to the staff page `/identity-review`, which
renders inside the staff layout. It now opens `/admin/identity-review` (super_admin), the same
review content inside the admin layout. The staff route is unchanged for Medical Records.

**Install popup (PWA) on every sign-in, patients and doctors.** The popup used to stop for good
after one "Later". It is now keyed to the sign-in: each login creates a new server session, and
"Later" hides the popup only for that session's public id, so the next login asks again until
the app is installed. Doctors get the same popup (own wording) in the physician layout, but not
on top of a forced password change. A stale "installed" flag is cleared when the browser offers
installation again (it only does that when the app is not installed). One manifest with scope
`/` serves both portals; the installed app opens at `/`, which routes by sign-in.

**Selfie guide.** The camera view is a mirrored portrait preview with an oval face guide, an
animated ring, a scan line and mesh points. It is an alignment aid only: **nothing detects or
recognises a face**, and the copy says "Take a selfie", not "verifying". Animations are off
under `prefers-reduced-motion`.

- Env keys: none.
- Tests: `test-portal-switches-and-location` (13): location parsing (no invented coordinates,
  dropped accuracy/time), review formatting, stamp/header wiring, migration 033 shape, the
  Messages gate with the switch off and on, auth on the new endpoints, the hidden menu and
  stopped polling, admin Identity review layout, and the per-sign-in install popup.

---

## Consolidated operator runbook (all four workstreams)

Do these in order. Nothing here is run by the application.

1. **SSMS, against `ACE_ResultsPortal` only**, in this order:
   1. `docs/migration/sql/030_auth_sessions_origin.sql`
   2. `docs/migration/sql/031_identity_captures.sql`
   3. `docs/migration/sql/032_patient_identity_documents.sql`
   4. `docs/migration/sql/033_capture_location_and_portal_settings.sql`
   Each is idempotent; re-running is harmless. None touches LiveDB_ACE.
2. **Append to `E:\ACERPTS\app\.env`** (all optional; these are the recommended lines — use
   your own absolute paths on the data drive, outside `RESULT_STORAGE_ROOT`):
   ```
   IDENTITY_EVIDENCE_ROOT=<absolute path, e.g. a sibling folder "identity-evidence">
   IDENTITY_DOCUMENT_ROOT=<absolute path, e.g. a sibling folder "identity-documents">
   ```
   Keys that may be left unset (defaults shown in each workstream):
   `TRUST_PROXY_ADDRESSES`, `ORIGIN_PEER_GUARD_MODE`, `IDENTITY_CAPTURE_MAX_BYTES`,
   `IDENTITY_CAPTURE_RETENTION_DAYS`, `IDENTITY_DOCUMENT_MAX_BYTES`,
   `IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS`, `IDENTITY_DOCUMENT_REJECTED_RETENTION_DAYS`.
3. **Deploy** this branch with the deploy tool and **restart** the service (the API detects the
   new columns and tables at startup).
4. **Smoke test** (≈10 minutes):
   1. Patient on a phone: unlock a result → selfie step with the oval guide appears → allow
      location → *Take photo* → *Use this photo* → result opens full screen. *Close* → the
      code is asked again. Unlock another and refuse location → the photo is still accepted.
   2. Leave the document open 15 minutes → it closes and asks for the code again.
   3. Register a test patient: verify → ID front/back → account → sign-in shows "ID review in
      progress".
   4. Medical Records → *Identity review*: *ID documents* shows the test patient; open images,
      approve → test patient can sign in. *Result-open photos* for the first patient shows both
      photos, one with a location and map link and one "Not shared (permission denied)".
   5. Admin → Roles & Permissions → *Patient portal* → turn Messages off → the patient's
      Messages menu disappears within a minute; turn it back on.
5. **After one full working day**, read the service log for `origin_peer_guard_observed`
   (workstream 1). When satisfied, append `ORIGIN_PEER_GUARD_MODE=enforce` to
   `E:\ACERPTS\app\.env` and restart. That is the only network-facing flip, and it is
   deliberately a separate step.
6. Tell staff the release notes in workstreams 2 and 4.

---
