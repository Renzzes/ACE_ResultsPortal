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

---

## Operator runbook (what to click, in order)

Filled in per workstream below; the consolidated order is at the end of this file.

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
