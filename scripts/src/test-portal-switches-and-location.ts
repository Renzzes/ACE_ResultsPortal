/**
 * Location tag on result-open photos, the admin switch for patient Messages, the admin-side
 * Identity Review page, and the per-sign-in install popup. No database is used: HTTP checks
 * stop at authentication, the Messages gate runs with an injected setting, and the install
 * logic runs against in-memory storage.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

process.env.JWT_SECRET = "test-jwt-secret-portal-switches-0123456789abcdef";

const capture = await import("../../artifacts/api-server/src/lib/identity-capture.ts");
const features = await import("../../artifacts/api-server/src/lib/portal-features.ts");
const auth = await import("../../artifacts/api-server/src/lib/auth.ts");

const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
});

// ------------------------------------------------------------ location tag

const NOW = new Date("2026-11-11T08:00:00Z");
const tag = (value: unknown) => capture.parseCaptureLocation(JSON.stringify(value), NOW);

test("a reported position is kept as the device reported it, to six decimals", () => {
  assert.deepEqual(
    tag({ status: "captured", latitude: 10.3156789123, longitude: 123.8854321987, accuracy: 24.6, at: "2026-11-11T07:59:30Z" }),
    {
      status: "captured",
      latitude: 10.315679,
      longitude: 123.885432,
      accuracyM: 25,
      recordedAt: new Date("2026-11-11T07:59:30Z"),
    },
  );
});

test("no position is ever invented from missing or malformed coordinates", () => {
  assert.equal(tag({ status: "captured", latitude: null, longitude: null }), null, "null is not 0,0");
  assert.equal(tag({ status: "captured", latitude: "10.3", longitude: "123.9" }), null, "strings are not coordinates");
  assert.equal(tag({ status: "captured", latitude: 91, longitude: 0 }), null);
  assert.equal(tag({ status: "captured", latitude: 0, longitude: -181 }), null);
  assert.equal(tag({ status: "captured", longitude: 123.9 }), null);
  assert.equal(capture.parseCaptureLocation("{not json", NOW), null);
  assert.equal(capture.parseCaptureLocation(undefined, NOW), null);
  assert.equal(capture.parseCaptureLocation(["{}"], NOW), null, "repeated header");
  assert.equal(capture.parseCaptureLocation(`{"status":"denied","pad":"${"x".repeat(300)}"}`, NOW), null);
  assert.equal(tag({ status: "somewhere" }), null);
});

test("accuracy and fix time are dropped, not guessed, when they cannot be trusted", () => {
  const base = { status: "captured", latitude: 10.3, longitude: 123.9 };
  assert.equal(tag({ ...base, accuracy: null })?.accuracyM, null, "null accuracy is not 0 m");
  assert.equal(tag({ ...base, accuracy: -5 })?.accuracyM, null);
  assert.equal(tag({ ...base, accuracy: 250_000 })?.accuracyM, null);
  assert.equal(tag({ ...base, at: "2026-11-09T08:00:00Z" })?.recordedAt, null, "more than a day old");
  assert.equal(tag({ ...base, at: "yesterday" })?.recordedAt, null);
  assert.equal(tag({ ...base })?.latitude, 10.3, "the position itself is still kept");
});

test("a refused or failed location is recorded as such, with no coordinates", () => {
  for (const status of ["denied", "unavailable", "timeout", "unsupported"] as const) {
    assert.deepEqual(tag({ status, latitude: 10, longitude: 120 }), {
      status,
      latitude: null,
      longitude: null,
      accuracyM: null,
      recordedAt: null,
    });
  }
});

test("the review shows the location tag, and none for older records", () => {
  const base = {
    id: 1, grantId: "GRANTGRANTGRANTGRANT01", patientId: 7, patientHisId: "HIS-7", resultId: 42,
    resultLabel: "Laboratory · cbc.pdf", sessionPublicId: null, status: "captured" as const, declineReason: null,
    fileKey: "captures/2026/11/" + "a".repeat(32) + ".sealed", sha256: null, sizeBytes: null,
    unlockIpAddress: "203.0.113.9", unlockUserAgent: null, captureIpAddress: null, captureUserAgent: null,
    unlockedAt: NOW, resolvedAt: NOW, imagePurgedAt: null,
  };
  const located = capture.formatIdentityCaptureForReview({
    ...base,
    location: { status: "captured", latitude: 10.3, longitude: 123.9, accuracyM: 20, recordedAt: NOW },
  });
  assert.deepEqual(located.location, {
    status: "captured", latitude: 10.3, longitude: 123.9, accuracyM: 20, recordedAt: NOW.toISOString(),
  });
  assert.equal(capture.formatIdentityCaptureForReview({ ...base, location: null }).location, null);

  const page = read("artifacts/ace-results-portal/src/pages/staff/identity-review.tsx");
  assert.match(page, /<LocationCell location=\{row\.location\} \/>/);
  assert.match(page, /Location \(device-reported\)/);
});

test("the photo carries the location header and a stamp band, and never waits on it forever", () => {
  const route = read("artifacts/api-server/src/routes/portal.ts");
  assert.match(route, /location: parseCaptureLocation\(req\.headers\[CAPTURE_LOCATION_HEADER\]\)/);
  const client = read("artifacts/ace-results-portal/src/lib/portal-results-access.ts");
  assert.match(client, /"X-Capture-Location": JSON\.stringify\(location\)/);

  const dialog = read("artifacts/ace-results-portal/src/components/portal/identity-capture-dialog.tsx");
  assert.match(dialog, /window\.setTimeout\(\(\) => resolve\(\{ status: "timeout" \}\), LOCATION_TIMEOUT_MS \+ 2_000\)/);
  assert.match(dialog, /error\.code === error\.PERMISSION_DENIED \? "denied"/);
  assert.match(dialog, /locationStampLine\(location\)/);
  assert.match(dialog, /<FaceGuide \/>/);
  assert.match(dialog, /nothing here detects or recognises a face/, "the guide does not claim face recognition");
});

test("migration 033 adds the tag and the switch table idempotently, and only to the portal database", () => {
  const sql = read("docs/migration/sql/033_capture_location_and_portal_settings.sql");
  assert.match(sql, /USE \[ACE_ResultsPortal\]/);
  assert.doesNotMatch(sql, /USE \[LiveDB_ACE\]/);
  for (const column of ["location_status", "latitude", "longitude", "location_accuracy_m", "location_recorded_at"]) {
    assert.match(sql, new RegExp(`COL_LENGTH\\(N'dbo\\.identity_captures', N'${column}'\\) IS NULL`));
  }
  assert.match(sql, /latitude IS NOT NULL AND longitude IS NOT NULL/, "a captured status always has coordinates");
  assert.match(sql, /IF OBJECT_ID\(N'dbo\.portal_settings', N'U'\) IS NULL/);
  assert.match(sql, /setting_key IN \(N'patient_messages_enabled'\)/);
});

// ------------------------------------------------------------ patient Messages switch

test("when the switch is off every patient Messages call is refused; when on it passes through", async () => {
  let enabled = false;
  const gate = features.portalMessagesGate(async () => enabled);
  const run = async () => {
    const sent: { status?: number; body?: unknown; next: boolean } = { next: false };
    const res = {
      status(code: number) {
        sent.status = code;
        return res;
      },
      json(body: unknown) {
        sent.body = body;
        return res;
      },
    };
    await gate({} as never, res as never, () => {
      sent.next = true;
    });
    return sent;
  };

  const off = await run();
  assert.equal(off.status, 403);
  assert.equal((off.body as { code: string }).code, "PORTAL_MESSAGES_DISABLED");
  assert.equal(off.next, false);

  enabled = true;
  const on = await run();
  assert.equal(on.next, true);
  assert.equal(on.status, undefined);
});

test("the switch is wired to the patient Messages API, the feature endpoint and the admin screen", async () => {
  const messages = read("artifacts/api-server/src/routes/portal-messages.ts");
  const gate = messages.indexOf('router.use("/portal/messages", portalMessagesGate())');
  assert.ok(gate > 0, "gate mounted");
  assert.ok(gate < messages.indexOf('router.get("/portal/messages'), "gate runs before every Messages route");

  const admin = read("artifacts/api-server/src/routes/admin.ts");
  assert.match(admin, /router\.get\("\/admin\/portal-settings", requireAuth, requireRole\("super_admin"\)/);
  assert.match(admin, /router\.put\("\/admin\/portal-settings", requireAuth, requireRole\("super_admin"\)/);
  assert.match(admin, /operation: "portal_setting"/, "changes are audited");

  const { default: app } = await import("../../artifacts/api-server/src/app.ts");
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const portalToken = auth.signPortalToken({ patientId: 7, patientHisId: "HIS-7" });
  assert.equal((await fetch(`${base}/api/portal/features`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/portal-settings`)).status, 401);
  assert.equal(
    (await fetch(`${base}/api/admin/portal-settings`, { headers: { Authorization: `Bearer ${portalToken}` } })).status,
    401,
    "a patient token cannot read the switches",
  );
  assert.equal(
    (
      await fetch(`${base}/api/admin/portal-settings`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${portalToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ patientMessagesEnabled: false }),
      })
    ).status,
    401,
    "a patient token cannot change the switches",
  );

  const roles = read("artifacts/ace-results-portal/src/pages/admin/roles.tsx");
  assert.match(roles, /<PatientPortalPermissions \/>/);
  assert.match(roles, /onCheckedChange=\{\(next\) => save\.mutate\(next\)\}/);
});

test("the patient portal hides Messages, and stops polling it, when it is switched off", () => {
  const layout = read("artifacts/ace-results-portal/src/components/layout/patient-layout.tsx");
  assert.match(layout, /NAV\.filter\(\(item\) => messagesEnabled \|\| item\.href !== "\/portal\/messages"\)/);
  assert.match(layout, /enabled: Boolean\(portalAuth\.token\) && messages\.enabled/);

  const dashboard = read("artifacts/ace-results-portal/src/pages/portal/dashboard.tsx");
  assert.equal((dashboard.match(/enabled: messages\.enabled/g) ?? []).length, 2, "unread and threads queries");
  assert.match(dashboard, /\{messages\.enabled \? \(/);

  const page = read("artifacts/ace-results-portal/src/pages/portal/messages.tsx");
  assert.match(page, /if \(messages\.enabled\) return <PortalMessagesContent \/>;/);
  assert.match(page, /Messages are not available/);

  const comms = read("artifacts/ace-results-portal/src/lib/comms-api.ts");
  assert.match(comms, /enabled: query\.data\?\.messages === true/, "hidden until the server confirms it is on");
});

// ------------------------------------------------------------ admin Identity Review

test("Identity Review opened from the admin dashboard stays in the admin layout", () => {
  const app = read("artifacts/ace-results-portal/src/App.tsx");
  assert.match(app, /path="\/admin\/identity-review"[^\n]*roles=\{\["super_admin"\]\}/);
  assert.equal((app.match(/path="\/admin\/identity-review"/g) ?? []).length, 1);

  const page = read("artifacts/ace-results-portal/src/pages/admin/identity-review.tsx");
  assert.match(page, /<AdminLayout/);
  assert.match(page, /<IdentityReviewContent \/>/);

  const nav = read("artifacts/ace-results-portal/src/components/layout/admin-layout.tsx");
  assert.match(nav, /"\/admin\/identity-review"/);
  assert.doesNotMatch(nav, /href: "\/identity-review"/);
});

// ------------------------------------------------------------ install popup every sign-in

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(key: string) {
    return this.items.has(key) ? this.items.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
}

test("the install popup returns on every new sign-in until the app is installed", async () => {
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const windowListeners = new Map<string, (event: Event) => void>();
  Object.assign(globalThis, {
    localStorage: local,
    sessionStorage: session,
    window: {
      sessionStorage: session,
      matchMedia: () => ({ matches: false }),
      addEventListener: (name: string, listener: (event: Event) => void) => windowListeners.set(name, listener),
    },
  });
  const pwa = await import("../../artifacts/ace-results-portal/src/lib/portal-pwa.ts");
  pwa.initPortalPwaCapture();

  assert.equal(pwa.shouldOfferPortalPwaInstall(), false, "not before anyone has signed in");

  session.setItem("ace_session_public_id", "sign-in-one");
  assert.equal(pwa.shouldOfferPortalPwaInstall(), true, "offered after sign-in");
  pwa.deferPortalPwaInstall();
  assert.equal(pwa.shouldOfferPortalPwaInstall(), false, "Later hides it for this sign-in");
  assert.equal(pwa.shouldShowPortalPwaMenuInstall(), true, "still installable from the menu");

  session.setItem("ace_session_public_id", "sign-in-two");
  assert.equal(pwa.shouldOfferPortalPwaInstall(), true, "the next sign-in asks again");

  pwa.markPortalPwaInstalled();
  assert.equal(pwa.shouldOfferPortalPwaInstall(), false, "never once installed");
  assert.equal(pwa.shouldShowPortalPwaMenuInstall(), false);

  windowListeners.get("beforeinstallprompt")!({ preventDefault() {} } as Event);
  assert.equal(pwa.isPortalPwaInstalled(), false, "the browser offering install again means it was removed");
  assert.equal(pwa.shouldOfferPortalPwaInstall(), true);
});

test("the install popup is mounted for patients and doctors, with wording for each", () => {
  assert.match(read("artifacts/ace-results-portal/src/components/layout/patient-layout.tsx"), /<PortalPwaInstallDialog \/>/);
  const doctor = read("artifacts/ace-results-portal/src/components/layout/doctor-layout.tsx");
  assert.match(doctor, /<PortalPwaInstallDialog audience="doctor" \/>/);
  assert.match(doctor, /mustChangePassword === true \? null/, "not on top of the forced password change");
  const dialog = read("artifacts/ace-results-portal/src/components/portal/pwa-install-dialog.tsx");
  assert.match(dialog, /doctor: "Add this app to your home screen for quicker access to your patients/);
  const manifest = JSON.parse(read("artifacts/ace-results-portal/public/manifest.webmanifest")) as Record<string, string>;
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
});
