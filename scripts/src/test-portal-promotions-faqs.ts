/**
 * Patient-portal Promotions and Updates + FAQs, and the admin screens that feed them.
 * Source-contract tests only: no live database, no DDL/DML, no HTTP.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

const ADMIN_ROUTE = "artifacts/api-server/src/routes/admin.ts";
const PORTAL_ROUTE = "artifacts/api-server/src/routes/portal.ts";
const FORMATTERS = "artifacts/api-server/src/lib/formatters.ts";
const PROMOTION_REPO = "lib/db/src/repos/promotions.ts";
const FAQ_REPO = "lib/db/src/repos/faqs.ts";
const PROMOTION_MIGRATION = "docs/migration/sql/036_create_portal_promotions.sql";
const FAQ_MIGRATION = "docs/migration/sql/037_create_portal_faqs.sql";
const SPEC = "lib/api-spec/openapi.yaml";
const CLIENT = "artifacts/ace-results-portal/src/lib/admin-api.ts";
const DASHBOARD = "artifacts/ace-results-portal/src/pages/portal/dashboard.tsx";
const ADMIN_PROMOTIONS_PAGE = "artifacts/ace-results-portal/src/pages/admin/promotions.tsx";
const ADMIN_FAQS_PAGE = "artifacts/ace-results-portal/src/pages/admin/faqs.tsx";
const APP = "artifacts/ace-results-portal/src/App.tsx";
const ADMIN_LAYOUT = "artifacts/ace-results-portal/src/components/layout/admin-layout.tsx";
const IMAGE_LIB = "artifacts/ace-results-portal/src/lib/doctor-photo.ts";

test("promotions and faqs are created by manual migrations 036 and 037 only", () => {
  for (const [file, table, cols] of [
    [PROMOTION_MIGRATION, "dbo.promotions", /image_data_url\s+NVARCHAR\(MAX\) NOT NULL/],
    [FAQ_MIGRATION, "dbo.faqs", /answer\s+NVARCHAR\(2000\) NOT NULL/],
  ] as const) {
    const sql = read(file);
    assert.match(sql, /MANUAL EXECUTION ONLY/);
    assert.match(sql, /USE \[ACE_ResultsPortal\];/);
    assert.match(sql, /IF DB_NAME\(\) <> N'ACE_ResultsPortal'/);
    assert.match(sql, new RegExp(`CREATE TABLE ${table.replace(".", "\\.")} \\(`));
    assert.match(sql, cols, `${file} declares its payload column`);
    assert.match(sql, /is_active\s+BIT NOT NULL/);
    assert.match(sql, /sort_order\s+INT NOT NULL/);
    assert.equal(sql.includes("LiveDB_ACE;"), false, "must never target the read-only HIS database");
    assert.equal(sql.includes("ShanScheduler;"), false);
  }

  for (const repo of [read(PROMOTION_REPO), read(FAQ_REPO)]) {
    assert.equal(/CREATE TABLE|ALTER TABLE|DROP TABLE/.test(repo), false, "no runtime DDL");
  }
});

test("the repos read a missing table as absent and order the list by sort_order", () => {
  const promotions = read(PROMOTION_REPO);
  assert.match(promotions, /OBJECT_ID\(N'dbo\.promotions', N'U'\)/);
  assert.match(promotions, /ORDER BY sort_order ASC, id ASC/);
  assert.match(promotions, /\$\{activeOnly \? "WHERE is_active = 1" : ""\}/);
  assert.match(promotions, /if \(!\(await tableExists\(\)\)\) return \[\];/, "the portal hides the carousel when 036 is unrun");
  assert.match(promotions, /OUTPUT INSERTED\./);
  assert.match(promotions, /updated_at = SYSDATETIMEOFFSET\(\)/);

  const faqs = read(FAQ_REPO);
  assert.match(faqs, /OBJECT_ID\(N'dbo\.faqs', N'U'\)/);
  assert.match(faqs, /ORDER BY sort_order ASC, id ASC/);
  assert.match(faqs, /\$\{activeOnly \? "WHERE is_active = 1" : ""\}/);
  assert.match(faqs, /if \(!\(await tableExists\(\)\)\) return \[\];/);
});

test("admin promotion and FAQ endpoints are super_admin only and fail closed without the tables", () => {
  const route = read(ADMIN_ROUTE);
  for (const [prefix, missing, migration] of [
    ["promotions", "PROMOTIONS_MISSING_MESSAGE", "036_create_portal_promotions.sql"],
    ["faqs", "FAQS_MISSING_MESSAGE", "037_create_portal_faqs.sql"],
  ] as const) {
    const calls =
      route.match(new RegExp(`router\\.(get|post|patch|delete)\\("/admin/${prefix}[^"]*"[^\\n]*`, "g")) ?? [];
    assert.equal(calls.length, 4, `${prefix}: GET/POST collection and PATCH/DELETE item`);
    for (const call of calls) {
      assert.match(call, /requireAuth/);
      assert.match(call, /requireRole\("super_admin"\)/);
    }
    assert.equal(
      (route.match(new RegExp(missing, "g")) ?? []).length,
      5,
      `${prefix}: 4 guards + definition`,
    );
    assert.match(route, new RegExp(`res\\.status\\(503\\)\\.json\\(\\{ error: ${missing} \\}\\)`));
    assert.match(route, new RegExp(`docs/migration/sql/${migration}`), "the 503 names the SQL file to run");
  }
});

test("a promotion slide cannot exist without its image and both inputs are length-capped", () => {
  const route = read(ADMIN_ROUTE);
  assert.match(route, /const MAX_PROMOTION_IMAGE_LEN = 1_500_000;/);
  assert.match(route, /const MAX_PROMOTION_TITLE_LEN = 150;/);
  assert.match(route, /const MAX_FAQ_QUESTION_LEN = 300;/);
  assert.match(route, /const MAX_FAQ_ANSWER_LEN = 2_000;/);
  assert.match(route, /function parseRequiredImageInput\(\s*raw: unknown,\s*label: string,\s*\)/);
  assert.equal(route.includes("parseOptionalImageInput"), false, "image is mandatory, not nullable");
  assert.match(route, /\(jpeg\|jpg\|png\|webp\);base64,/);
  assert.match(route, /parseRequiredImageInput\(req\.body\?\.imageDataUrl, "Promotion image"\)/);
});

test("portal reads only active slides and questions and requires a patient session", () => {
  const route = read(PORTAL_ROUTE);
  const promotions = route.slice(route.indexOf('router.get("/portal/promotions"'));
  assert.match(promotions.slice(0, 700), /requirePortalAuth/);
  assert.match(promotions, /listPromotions\(\{ activeOnly: true \}\)/);

  const faqs = route.slice(route.indexOf('router.get("/portal/faqs"'));
  assert.match(faqs.slice(0, 700), /requirePortalAuth/);
  assert.match(faqs, /listFaqs\(\{ activeOnly: true \}\)/);

  assert.equal(route.includes('router.post("/portal/promotions"'), false, "patients cannot author slides");
  assert.equal(route.includes('router.post("/portal/faqs"'), false, "patients cannot author FAQs");
});

test("responses are camelCase through one formatter per row", () => {
  const formatters = read(FORMATTERS);
  assert.match(formatters, /export function formatPromotion\(p: Promotion\) \{/);
  assert.match(formatters, /imageDataUrl: p\.imageDataUrl,/);
  assert.match(formatters, /createdAt: p\.createdAt\.toISOString\(\),/);
  assert.match(formatters, /export function formatFaq\(f: Faq\) \{/);
  assert.match(formatters, /isActive: f\.isActive,/);

  const route = read(PORTAL_ROUTE);
  assert.match(route, /rows\.map\(formatPromotion\)/);
  assert.match(route, /rows\.map\(formatFaq\)/);
});

test("openapi documents every new route with the right auth and required fields", () => {
  const spec = read(SPEC);
  for (const p of [
    "/portal/promotions",
    "/portal/faqs",
    "/admin/promotions",
    "/admin/promotions/{id}",
    "/admin/faqs",
    "/admin/faqs/{id}",
  ]) {
    assert.match(spec, new RegExp(`^  ${p.replace(/[{}]/g, (m) => `\\${m}`)}:`, "m"), `${p} is documented`);
  }
  assert.match(spec, /PromotionsMissing:/);
  assert.match(spec, /FaqsMissing:/);
  assert.match(spec, /required:\s*\[id, title, imageDataUrl, isActive, sortOrder, createdAt, updatedAt\]/);
  assert.match(spec, /required:\s*\[id, question, answer, isActive, sortOrder, createdAt, updatedAt\]/);
  const portalBlock = spec.slice(spec.indexOf("  /portal/promotions:"));
  assert.match(portalBlock.slice(0, 1400), /portalBearer/);
  const adminBlock = spec.slice(spec.indexOf("  /admin/promotions:"));
  assert.match(adminBlock.slice(0, 1400), /staffBearer/);
});

test("the SPA talks to the routes through typed client functions", () => {
  const client = read(CLIENT);
  for (const fn of [
    "fetchAdminPromotions",
    "createAdminPromotion",
    "updateAdminPromotion",
    "deleteAdminPromotion",
    "fetchPortalPromotions",
    "fetchAdminFaqs",
    "createAdminFaq",
    "updateAdminFaq",
    "deleteAdminFaq",
    "fetchPortalFaqs",
  ]) {
    assert.match(client, new RegExp(`export function ${fn}\\(`), `${fn} exists`);
  }
  assert.match(client, /export type PromotionItem = \{/);
  assert.match(client, /export type FaqItem = \{/);
});

test("banners follow one standard size instead of accepting any picture", () => {
  const lib = read(IMAGE_LIB);
  assert.match(lib, /export function fileToPhotoDataUrl\(file: File\) \{\s*return fileToImageDataUrl\(file, 512\);/);

  // The carousel frame and the upload contract are the same 16:9 shape, so nothing is silently cropped.
  assert.match(lib, /export const BANNER_WIDTH = 1600;/);
  assert.match(lib, /export const BANNER_HEIGHT = 900;/);
  assert.match(lib, /export const BANNER_SPEC = `\$\{BANNER_WIDTH\} × \$\{BANNER_HEIGHT\} px \(16:9\)`;/);
  assert.match(lib, /const MIN_BANNER_SOURCE_WIDTH = 1200;/);
  assert.match(lib, /const MIN_BANNER_SOURCE_HEIGHT = 675;/);
  assert.match(lib, /canvas\.width = BANNER_WIDTH;/);
  assert.match(lib, /canvas\.height = BANNER_HEIGHT;/);
  assert.match(lib, /aspect < MIN_BANNER_SOURCE_ASPECT \|\| aspect > MAX_BANNER_SOURCE_ASPECT/);
  assert.match(lib, /if \(file\.size > 5 \* 1024 \* 1024\)/);

  const page = read(ADMIN_PROMOTIONS_PAGE);
  assert.match(page, /fileToBannerDataUrl/);
  assert.match(page, /BANNER_SPEC/, "the admin is told the size before uploading");
});

test("the admin screens exist and are reachable only by super_admin", () => {
  const promotions = read(ADMIN_PROMOTIONS_PAGE);
  assert.match(promotions, /export default function AdminPromotionsPage/);
  assert.match(promotions, /\["admin-promotions"\]/);
  assert.match(promotions, /\["portal-promotions"\]/, "the portal carousel refreshes after an edit");

  const faqs = read(ADMIN_FAQS_PAGE);
  assert.match(faqs, /export default function AdminFaqsPage/);
  assert.match(faqs, /\["admin-faqs"\]/);
  assert.match(faqs, /\["portal-faqs"\]/);

  const app = read(APP);
  assert.match(app, /<Route path="\/admin\/promotions">\{\(\) => <RoleRoute component=\{AdminPromotionsPage\} roles=\{\["super_admin"\]\}/);
  assert.match(app, /<Route path="\/admin\/faqs">\{\(\) => <RoleRoute component=\{AdminFaqsPage\} roles=\{\["super_admin"\]\}/);

  const nav = read(ADMIN_LAYOUT);
  assert.match(nav, /href: "\/admin\/promotions", label: "Promotions and Updates"/);
  assert.match(nav, /href: "\/admin\/faqs", label: "FAQs"/);
});

test("the patient card keeps Date of Birth and links appointments to their own page", () => {
  const dashboard = read(DASHBOARD);
  assert.match(dashboard, /lg:grid-cols-\[minmax\(0,1\.25fr\)_minmax\(0,1fr\)_minmax\(0,1fr\)\]/);
  assert.match(dashboard, /<AssignedDoctorsSummary/);
  assert.match(dashboard, /DOB: /, "date of birth stays beside the name");
  assert.match(dashboard, /\{formatPortalDate\(patient\.dateOfBirth\)\}/);

  assert.equal(dashboard.includes("Edit Profile"), false, "moved to the account menu");
  assert.equal(dashboard.includes("PatientAccountDialog"), false);
  assert.equal(dashboard.includes("Latest Result"), false);
  assert.equal(dashboard.includes("latestResultLabel"), false);
  assert.equal(dashboard.includes("Sex —"), false, "no sex/gender column exists, so the placeholder was removed");
  assert.equal(dashboard.includes("Need Help"), false, "the navbar already offers Help & Support");
  assert.equal(dashboard.includes("ContactSupportDialog"), false);

  assert.match(dashboard, /const featuredAppointment = todaysAppointments\[0\] \?\? nextAppointment;/);

  const card = dashboard.slice(
    dashboard.indexOf("{/* Patient identity card */}"),
    dashboard.indexOf("{/* Right column */}"),
  );
  assert.match(card, /Appointments/, "appointments now live inside the patient card");
  assert.match(card, /formatPortalLongDate\(featuredAppointment\.date\)/);
  assert.match(card, /href="\/portal\/appointments"/, "many appointments go to the Appointments page");
  assert.equal(card.includes('id="portal-appointments"'), false, "the sidebar appointments panel is gone");
});

