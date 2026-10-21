/**
 * Patient Portal access expiry for results (set in Admin > Results Management).
 * Expired results are hidden from the patient and cannot be unlocked or downloaded there.
 * Staff and doctor access is unaffected.
 */
import { resultPortalExpiryRepo, type ResultPortalExpiry, type ResultRow } from "@workspace/db";

const DAY_MS = 24 * 60 * 60 * 1000;
const SCHEMA_CACHE_MS = 60_000;

export const PORTAL_EXPIRY_SCHEMA_MESSAGE =
  "Result expiry is not set up yet. Run docs/migration/sql/022_result_portal_expiry.sql against ACE_ResultsPortal.";

export const RESULT_PORTAL_EXPIRED_ERROR =
  "Online access to this result has expired. Contact ACE Medical Center Cebu for a copy.";

let schemaCache: { ready: boolean; at: number } | null = null;

export async function portalExpirySchemaReady(): Promise<boolean> {
  if (schemaCache && Date.now() - schemaCache.at < SCHEMA_CACHE_MS) return schemaCache.ready;
  const ready = await resultPortalExpiryRepo.schemaReady();
  schemaCache = { ready, at: Date.now() };
  return ready;
}

export function resetPortalExpirySchemaCacheForTests(): void {
  schemaCache = null;
}

/** Exact date wins; otherwise duration counts from the release date (no release yet → no expiry). */
export function effectivePortalExpiry(
  result: Pick<ResultRow, "dateReleased">,
  rule: Pick<ResultPortalExpiry, "durationDays" | "expiresAt"> | undefined,
): Date | null {
  if (!rule) return null;
  if (rule.expiresAt) return rule.expiresAt;
  if (rule.durationDays != null && result.dateReleased) {
    return new Date(result.dateReleased.getTime() + rule.durationDays * DAY_MS);
  }
  return null;
}

export function isPortalExpiredAt(expiry: Date | null, now: Date = new Date()): boolean {
  return expiry != null && expiry.getTime() <= now.getTime();
}

export async function loadPortalExpiryRules(resultIds: number[]): Promise<Map<number, ResultPortalExpiry>> {
  if (resultIds.length === 0 || !(await portalExpirySchemaReady())) return new Map();
  return resultPortalExpiryRepo.listForResults(resultIds);
}

export async function isResultPortalExpired(
  result: Pick<ResultRow, "id" | "dateReleased">,
  now: Date = new Date(),
): Promise<boolean> {
  const rules = await loadPortalExpiryRules([result.id]);
  return isPortalExpiredAt(effectivePortalExpiry(result, rules.get(result.id)), now);
}

/** Drops results whose portal access has expired. */
export async function filterPortalUnexpired<T extends Pick<ResultRow, "id" | "dateReleased">>(
  rows: T[],
  now: Date = new Date(),
): Promise<T[]> {
  const rules = await loadPortalExpiryRules(rows.map((row) => row.id));
  if (rules.size === 0) return rows;
  return rows.filter((row) => !isPortalExpiredAt(effectivePortalExpiry(row, rules.get(row.id)), now));
}

export type ParsedExpiryRequest =
  | {
      ok: true;
      target: { all: true } | { all: false; resultIds: number[] };
      rule: { durationDays: number | null; expiresAt: Date | null };
    }
  | { ok: false; error: string };

const MAX_SELECTED = 5000;

export function parsePortalExpiryRequest(body: unknown, now: Date = new Date()): ParsedExpiryRequest {
  const input = (body ?? {}) as Record<string, unknown>;
  let target: { all: true } | { all: false; resultIds: number[] };
  if (input.allResults === true) {
    target = { all: true };
  } else {
    const raw = Array.isArray(input.resultIds) ? input.resultIds : [];
    const ids = [...new Set(raw.map((value) => Number(value)))].filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return { ok: false, error: "Select at least one result." };
    if (ids.length > MAX_SELECTED) return { ok: false, error: `Select at most ${MAX_SELECTED} results at a time, or apply to all results.` };
    target = { all: false, resultIds: ids };
  }

  const days = input.durationDays;
  const at = input.expiresAt;
  if (days != null && at != null) return { ok: false, error: "Choose either a duration or an exact date, not both." };
  if (days != null) {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 3650) return { ok: false, error: "Duration must be between 1 and 3650 days." };
    return { ok: true, target, rule: { durationDays: n, expiresAt: null } };
  }
  if (at != null) {
    const date = new Date(String(at));
    if (Number.isNaN(date.getTime())) return { ok: false, error: "Enter a valid expiry date." };
    if (date.getTime() <= now.getTime()) return { ok: false, error: "The expiry date must be in the future." };
    return { ok: true, target, rule: { durationDays: null, expiresAt: date } };
  }
  return { ok: true, target, rule: { durationDays: null, expiresAt: null } };
}
