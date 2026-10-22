/**
 * Document access code expiry per result (set in Admin > Results Management).
 * A code expires at max(code issued, rule set) + duration days. Results without a rule
 * keep codes that never expire. Expiry only affects Patient Portal unlock/download;
 * staff and doctors are unaffected, and the patient can request a new code.
 */
import { resultAccessCodeExpiryRepo, type ResultAccessCodeExpiryRule, type ResultRow } from "@workspace/db";

const DAY_MS = 24 * 60 * 60 * 1000;
const SCHEMA_CACHE_MS = 60_000;

export const ACCESS_CODE_EXPIRY_PRESETS = [30, 15, 7, 3, 1] as const;
export const MAX_ACCESS_CODE_EXPIRY_DAYS = 365;

export const ACCESS_CODE_EXPIRY_SCHEMA_MESSAGE =
  "Access code expiry is not set up yet. Run docs/migration/sql/022_result_access_code_expiry.sql against ACE_ResultsPortal.";

type CodeFields = Pick<ResultRow, "accessCodeHash" | "accessCodeIssuedAt">;
type Rule = Pick<ResultAccessCodeExpiryRule, "durationDays" | "setAt">;

let schemaCache: { ready: boolean; at: number } | null = null;

export async function accessCodeExpirySchemaReady(): Promise<boolean> {
  if (schemaCache && Date.now() - schemaCache.at < SCHEMA_CACHE_MS) return schemaCache.ready;
  const ready = await resultAccessCodeExpiryRepo.schemaReady();
  schemaCache = { ready, at: Date.now() };
  return ready;
}

/** When the result's current code stops working, or null if it never expires / no code exists. */
export function accessCodeExpiresAt(result: CodeFields, rule: Rule | undefined): Date | null {
  if (!rule || !result.accessCodeHash || !result.accessCodeIssuedAt) return null;
  const start = Math.max(result.accessCodeIssuedAt.getTime(), rule.setAt.getTime());
  return new Date(start + rule.durationDays * DAY_MS);
}

/** Expiry for a code issued at `issuedAt` under this rule (used for emails at issue time). */
export function expiryForNewCode(issuedAt: Date, rule: Rule | undefined): Date | null {
  return rule ? new Date(Math.max(issuedAt.getTime(), rule.setAt.getTime()) + rule.durationDays * DAY_MS) : null;
}

export function isExpiredAt(expiresAt: Date | null, now: Date = new Date()): boolean {
  return expiresAt != null && expiresAt.getTime() <= now.getTime();
}

export async function loadAccessCodeExpiryRules(resultIds: number[]): Promise<Map<number, ResultAccessCodeExpiryRule>> {
  if (resultIds.length === 0 || !(await accessCodeExpirySchemaReady())) return new Map();
  return resultAccessCodeExpiryRepo.listForResults(resultIds);
}

export async function loadAccessCodeExpiryRule(resultId: number): Promise<ResultAccessCodeExpiryRule | undefined> {
  return (await loadAccessCodeExpiryRules([resultId])).get(resultId);
}

export async function resultAccessCodeExpiresAt(result: CodeFields & Pick<ResultRow, "id">): Promise<Date | null> {
  return accessCodeExpiresAt(result, await loadAccessCodeExpiryRule(result.id));
}

/**
 * Gives a newly uploaded result the admin's default code lifetime. Call before the first code
 * is issued so the email can state "Valid until". Never blocks the upload.
 */
export async function applyDefaultAccessCodeExpiry(
  resultId: number,
  uploadedByUserId: number,
  deps: {
    schemaReady: () => Promise<boolean>;
    getDefaultDays: () => Promise<number | null>;
    setForResults: (ids: number[], days: number | null, setBy: number) => Promise<number>;
  } = {
    schemaReady: accessCodeExpirySchemaReady,
    getDefaultDays: resultAccessCodeExpiryRepo.getDefaultDays,
    setForResults: resultAccessCodeExpiryRepo.setForResults,
  },
): Promise<number | null> {
  try {
    if (!(await deps.schemaReady())) return null;
    const days = await deps.getDefaultDays();
    if (days == null) return null;
    await deps.setForResults([resultId], days, uploadedByUserId);
    return days;
  } catch {
    return null;
  }
}

export type ParsedDefaultExpiry = { ok: true; durationDays: number | null } | { ok: false; error: string };

export function parseDefaultExpiryRequest(body: unknown): ParsedDefaultExpiry {
  const raw = ((body ?? {}) as Record<string, unknown>).durationDays;
  if (raw == null) return { ok: true, durationDays: null };
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > MAX_ACCESS_CODE_EXPIRY_DAYS) {
    return { ok: false, error: `Expiry must be a whole number of days from 1 to ${MAX_ACCESS_CODE_EXPIRY_DAYS}.` };
  }
  return { ok: true, durationDays: days };
}

/** "Oct 31, 2026, 7:30 PM" in Philippine time. */
export function formatExpiryForPatient(at: Date): string {
  return at.toLocaleString("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function accessCodeExpiredError(expiresAt: Date): string {
  return `The access code for this document expired on ${formatExpiryForPatient(expiresAt)}. Use Forgot Access Code to request a new one.`;
}

export type ParsedAccessCodeExpiryRequest =
  | {
      ok: true;
      target: { all: true } | { all: false; resultIds: number[] };
      durationDays: number | null;
    }
  | { ok: false; error: string };

const MAX_SELECTED = 5000;

export function parseAccessCodeExpiryRequest(body: unknown): ParsedAccessCodeExpiryRequest {
  const input = (body ?? {}) as Record<string, unknown>;
  let target: { all: true } | { all: false; resultIds: number[] };
  if (input.allResults === true) {
    target = { all: true };
  } else {
    const raw = Array.isArray(input.resultIds) ? input.resultIds : [];
    const ids = [...new Set(raw.map((value) => Number(value)))].filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return { ok: false, error: "Select at least one result." };
    if (ids.length > MAX_SELECTED) {
      return { ok: false, error: `Select at most ${MAX_SELECTED} results at a time, or apply to all results.` };
    }
    target = { all: false, resultIds: ids };
  }
  if (input.durationDays == null) return { ok: true, target, durationDays: null };
  const days = Number(input.durationDays);
  if (!Number.isInteger(days) || days < 1 || days > MAX_ACCESS_CODE_EXPIRY_DAYS) {
    return { ok: false, error: `Expiry must be a whole number of days from 1 to ${MAX_ACCESS_CODE_EXPIRY_DAYS}.` };
  }
  return { ok: true, target, durationDays: days };
}