test("promotions render as a carousel and FAQ answers open in a dialog", () => {
  const dashboard = read(DASHBOARD);
  assert.match(dashboard, /Promotions and Updates/);
  assert.match(dashboard, /Stay informed about our latest promos, health programs, and announcements\./);
  assert.match(dashboard, /Find answers to common questions about your account, results, appointments, and/);
  assert.match(dashboard, /fetchPortalPromotions/);
  assert.match(dashboard, /fetchPortalFaqs/);
  assert.match(dashboard, /aria-label="Previous promotion"/);
  assert.match(dashboard, /aria-label="Next promotion"/);
  assert.match(dashboard, /window\.setInterval\(/, "the carousel advances on its own");
  assert.match(dashboard, /const PROMOTION_AUTO_ADVANCE_MS = 7000;/);
  assert.match(dashboard, /alt=\{promotions\[safePromotionIndex\]\.title\}/, "slide text is reachable without the image");

  assert.match(dashboard, /function FaqAnswerDialog/);
  assert.match(dashboard, /onClick=\{\(\) => setFaqAnswer\(faq\)\}/);
  assert.match(dashboard, /whitespace-pre-line/);
  assert.equal(
    /setFaqAnswer\(faq\)[\s\S]{0,400}faq\.answer/.test(dashboard.slice(0, dashboard.indexOf("function FaqAnswerDialog"))),
    false,
    "a question row must not render its answer inline",
  );
  assert.match(dashboard, /href="\/portal\/faqs"/, "the dashboard sends the full list to its own page");
  assert.equal(dashboard.includes("FaqAllDialog"), false, "superseded by the FAQs page");
  assert.match(dashboard, /function PromotionGalleryDialog/);

  // The banner frame is the same 16:9 the uploader enforces. The FAQ panel shows a fixed three questions
  // and no scroll container: its own height never depends on how many questions the admin published, so it
  // cannot stretch the column and resize the Our Doctors card beside it. The rest are on the FAQs page.
  assert.equal(dashboard.includes("aspect-[16/7]"), false, "the compressed frame is gone");
  assert.match(dashboard, /aspect-\[16\/9\]/);
  assert.match(dashboard, /const FAQ_PREVIEW_COUNT = 3;/);
  assert.match(dashboard, /portalFaqs\.slice\(0, FAQ_PREVIEW_COUNT\)/);
  assert.match(dashboard, /<ul className="divide-y divide-\[#DFE9E4\] rounded-xl border border-\[#DFE9E4\]">/);
  assert.equal(
    /<ul[^>]*overflow-y-auto/.test(dashboard),
    false,
    "the preview list must not scroll — View All already reaches every question",
  );
  assert.equal(dashboard.includes("max-h-[84px]"), false, "the two-row scroll box is superseded by the fixed count");
  assert.match(dashboard, /className="flex min-h-0 flex-1 flex-col[^"]*"/, "the FAQ card fills the column");
});
