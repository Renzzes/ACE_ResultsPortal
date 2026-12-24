/**
 * Local demo tenant: `demo.*` accounts plus a portal populated at live volume, so every list, chart,
 * badge and dialog can be walked through without touching a real record.
 *
 * Two rails, both asserted by test-demo-tenant:
 *   1. The target database is forced over whatever .env says and may never be the live one.
 *   2. LiveDB_ACE and ShanScheduler are never imported, so writing to either is impossible here.
 *
 * Generation is deterministic: the same --scale always yields the same people and documents, so
 * screenshots stay comparable between runs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  closePool,
  ensureStorageReady,
  finalRelativeName,
  getPool,
  initDb,
  loadRootEnv,
  seedPermissionsForDepartment,
  sql,
} from "@workspace/db";

/** One password for every demo account: easy to type, impossible to mistake for a real credential. */
export const DEMO_PASSWORD = "Demo@2026";
/** Every released demo document unlocks with this code. */
export const DEMO_ACCESS_CODE = "ACE-DEMO-2026";
/** The patient account meant for browsing; the other patient logins exist for volume. */
export const DEMO_PATIENT_USERNAME = "demo.patient";
export const DEMO_PATIENT_HIS_ID = "DEMO-PT-0001";
/** Every seeded patient row carries this prefix, which is how cleanup finds them again. */
export const DEMO_HIS_PREFIX = "DEMO-PT-";
/** The live database this script must refuse to write to. */
export const LIVE_DATABASE_NAME = "ACE_ResultsPortal";
export const DEFAULT_DEMO_DATABASE = "ACE_ResultsPortal_Demo";

export type DemoRole =
  | "super_admin" | "medical_records" | "laboratory" | "radiology" | "endoscopy" | "physician" | "patient";

export interface DemoAccountSpec {
  username: string;
  role: DemoRole;
  firstName: string;
  lastName: string;
  email: string;
  specialty?: string;
}

export const DEMO_ACCOUNTS = {
  admin: { username: "demo.admin", role: "super_admin", firstName: "Renato", lastName: "Demojurado", email: "demo.admin@example.com" },
  staff: { username: "demo.staff", role: "medical_records", firstName: "Grace", lastName: "Democracia", email: "demo.staff@example.com" },
  lab: { username: "demo.lab", role: "laboratory", firstName: "Nolan", lastName: "Demonia", email: "demo.lab@example.com" },
  radiology: { username: "demo.rad", role: "radiology", firstName: "Imelda", lastName: "Demonio", email: "demo.rad@example.com" },
  endoscopy: { username: "demo.endo", role: "endoscopy", firstName: "Ramon", lastName: "Demonado", email: "demo.endo@example.com" },
  doctor: { username: "demo.doctor", role: "physician", firstName: "Marisol", lastName: "Demonio", email: "demo.doctor@example.com", specialty: "Internal Medicine" },
  patient: { username: DEMO_PATIENT_USERNAME, role: "patient", firstName: "Maria Elena", lastName: "Demo", email: "demo.patient@example.com" },
} satisfies Record<string, DemoAccountSpec>;

/** Additional physician logins so the assignment pickers and doctor dashboards look staffed. */
export const DEMO_PHYSICIANS: DemoAccountSpec[] = [
  { username: "demo.doc2", role: "physician", firstName: "Eduardo", lastName: "Demonio", email: "demo.doc2@example.com", specialty: "Radiology" },
  { username: "demo.doc3", role: "physician", firstName: "Liza", lastName: "Demoguinto", email: "demo.doc3@example.com", specialty: "Laboratory Medicine" },
  { username: "demo.doc4", role: "physician", firstName: "Teodoro", lastName: "Demonilla", email: "demo.doc4@example.com", specialty: "Cardiology" },
  { username: "demo.doc5", role: "physician", firstName: "Corazon", lastName: "Demonero", email: "demo.doc5@example.com", specialty: "Pulmonology" },
  { username: "demo.doc6", role: "physician", firstName: "Ferdinand", lastName: "Demaoili", email: "demo.doc6@example.com", specialty: "Orthopedics" },
];

export type DemoScaleName = "light" | "realistic" | "heavy";

export interface DemoScale {
  patients: number;
  months: number;
  documentsPerPatient: [number, number];
  /** Share of demo patients that also get a portal login. */
  portalAccountRate: number;
  /** Share of released documents carrying a physician review. */
  reviewRate: number;
  threads: number;
  auditRows: number;
  supportRequests: number;
}

export const DEMO_SCALES: Record<DemoScaleName, DemoScale> = {
  light: { patients: 30, months: 3, documentsPerPatient: [2, 5], portalAccountRate: 0.35, reviewRate: 0.3, threads: 8, auditRows: 80, supportRequests: 6 },
  realistic: { patients: 120, months: 6, documentsPerPatient: [3, 9], portalAccountRate: 0.3, reviewRate: 0.35, threads: 26, auditRows: 320, supportRequests: 24 },
  heavy: { patients: 400, months: 12, documentsPerPatient: [4, 10], portalAccountRate: 0.25, reviewRate: 0.35, threads: 70, auditRows: 900, supportRequests: 60 },
};

/* -------------------------------------------------------------------------- */
/* content pools                                                              */
/* -------------------------------------------------------------------------- */

const GIVEN_NAMES_F = [
  "Maria", "Ana", "Liza", "Grace", "Jhoana", "Kristine", "Rowena", "Cynthia", "Divina", "Evelyn",
  "Florante", "Genoveva", "Hermelinda", "Imelda", "Josephine", "Kathleen", "Lourdes", "Mylene", "Nancy", "Olivia",
  "Patricia", "Queenie", "Rosalie", "Sandra", "Teresita", "Valerie", "Wilhelmina", "Yolanda", "Zara", "Remedios",
];
const GIVEN_NAMES_M = [
  "Antonio", "Benjamin", "Carlo", "Dante", "Eduardo", "Ferdinand", "Gaudencio", "Hernan", "Isidro", "Julius",
  "Kelvin", "Leopoldo", "Manuel", "Nestor", "Oscar", "Prospero", "Reynaldo", "Salvador", "Teodoro", "Ulises",
  "Vicente", "Wilfredo", "Xavier", "Yves", "Zenon", "Rodolfo", "Marlon", "Arnel", "Nonoy", "Boy",
];
const SURNAMES = [
  "Abella", "Baclagan", "Cabahug", "Daus", "Espina", "Fajardo", "Gomez", "Habado", "Iniquez", "Jaucian",
  "Kintanar", "Locsin", "Mahinay", "Naval", "Ompad", "Pastrana", "Quisumbing", "Recamier", "Sarmiento", "Tengon",
  "Uy", "Villarete", "Wong", "Yap", "Zafra", "Arcilla", "Bosch", "Carino", "Del Rosario", "Escario",
];
const MIDDLE_NAMES = [
  "Alfonso", "Bautista", "Castillo", "Domingo", "Enriquez", "Flores", "Gonzales", "Herrera", "Ignacio", "Jimenez",
  "Lopez", "Mercado", "Nonato", "Ocampo", "Pascual", "Reyes", "Salazar", "Torres", "Valdez", "Ybanez",
];

type PanelCategory =
  | "laboratory" | "radiology" | "ultrasound" | "ct_scan" | "mri" | "ecg" | "echo_2d" | "rehabilitation" | "other";

interface Panel {
  category: PanelCategory;
  title: string;
  findings: Array<[string, string, string]>;
}

const PANELS: Panel[] = [
  { category: "laboratory", title: "Complete Blood Count", findings: [["Hemoglobin", "13.8 g/dL", "12.0 - 16.0"], ["White blood cell count", "7.1 10^3/uL", "4.5 - 11.0"], ["Platelet count", "254 10^3/uL", "150 - 400"], ["Hematocrit", "41.2 %", "36.0 - 46.0"]] },
  { category: "laboratory", title: "Fasting Blood Sugar", findings: [["Glucose, fasting", "104 mg/dL", "70 - 99"], ["HbA1c", "5.9 %", "below 5.7"]] },
  { category: "laboratory", title: "Lipid Panel", findings: [["Total cholesterol", "211 mg/dL", "below 200"], ["LDL", "138 mg/dL", "below 130"], ["HDL", "47 mg/dL", "above 40"], ["Triglycerides", "142 mg/dL", "below 150"]] },
  { category: "laboratory", title: "Thyroid Function Test", findings: [["TSH", "2.4 mIU/L", "0.4 - 4.0"], ["Free T4", "1.1 ng/dL", "0.8 - 1.8"]] },
  { category: "laboratory", title: "Urinalysis, Complete", findings: [["Appearance", "Clear, amber", "Normal"], ["Protein", "Trace", "Negative"], ["Microscopic", "2-4 WBC per HPF", "0 - 5"]] },
  { category: "laboratory", title: "Liver Function Test", findings: [["SGOT", "28 U/L", "5 - 40"], ["SGPT", "31 U/L", "5 - 45"], ["Alkaline phosphatase", "92 U/L", "40 - 130"]] },
  { category: "laboratory", title: "Creatinine and eGFR", findings: [["Creatinine", "0.9 mg/dL", "0.6 - 1.1"], ["eGFR", "92 mL/min/1.73m2", "above 60"]] },
  { category: "radiology", title: "Chest X-Ray PA View", findings: [["Lungs", "Clear, no consolidation", "Normal"], ["Heart size", "Normal cardiothoracic ratio", "Normal"], ["Impression", "No acute cardiopulmonary process", ""]] },
  { category: "radiology", title: "Lumbar Spine AP and Lateral", findings: [["Alignment", "Preserved", "Normal"], ["Disc spaces", "Mild L4-L5 narrowing", "Age related"], ["Impression", "Degenerative changes, no spondylolisthesis", ""]] },
  { category: "ultrasound", title: "Abdominal Ultrasound", findings: [["Liver", "Normal echotexture", "Normal"], ["Gallbladder", "No stones, wall 2 mm", "Normal"], ["Kidneys", "No hydronephrosis", "Normal"]] },
  { category: "ultrasound", title: "Pelvic Ultrasound, Transabdominal", findings: [["Uterus", "Anteverted, 7.1 cm", "Normal"], ["Ovaries", "No adnexal mass", "Normal"], ["Impression", "Unremarkable pelvic study", ""]] },
  { category: "ultrasound", title: "Thyroid Ultrasound", findings: [["Gland", "Normal size and echogenicity", "Normal"], ["Nodules", "None reported", ""]] },
  { category: "ecg", title: "12-Lead Electrocardiogram", findings: [["Rate", "72 bpm", "60 - 100"], ["Rhythm", "Normal sinus rhythm", "Normal"], ["Intervals", "PR 158 ms, QRS 92 ms, QTc 410 ms", "Normal"]] },
  { category: "echo_2d", title: "2D Echocardiogram", findings: [["Ejection fraction", "62 %", "55 - 70"], ["Valves", "No significant regurgitation", "Normal"], ["Impression", "Normal study for age", ""]] },
  { category: "ct_scan", title: "CT Chest Without Contrast", findings: [["Lung windows", "No mass or effusion", "Normal"], ["Mediastinum", "No lymphadenopathy", "Normal"]] },
  { category: "ct_scan", title: "CT Head Without Contrast", findings: [["Brain", "No acute hemorrhage or infarct", "Normal"], ["Ventricles", "Midline, normal caliber", "Normal"]] },
  { category: "mri", title: "MRI Brain Without Contrast", findings: [["Parenchyma", "No acute infarct or mass", "Normal"], ["Ventricles", "Normal in size and configuration", "Normal"], ["Impression", "Unremarkable study", ""]] },
  { category: "mri", title: "MRI Lumbar Spine", findings: [["Discs", "L4-L5 bulge without migration", "Mild"], ["Cord", "Conus at L1, normal signal", "Normal"]] },
  { category: "rehabilitation", title: "Rehabilitation Movement Assessment", findings: [["Cervical rotation", "Right 55, left 62 degrees", "Reduced right"], ["Shoulder flexion", "168 degrees", "Near full"], ["Plan", "Twice-weekly mobility program, four weeks", ""]] },
  { category: "other", title: "Pulmonary Function Test", findings: [["FEV1", "88 % predicted", "above 80"], ["FVC", "91 % predicted", "above 80"], ["Ratio", "0.79", "above 0.70"]] },
];

const CATEGORY_WEIGHTS: Array<[PanelCategory, number]> = [
  ["laboratory", 42], ["ultrasound", 14], ["radiology", 12], ["ecg", 8],
  ["echo_2d", 6], ["ct_scan", 6], ["mri", 4], ["rehabilitation", 4], ["other", 4],
];

/** The primary patient's documents are hand-picked so the unlock walkthrough stays predictable. */
const CURATED_DOCUMENTS: Array<{ panelIndex: number; status: "released" | "pending"; releaseOption: string; daysAgo: number }> = [
  { panelIndex: 0, status: "released", releaseOption: "immediate", daysAgo: 12 },
  { panelIndex: 1, status: "released", releaseOption: "immediate", daysAgo: 12 },
  { panelIndex: 7, status: "released", releaseOption: "after_physician_review", daysAgo: 9 },
  { panelIndex: 9, status: "released", releaseOption: "immediate", daysAgo: 6 },
  { panelIndex: 12, status: "released", releaseOption: "immediate", daysAgo: 4 },
  { panelIndex: 16, status: "released", releaseOption: "scheduled", daysAgo: 3 },
  { panelIndex: 14, status: "pending", releaseOption: "immediate", daysAgo: 1 },
  { panelIndex: 18, status: "released", releaseOption: "immediate", daysAgo: 0 },
];

const REVIEW_COMMENTS = [
  "Findings are within expected limits for this age. No change to treatment; repeat only if symptoms change.",
  "Mild abnormality noted. Advised lifestyle measures and a follow-up panel in three months.",
  "Correlates with the clinical picture. Medication continued and the patient was counselled on adherence.",
  "No acute process. Cleared for release to the patient after the consultation.",
];

const NOTE_BODIES = [
  "<p>Blood pressure 138/86 on two readings. Continued the current antihypertensive and advised a home log for two weeks.</p>",
  "<p>Reconciled medications against the list the patient brought in. Dropped the duplicate antacid.</p>",
  "<p>Post-procedure check: tolerating diet, no fever. Cleared to resume normal activity in five days.</p>",
  "<p>Counselled on weight, sodium and walking thirty minutes a day. Will review the lipid panel next quarter.</p>",
  "<p>Referred to cardiology for the abnormal rhythm on the recent tracing. Referral letter sent.</p>",
];

const MEDICINES: Array<[string, string, string, string, string]> = [
  ["Amlopin", "Amlodipine", "5", "mg", "Once daily in the morning"],
  ["Glucophage", "Metformin", "500", "mg", "Twice daily with meals"],
  ["Lipitor", "Atorvastatin", "10", "mg", "Once daily at bedtime"],
  ["Augmentin", "Amoxicillin-clavulanate", "625", "mg", "Three times daily"],
  ["Fastin", "Loratadine", "10", "mg", "Once daily"],
  ["Cardioaspirin", "Aspirin", "80", "mg", "Once daily after breakfast"],
  ["Solu-Medrol", "Methylprednisolone", "4", "mg", "As tapered over six days"],
  ["Caltrate D", "Calcium carbonate with vitamin D", "500", "mg", "Once daily"],
];

const DIAGNOSIS = [
  "Essential hypertension, controlled",
  "Type 2 diabetes mellitus",
  "Dyslipidemia",
  "Acute bronchitis, resolving",
  "Seasonal allergic rhinitis",
];

const ANNOUNCEMENTS: Array<[string, string, string, boolean]> = [
  ["Laboratory hours for the holiday season", "The main laboratory opens at 6:00 AM from December 24 to January 2. Walk-in sampling is available until 4:00 PM only.", "normal", true],
  ["New: results unlock per document", "Every diagnostic document now carries its own access code. Codes expire, and Forgot Access Code issues a replacement to your registered email.", "important", true],
  ["Radiology MRI schedule change", "MRI studies move to the second floor on Tuesdays while the room is serviced. Expect a fifteen minute wait.", "normal", true],
  ["Patient portal maintenance", "The portal will be unavailable on Saturday from 1:00 AM to 3:00 AM. Documents already downloaded are not affected.", "urgent", true],
  ["Dengue advisory", "Bring your child in for evaluation if fever persists beyond two days with body aches. The clinic keeps walk-in slots each morning.", "normal", true],
  ["Reminder: bring your request number", "Printed copies are released only to the patient or a representative with an authorisation letter.", "normal", true],
  ["Draft: parking validation for patients", "Kept unpublished so the admin announcement list shows both states.", "normal", false],
];

const OUR_DOCTORS: Array<[string, string, string]> = [
  ["Dr. Marisol Demonio", "Internal Medicine", "Handles adult check-ups, hypertension and diabetes follow-up. Consults Monday to Friday, 8:00 AM to 4:00 PM, in the second-floor medical suite."],
  ["Dr. Eduardo Demonio", "Radiology", "Reads chest, abdominal and musculoskeletal imaging, and reports most studies within two working days."],
  ["Dr. Liza Demoguinto", "Laboratory Medicine", "Oversees the sampling and chemistry sections, and reviews any panel whose values fall outside range before release."],
  ["Dr. Teodoro Demonilla", "Cardiology", "Interventional cardiologist. Consults for hypertension, cholesterol and post-event follow-up; echocardiography is booked through cardiac diagnostics."],
  ["Dr. Corazon Demonero", "Pulmonology", "Asthma, COPD and post-infection lung review. Runs the pulmonary function laboratory on Wednesdays."],
  ["Dr. Ferdinand Demaoili", "Orthopedics", "Fracture care, sports injuries and joint replacement. Sees walk-in trauma cases during clinic hours."],
  ["Dr. Pacita Demano", "Pediatrics", "Paediatrician since 2019. Newborn through adolescence, and the childhood immunisation clinic every Wednesday morning."],
  ["Dr. Restituto Demapanag", "Gastroenterology", "Endoscopy and colonoscopy, reflux and liver follow-up. Pre-procedure counselling is done the day before the schedule."],
  ["Dr. Salvacion Demata", "Ob-Gyn", "Prenatal care and gynaecologic surgery. Holds the morning ultrasound slot for obstetric patients."],
  ["Dr. Timoteo Demano", "Neurology", "Headache, stroke rehabilitation and seizure follow-up. Consults Monday and Thursday afternoons."],
  ["Dr. Venus Democrito", "Dermatology", "Acne, eczema and skin lesion review, including minor procedures in the day clinic."],
  ["Dr. Norberto Demesita", "Ophthalmology", "Cataract assessment and glaucoma follow-up. Refractions are done by the optometry team before the consult."],
];

/** Cleanup removes these exact names; a doctor added by hand in the demo stays untouched. */
export const OUR_DOCTOR_NAMES: string[] = OUR_DOCTORS.map(([fullName]) => fullName);

const MESSAGE_ASKS = [
  "Hello, do I need to fast again before the repeat blood test?",
  "Good morning. When will my imaging result be released?",
  "I cannot open the document, it says the access code is wrong.",
  "May I request a printed copy for my employer?",
  "The name on my report has a typo in the middle name.",
  "Is the doctor available on Saturday for the follow-up?",
];
const MESSAGE_REPLIES = [
  "Yes, at least ten hours without food; water is fine. Bring your request number to the laboratory.",
  "Usually within two working days. You will get a notification and a separate code for that document.",
  "Please use Forgot Access Code below the sign-in form and a new code goes to your registered email.",
  "We can print it at the Medical Records desk on any weekday from 8:00 AM to 5:00 PM.",
  "Noted. Send a photo of your ID and we will correct the spelling before the next release.",
  "The clinic keeps Saturday mornings for follow-ups. Slots open at 7:30 AM.",
];

/* -------------------------------------------------------------------------- */
/* deterministic randomness                                                    */
/* -------------------------------------------------------------------------- */

function makeRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let random = makeRandom(20261224);
const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
const chance = (percent: number) => random() * 100 < percent;

function pickCategory(): PanelCategory {
  const total = CATEGORY_WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [category, weight] of CATEGORY_WEIGHTS) {
    roll -= weight;
    if (roll <= 0) return category;
  }
  return "laboratory";
}

function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  d.setUTCHours(int(7, 17), int(0, 59), int(0, 59), 0);
  return d;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function slug(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/* -------------------------------------------------------------------------- */
/* guard rails                                                                 */
/* -------------------------------------------------------------------------- */

export function assertDemoSeedAllowed(env = process.env, database = ""): void {
  if ((env.NODE_ENV ?? "").toLowerCase() === "production") {
    throw new Error("The demo tenant is development-only and must not be seeded in production.");
  }
  if (database.trim().toLowerCase() === LIVE_DATABASE_NAME.toLowerCase()) {
    throw new Error(`Refusing to seed the live database "${LIVE_DATABASE_NAME}". Pass --db=<demo database> instead.`);
  }
  if (!/^[A-Za-z0-9_]+$/.test(database)) {
    throw new Error(`Unacceptable demo database name "${database}". Letters, digits and underscore only.`);
  }
}

export function argValue(flag: string, fallback: string): string {
  const hit = process.argv.find((arg) => arg.startsWith(`--${flag}=`));
  return hit ? hit.slice(flag.length + 3) : fallback;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

/* -------------------------------------------------------------------------- */
/* database helpers                                                            */
/* -------------------------------------------------------------------------- */

type Param = [name: string, type: unknown, value: unknown];
/** One VALUES tuple plus the parameters that fill its placeholders. */
interface Row {
  tuple: string;
  params: Param[];
}

async function run(query: string, params: Param[] = []): Promise<Record<string, unknown>[]> {
  const pool = await getPool();
  const req = pool.request();
  for (const [name, type, value] of params) req.input(name, type as never, value as never);
  const result = await req.query(query);
  return (result.recordset ?? []) as Record<string, unknown>[];
}

async function insertRows(table: string, columns: string[], rows: Row[], size: number): Promise<number> {
  let written = 0;
  for (const batch of chunk(rows, size)) {
    await run(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES ${batch.map((row) => row.tuple).join(",")};`,
      batch.flatMap((row) => row.params),
    );
    written += batch.length;
  }
  return written;
}

/** Same batching, but the caller owns the statement so it can add a NOT EXISTS guard. */
async function insertGuarded(rows: Row[], size: number, build: (tuples: string[]) => string): Promise<number> {
  let written = 0;
  for (const batch of chunk(rows, size)) {
    const flat = batch.flatMap((row) => row.params);
    // A single mssql request tops out around 2100 parameters; fail loudly instead of at the driver.
    if (flat.length > 1800) throw new Error(`Demo batch needs ${flat.length} parameters — lower the batch size.`);
    await run(build(batch.map((row) => row.tuple)), flat);
    written += batch.length;
  }
  return written;
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await run(`SELECT CASE WHEN OBJECT_ID(N'${name}', N'U') IS NULL THEN 0 ELSE 1 END AS present`);
  return Number(rows[0]?.present ?? 0) === 1;
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await run(`SELECT CASE WHEN COL_LENGTH(N'${table}', N'${column}') IS NULL THEN 0 ELSE 1 END AS present`);
  return Number(rows[0]?.present ?? 0) === 1;
}

/* -------------------------------------------------------------------------- */
/* reference data                                                              */
/* -------------------------------------------------------------------------- */

export const DEMO_DEPARTMENTS: Array<[string, string, string]> = [
  ["medical_records", "Medical Records", "all"],
  ["laboratory", "Laboratory", "laboratory"],
  ["radiology", "Radiology", "radiology"],
  ["endoscopy", "Endoscopy", "other"],
];

/** A freshly scripted demo database has the tables but not necessarily the lookup rows. */
async function ensureReferenceData(): Promise<Map<string, number>> {
  const byCode = new Map<string, number>();
  if (!(await tableExists("dbo.departments"))) {
    console.log("Departments:   dbo.departments is missing — apply migration 006 to the demo database");
    return byCode;
  }
  for (const [index, [code, name, scope]] of DEMO_DEPARTMENTS.entries()) {
    const inserted = await run(
      `INSERT INTO dbo.departments (code, name, is_active, sort_order, result_scope)
       OUTPUT INSERTED.id
       SELECT @code, @name, 1, @sort, @scope
       WHERE NOT EXISTS (SELECT 1 FROM dbo.departments WHERE code = @code);`,
      [
        ["code", sql.NVarChar(32), code],
        ["name", sql.NVarChar(100), name],
        ["sort", sql.Int, (index + 1) * 10],
        ["scope", sql.NVarChar(32), scope],
      ],
    );
    const existing = inserted.length > 0
      ? inserted
      : await run("SELECT id FROM dbo.departments WHERE code = @code", [["code", sql.NVarChar(32), code]]);
    byCode.set(code, Number(existing[0]?.id ?? 0));
    await seedPermissionsForDepartment(code, { audit: true, archive: code === "medical_records" }).catch(() => undefined);
  }
  console.log(`Departments:   ${byCode.size} ensured with their role permissions`);
  return byCode;
}

/* -------------------------------------------------------------------------- */
/* accounts and patients                                                       */
/* -------------------------------------------------------------------------- */

async function upsertUser(spec: DemoAccountSpec, passwordHash: string): Promise<number> {
  const rows = await run(
    `MERGE dbo.users AS target
     USING (SELECT @username AS username) AS source ON target.username = source.username
     WHEN MATCHED THEN
       UPDATE SET password_hash = @passwordHash, role = @role, is_active = 1, failed_login_attempts = 0,
                  locked_until = NULL, must_change_password = 0, first_name = @firstName, last_name = @lastName,
                  email = @email, updated_at = SYSDATETIMEOFFSET()
     WHEN NOT MATCHED THEN
       INSERT (username, password_hash, first_name, last_name, email, role, is_active, failed_login_attempts)
       VALUES (@username, @passwordHash, @firstName, @lastName, @email, @role, 1, 0)
     OUTPUT INSERTED.id;`,
    [
      ["username", sql.NVarChar(64), spec.username],
      ["passwordHash", sql.NVarChar(255), passwordHash],
      ["firstName", sql.NVarChar(100), spec.firstName],
      ["lastName", sql.NVarChar(100), spec.lastName],
      ["email", sql.NVarChar(255), spec.email],
      ["role", sql.NVarChar(32), spec.role],
    ],
  );
  return Number(rows[0]?.id ?? 0);
}

interface PatientRow {
  hisId: string;
  firstName: string;
  middleName: string;
  lastName: string;
  dob: Date;
  mobile: string;
  /** Portal rows store "username\nemail"; registration reads both out of that column. */
  email: string;
  sex: "F" | "M";
  username?: string;
  userId?: number;
  id?: number;
}

export function buildPatientRows(scale: DemoScale): PatientRow[] {
  const rows: PatientRow[] = [];
  const primary = DEMO_ACCOUNTS.patient;
  rows.push({
    hisId: DEMO_PATIENT_HIS_ID,
    firstName: primary.firstName,
    middleName: "Alfonso",
    lastName: primary.lastName,
    dob: new Date("1985-03-12T12:00:00Z"),
    mobile: "+63 917 000 0001",
    email: `${primary.username}\n${primary.email}`,
    sex: "F",
    username: primary.username,
  });
  for (let i = 2; i <= scale.patients; i += 1) {
    const sex: "F" | "M" = chance(52) ? "F" : "M";
    const firstName = sex === "F" ? pick(GIVEN_NAMES_F) : pick(GIVEN_NAMES_M);
    const lastName = pick(SURNAMES);
    const withAccount = (i - 1) / scale.patients <= scale.portalAccountRate;
    const username = withAccount ? `demo.pt${String(i).padStart(3, "0")}` : undefined;
    const plainEmail = `${slug(firstName).toLowerCase()}.${slug(lastName).toLowerCase()}@example.com`;
    rows.push({
      hisId: `${DEMO_HIS_PREFIX}${String(i).padStart(4, "0")}`,
      firstName,
      middleName: pick(MIDDLE_NAMES),
      lastName,
      dob: new Date(Date.UTC(1940 + int(0, 65), int(0, 11), int(1, 28), 12)),
      mobile: `+63 9${int(10, 99)} ${int(100, 999)} ${String(int(0, 9999)).padStart(4, "0")}`,
      email: username ? `${username}\n${plainEmail}` : plainEmail,
      sex,
      username,
    });
  }
  return rows;
}

async function insertPatientAccounts(patients: PatientRow[], passwordHash: string): Promise<void> {
  const withAccounts = patients.filter((patient) => patient.username);
  for (const batch of chunk(withAccounts, 30)) {
    const values = batch.map((_, index) => `(@username_${index}, @password_hash_${index}, @first_name_${index}, @last_name_${index}, @email_${index})`);
    const params: Param[] = batch.flatMap((patient, index): Param[] => [
      [`username_${index}`, sql.NVarChar(64), patient.username!],
      [`password_hash_${index}`, sql.NVarChar(255), passwordHash],
      [`first_name_${index}`, sql.NVarChar(100), patient.firstName],
      [`last_name_${index}`, sql.NVarChar(100), patient.lastName],
      [`email_${index}`, sql.NVarChar(255), patient.email.split("\n").pop() ?? null],
    ]);
    const rows = await run(
      `MERGE dbo.users AS target
       USING (VALUES ${values.join(",")}) AS source(username, password_hash, first_name, last_name, email)
         ON target.username = source.username
       WHEN MATCHED THEN
         UPDATE SET password_hash = source.password_hash, role = N'patient', is_active = 1,
                    failed_login_attempts = 0, locked_until = NULL, updated_at = SYSDATETIMEOFFSET()
       WHEN NOT MATCHED THEN
         INSERT (username, password_hash, first_name, last_name, email, role, is_active, failed_login_attempts)
         VALUES (source.username, source.password_hash, source.first_name, source.last_name, source.email, N'patient', 1, 0)
       OUTPUT INSERTED.id, INSERTED.username;`,
      params,
    );
    for (const row of rows) {
      const found = batch.find((patient) => patient.username === String(row.username));
      if (found) found.userId = Number(row.id);
    }
  }
}

async function insertPatients(patients: PatientRow[], accessCodeHash: string): Promise<void> {
  for (const batch of chunk(patients, 30)) {
    const values = batch.map(
      (_, index) =>
        `(@patient_his_id_${index}, @last_name_${index}, @first_name_${index}, @middle_name_${index}, @date_of_birth_${index}, @mobile_number_${index}, @email_${index}, @access_code_hash_${index}, @portal_user_id_${index})`,
    );
    const params: Param[] = batch.flatMap((patient, index): Param[] => [
      [`patient_his_id_${index}`, sql.NVarChar(64), patient.hisId],
      [`last_name_${index}`, sql.NVarChar(100), patient.lastName],
      [`first_name_${index}`, sql.NVarChar(100), patient.firstName],
      [`middle_name_${index}`, sql.NVarChar(100), patient.middleName],
      [`date_of_birth_${index}`, sql.Date, patient.dob],
      [`mobile_number_${index}`, sql.NVarChar(32), patient.mobile],
      [`email_${index}`, sql.NVarChar(255), patient.email],
      [`access_code_hash_${index}`, sql.NVarChar(255), accessCodeHash],
      [`portal_user_id_${index}`, sql.Int, patient.userId ?? null],
    ]);
    const rows = await run(
      `MERGE dbo.patients AS target
       USING (VALUES ${values.join(",")}) AS source(patient_his_id, last_name, first_name, middle_name, date_of_birth, mobile_number, email, access_code_hash, portal_user_id)
         ON target.patient_his_id = source.patient_his_id
       WHEN MATCHED THEN
         UPDATE SET last_name = source.last_name, first_name = source.first_name, middle_name = source.middle_name,
                    date_of_birth = source.date_of_birth, mobile_number = source.mobile_number, email = source.email,
                    access_code_hash = source.access_code_hash, portal_user_id = source.portal_user_id,
                    updated_at = SYSDATETIMEOFFSET()
       WHEN NOT MATCHED THEN
         INSERT (patient_his_id, last_name, first_name, middle_name, date_of_birth, mobile_number, email,
                 access_code_hash, portal_user_id, created_at, updated_at)
         VALUES (source.patient_his_id, source.last_name, source.first_name, source.middle_name,
                 source.date_of_birth, source.mobile_number, source.email, source.access_code_hash,
                 source.portal_user_id, SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET())
       OUTPUT INSERTED.id, INSERTED.patient_his_id;`,
      params,
    );
    for (const row of rows) {
      const found = batch.find((patient) => patient.hisId === String(row.patient_his_id));
      if (found) found.id = Number(row.id);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* documents                                                                   */
/* -------------------------------------------------------------------------- */

interface PlannedDocument {
  marker: string;
  patientId: number;
  patientLabel: string;
  panel: Panel;
  status: "pending" | "released" | "archived";
  releaseOption: "immediate" | "after_physician_review" | "scheduled";
  uploadedAt: Date;
  originalFileName: string;
  resultId?: number;
}

export function planDocuments(patients: PatientRow[], scale: DemoScale): PlannedDocument[] {
  const plan: PlannedDocument[] = [];
  patients.forEach((patient, patientIndex) => {
    const label = `Patient: ${patient.firstName} ${patient.middleName} ${patient.lastName}     ID: ${patient.hisId}`;
    if (patientIndex === 0) {
      CURATED_DOCUMENTS.forEach((doc, index) => {
        const panel = PANELS[doc.panelIndex]!;
        plan.push({
          marker: `${patient.hisId}#${index}`,
          patientId: patient.id!,
          patientLabel: label,
          panel,
          status: doc.status,
          releaseOption: doc.releaseOption as PlannedDocument["releaseOption"],
          uploadedAt: daysAgo(doc.daysAgo),
          originalFileName: `${patient.hisId}-${slug(panel.title)}.pdf`,
        });
      });
      return;
    }
    const count = int(scale.documentsPerPatient[0], scale.documentsPerPatient[1]);
    for (let index = 0; index < count; index += 1) {
      const category = pickCategory();
      const candidates = PANELS.filter((panel) => panel.category === category);
      const panel = candidates.length > 0 ? pick(candidates) : pick(PANELS);
      const roll = random() * 100;
      const status: PlannedDocument["status"] = roll < 85 ? "released" : roll < 95 ? "pending" : "archived";
      const optionRoll = random() * 100;
      plan.push({
        marker: `${patient.hisId}#${index}`,
        patientId: patient.id!,
        patientLabel: label,
        panel,
        status,
        releaseOption: optionRoll < 78 ? "immediate" : optionRoll < 92 ? "after_physician_review" : "scheduled",
        uploadedAt: daysAgo(int(0, scale.months * 30)),
        originalFileName: `${patient.hisId}-${slug(panel.title)}-${index + 1}.pdf`,
      });
    }
  });
  return plan;
}

async function insertDocuments(docs: PlannedDocument[], uploaderIds: number[], accessCodeHash: string): Promise<void> {
  for (const batch of chunk(docs, 20)) {
    const values = batch.map(
      (_, index) =>
        `(@marker_${index}, @patient_id_${index}, @category_${index}, @file_name_${index}, @original_file_name_${index}, @file_type_${index}, @release_option_${index}, @scheduled_release_date_${index}, @date_released_${index}, @status_${index}, @remarks_${index}, @uploaded_by_id_${index}, @uploaded_at_${index}, @access_code_hash_${index})`,
    );
    const params: Param[] = batch.flatMap((doc, index): Param[] => [
      [`marker_${index}`, sql.NVarChar(64), doc.marker],
      [`patient_id_${index}`, sql.Int, doc.patientId],
      [`category_${index}`, sql.NVarChar(32), doc.panel.category],
      // The storage validator rejects an extension-less key, so a row is never readable before its file exists.
      [`file_name_${index}`, sql.NVarChar(255), "placeholder.pdf"],
      [`original_file_name_${index}`, sql.NVarChar(255), doc.originalFileName],
      [`file_type_${index}`, sql.NVarChar(8), "pdf"],
      [`release_option_${index}`, sql.NVarChar(32), doc.releaseOption],
      [`scheduled_release_date_${index}`, sql.Date, doc.releaseOption === "scheduled" ? doc.uploadedAt : null],
      [`date_released_${index}`, sql.DateTimeOffset, doc.status === "released" ? doc.uploadedAt : null],
      [`status_${index}`, sql.NVarChar(16), doc.status],
      [`remarks_${index}`, sql.NVarChar(sql.MAX), "Demo fixture. Safe to delete."],
      [`uploaded_by_id_${index}`, sql.Int, uploaderIds[index % uploaderIds.length]!],
      [`uploaded_at_${index}`, sql.DateTimeOffset, doc.uploadedAt],
      [`access_code_hash_${index}`, sql.NVarChar(255), doc.status === "released" ? accessCodeHash : null],
    ]);
    const rows = await run(
      `MERGE dbo.results AS target
       USING (VALUES ${values.join(",")}) AS source(marker, patient_id, category, file_name, original_file_name, file_type,
              release_option, scheduled_release_date, date_released, status, remarks, uploaded_by_id, uploaded_at, access_code_hash)
         ON target.original_file_name = source.original_file_name
       WHEN MATCHED THEN
         UPDATE SET status = source.status, date_released = source.date_released,
                    access_code_hash = source.access_code_hash, updated_at = SYSDATETIMEOFFSET()
       WHEN NOT MATCHED THEN
         INSERT (patient_id, category, file_name, original_file_name, file_type, file_size_bytes, release_option,
                 scheduled_release_date, date_released, status, remarks, uploaded_by_id, uploaded_at, created_at,
                 updated_at, access_code_hash, access_code_issued_at)
         VALUES (source.patient_id, source.category, source.file_name, source.original_file_name, source.file_type,
                 0, source.release_option, source.scheduled_release_date, source.date_released, source.status,
                 source.remarks, source.uploaded_by_id, source.uploaded_at, source.uploaded_at, SYSDATETIMEOFFSET(),
                 source.access_code_hash,
                 CASE WHEN source.access_code_hash IS NULL THEN NULL ELSE source.uploaded_at END)
       OUTPUT INSERTED.id, INSERTED.original_file_name;`,
      params,
    );
    for (const row of rows) {
      const found = batch.find((doc) => doc.originalFileName === String(row.original_file_name));
      if (found) found.resultId = Number(row.id);
    }
  }
}

/** Writes results/<id>/result.pdf next to the real uploads, then points the row at it with its byte size. */
async function writeDocumentFiles(docs: PlannedDocument[]): Promise<number> {
  const root = ensureStorageReady();
  const updates: Row[] = [];
  for (const doc of docs) {
    if (!doc.resultId) continue;
    const fileName = finalRelativeName(doc.resultId, "pdf");
    const bytes = await buildPdf(doc);
    const absolute = path.join(root, ...fileName.split("/"));
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, bytes);
    updates.push({
      tuple: `(${doc.resultId}, N'${fileName}', ${bytes.length})`,
      params: [],
    });
  }
  for (const batch of chunk(updates, 300)) {
    await run(
      `UPDATE r SET file_name = v.file_name, file_size_bytes = v.file_size_bytes
       FROM dbo.results r
       JOIN (VALUES ${batch.map((row) => row.tuple).join(",")})
         AS v(result_id, file_name, file_size_bytes) ON r.id = v.result_id;`,
    );
  }
  return updates.length;
}

/** Exported so the fixture PDFs can be smoke-tested without a database connection. */
export async function buildPdf(doc: PlannedDocument): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(0.02, 0.24, 0.16);
  const ink = rgb(0.1, 0.13, 0.16);
  const muted = rgb(0.42, 0.47, 0.5);

  page.drawRectangle({ x: 0, y: 782, width: 595, height: 60, color: green });
  page.drawText("ACE MEDICAL CENTER - CEBU", { x: 40, y: 812, size: 15, font: bold, color: rgb(1, 1, 1) });
  page.drawText("Compassion. Expertise. A Healthier Cebu.", { x: 40, y: 795, size: 9, font: regular, color: rgb(0.85, 0.95, 0.9) });
  page.drawText(doc.panel.title, { x: 40, y: 738, size: 17, font: bold, color: ink });
  page.drawText(`Category: ${doc.panel.category.replace("_", " ")}`, { x: 40, y: 719, size: 10, font: regular, color: muted });
  page.drawText(doc.patientLabel, { x: 40, y: 701, size: 10, font: regular, color: ink });
  page.drawText(`Status: ${doc.status}      Collected: ${doc.uploadedAt.toISOString().slice(0, 10)}`, {
    x: 40, y: 685, size: 10, font: regular, color: ink,
  });
  page.drawLine({ start: { x: 40, y: 668 }, end: { x: 555, y: 668 }, thickness: 1, color: green });
  page.drawText("Findings", { x: 40, y: 645, size: 12, font: bold, color: green });
  page.drawText("Analyte / Observation", { x: 40, y: 622, size: 10, font: bold, color: muted });
  page.drawText("Value", { x: 290, y: 622, size: 10, font: bold, color: muted });
  page.drawText("Reference", { x: 440, y: 622, size: 10, font: bold, color: muted });

  let y = 600;
  for (const [analyte, value, reference] of doc.panel.findings) {
    page.drawText(analyte, { x: 40, y, size: 10, font: regular, color: ink, maxWidth: 240 });
    page.drawText(value, { x: 290, y, size: 10, font: regular, color: ink, maxWidth: 145 });
    page.drawText(reference, { x: 440, y, size: 10, font: regular, color: muted, maxWidth: 115 });
    y -= 22;
  }
  page.drawText("This document is synthetic demo data generated by scripts/src/seed-demo.ts.", {
    x: 40, y: 118, size: 10, font: bold, color: rgb(0.78, 0.06, 0.18),
  });
  page.drawText("It is not a record of any real patient.", { x: 40, y: 102, size: 10, font: regular, color: muted });
  return Buffer.from(await pdf.save());
}

/* -------------------------------------------------------------------------- */
/* clinical fixtures                                                           */
/* -------------------------------------------------------------------------- */

async function linkPhysicians(
  docsByPatient: Map<number, PlannedDocument[]>,
  patients: PatientRow[],
  physicianIds: number[],
  staffId: number,
  scale: DemoScale,
): Promise<{ assignments: number; reviews: number }> {
  const pairRows: Row[] = [];
  const assignRows: Row[] = [];
  let n = 0;
  for (const patient of patients) {
    const primary = physicianIds[int(0, physicianIds.length - 1)]!;
    const second = physicianIds[int(0, physicianIds.length - 1)]!;
    for (const physicianId of second === primary ? [primary] : [primary, second]) {
      pairRows.push({
        tuple: `(@ppp${n}, @ppd${n}, @pps${n})`,
        params: [
          [`ppp${n}`, sql.Int, patient.id!],
          [`ppd${n}`, sql.Int, physicianId],
          [`pps${n}`, sql.Int, staffId],
        ],
      });
      n += 1;
    }
    const released = (docsByPatient.get(patient.id!) ?? []).filter((doc) => doc.status === "released" && doc.resultId);
    for (const doc of released) {
      assignRows.push({
        tuple: `(@rpd${n}, @rpc${n}, @rps${n})`,
        params: [
          [`rpd${n}`, sql.Int, doc.resultId!],
          [`rpc${n}`, sql.Int, primary],
          [`rps${n}`, sql.Int, staffId],
        ],
      });
      n += 1;
    }
  }

  await insertGuarded(
    pairRows,
    60,
    (tuples) => `INSERT INTO dbo.patient_physicians (patient_id, physician_id, assigned_at, assigned_by_id)
       SELECT v.patient_id, v.physician_id, SYSDATETIMEOFFSET(), v.assigned_by
       FROM (VALUES ${tuples.join(",")}) AS v(patient_id, physician_id, assigned_by)
       WHERE NOT EXISTS (SELECT 1 FROM dbo.patient_physicians pp
                         WHERE pp.patient_id = v.patient_id AND pp.physician_id = v.physician_id);`,
  );
  await insertGuarded(
    assignRows,
    60,
    (tuples) => `INSERT INTO dbo.result_physicians (result_id, physician_id, assigned_by_id, assigned_at)
       SELECT v.result_id, v.physician_id, v.assigned_by, SYSDATETIMEOFFSET()
       FROM (VALUES ${tuples.join(",")}) AS v(result_id, physician_id, assigned_by)
       WHERE NOT EXISTS (SELECT 1 FROM dbo.result_physicians rp
                         WHERE rp.result_id = v.result_id AND rp.physician_id = v.physician_id);`,
  );

  const reviewRows: Row[] = [];
  let m = 0;
  for (const [, docs] of docsByPatient) {
    for (const doc of docs) {
      if (doc.status !== "released" || !doc.resultId || !chance(scale.reviewRate * 100)) continue;
      const physicianId = physicianIds[int(0, physicianIds.length - 1)]!;
      reviewRows.push({
        tuple: `(@rr${m}, @rp${m}, @rc${m}, @rv${m}, @rw${m})`,
        params: [
          [`rr${m}`, sql.Int, doc.resultId],
          [`rp${m}`, sql.Int, physicianId],
          [`rc${m}`, sql.NVarChar(sql.MAX), pick(REVIEW_COMMENTS)],
          [`rv${m}`, sql.Bit, chance(65)],
          [`rw${m}`, sql.DateTimeOffset, doc.uploadedAt],
        ],
      });
      m += 1;
    }
  }
  if (reviewRows.length > 0) {
    const visible = await columnExists("dbo.result_reviews", "patient_visible");
    await insertGuarded(
      reviewRows,
      40,
      (tuples) => `INSERT INTO dbo.result_reviews (result_id, physician_id, comment${visible ? ", patient_visible" : ""}, reviewed_at)
         SELECT v.result_id, v.physician_id, v.comment${visible ? ", v.patient_visible" : ""}, v.reviewed_at
         FROM (VALUES ${tuples.join(",")}) AS v(result_id, physician_id, comment, patient_visible, reviewed_at)
         WHERE NOT EXISTS (SELECT 1 FROM dbo.result_reviews rr
                           WHERE rr.result_id = v.result_id AND rr.physician_id = v.physician_id);`,
    );
  }
  return { assignments: pairRows.length + assignRows.length, reviews: reviewRows.length };
}

async function seedClinicalExtras(
  patients: PatientRow[],
  physicianIds: number[],
): Promise<{ notes: number; prescriptions: number }> {
  const noteRows: Row[] = [];
  let n = 0;
  for (const patient of patients) {
    if (!chance(45)) continue;
    for (let i = 0; i < int(1, 3); i += 1) {
      const when = daysAgo(int(1, 180));
      noteRows.push({
        tuple: `(@np${n}, @nd${n}, @nh${n}, @nt${n}, @nc${n})`,
        params: [
          [`np${n}`, sql.Int, patient.id!],
          [`nd${n}`, sql.Int, physicianIds[int(0, physicianIds.length - 1)]!],
          [`nh${n}`, sql.NVarChar(sql.MAX), pick(NOTE_BODIES)],
          [`nt${n}`, sql.NVarChar(sql.MAX), "Demo note — synthetic, safe to delete."],
          [`nc${n}`, sql.DateTimeOffset, when],
        ],
      });
      n += 1;
    }
  }
  await insertRows(
    "dbo.physician_patient_notes",
    ["patient_id", "physician_id", "body_html", "body_text", "created_at", "updated_at"],
    noteRows.map((row) => ({ tuple: row.tuple.replace(")", ", SYSDATETIMEOFFSET())"), params: row.params })),
    40,
  );

  let prescriptions = 0;
  for (const patient of patients) {
    if (!chance(35)) continue;
    for (let i = 0; i < int(1, 2); i += 1) {
      const when = daysAgo(int(1, 200));
      const roll = random() * 100;
      const status = roll < 70 ? "active" : roll < 90 ? "completed" : "cancelled";
      const rows = await run(
        `INSERT INTO dbo.prescriptions (patient_id, physician_id, status, diagnosis_or_indication, general_instructions, notes, created_at, updated_at)
         OUTPUT INSERTED.id
         VALUES (@pid, @doc, @status, @dx, @gi, @notes, @when, @when);`,
        [
          ["pid", sql.Int, patient.id!],
          ["doc", sql.Int, physicianIds[int(0, physicianIds.length - 1)]!],
          ["status", sql.NVarChar(32), status],
          ["dx", sql.NVarChar(500), pick(DIAGNOSIS)],
          ["gi", sql.NVarChar(sql.MAX), "Take as directed. Return sooner if you develop dizziness, rash or worsening symptoms."],
          ["notes", sql.NVarChar(sql.MAX), "Demo prescription — synthetic."],
          ["when", sql.DateTimeOffset, when],
        ],
      );
      const prescriptionId = Number(rows[0]?.id ?? 0);
      if (!prescriptionId) continue;
      prescriptions += 1;
      const itemRows: Row[] = [];
      for (let item = 0; item < int(1, 4); item += 1) {
        const [brand, generic, dosage, unit, frequency] = pick(MEDICINES);
        itemRows.push({
          tuple: `(@rx${prescriptionId}_${item}, @bm${prescriptionId}_${item}, @gm${prescriptionId}_${item}, @ds${prescriptionId}_${item}, @du${prescriptionId}_${item}, @fr${prescriptionId}_${item}, @dr${prescriptionId}_${item})`,
          params: [
            [`rx${prescriptionId}_${item}`, sql.Int, prescriptionId],
            [`bm${prescriptionId}_${item}`, sql.NVarChar(255), brand],
            [`gm${prescriptionId}_${item}`, sql.NVarChar(255), generic],
            [`ds${prescriptionId}_${item}`, sql.NVarChar(100), dosage],
            [`du${prescriptionId}_${item}`, sql.NVarChar(50), unit],
            [`fr${prescriptionId}_${item}`, sql.NVarChar(100), frequency],
            [`dr${prescriptionId}_${item}`, sql.NVarChar(100), pick(["7 days", "14 days", "30 days", "Ongoing"])],
          ],
        });
      }
      await insertRows(
        "dbo.prescription_items",
        ["prescription_id", "medicine_name", "generic_name", "dosage", "dosage_unit", "frequency", "duration", "route", "instructions"],
        itemRows.map((row) => ({
          tuple: `${row.tuple.slice(0, -1)}, N'Oral', N'Take after food with a full glass of water.')`,
          params: row.params,
        })),
        20,
      );
    }
  }
  return { notes: noteRows.length, prescriptions };
}

async function seedDepartments(
  patients: PatientRow[],
  departmentIds: Map<string, number>,
  staffId: number,
): Promise<void> {
  if (departmentIds.size === 0) return;
  const rows: Row[] = [];
  let n = 0;
  for (const patient of patients) {
    const codes = ["medical_records", "laboratory"];
    if (patient.hisId.endsWith("2") || patient.hisId.endsWith("5")) codes.push("radiology");
    for (const code of codes) {
      const id = departmentIds.get(code);
      if (!id) continue;
      rows.push({
        tuple: `(@mdp${n}, @mdd${n}, @mds${n})`,
        params: [
          [`mdp${n}`, sql.Int, patient.id!],
          [`mdd${n}`, sql.Int, id],
          [`mds${n}`, sql.Int, staffId],
        ],
      });
      n += 1;
    }
  }
  for (const batch of chunk(rows, 200)) {
    await run(
      `INSERT INTO dbo.patient_departments (patient_id, department_id, registered_by_id, registered_at)
       SELECT v.patient_id, v.department_id, v.registered_by, SYSDATETIMEOFFSET()
       FROM (VALUES ${batch.map((row) => row.tuple).join(",")})
         AS v(patient_id, department_id, registered_by)
       WHERE NOT EXISTS (SELECT 1 FROM dbo.patient_departments pd
                         WHERE pd.patient_id = v.patient_id AND pd.department_id = v.department_id);`,
      batch.flatMap((row) => row.params),
    );
  }
}

/* -------------------------------------------------------------------------- */
/* communication fixtures                                                      */
/* -------------------------------------------------------------------------- */

async function seedNotifications(
  recipients: Array<{ userId: number; docs: PlannedDocument[] }>,
): Promise<number> {
  const TITLES: Array<[string, string, string]> = [
    ["Result released", "A diagnostic result is available in Your Diagnostic Results. Use the access code sent to your email to open it.", "result"],
    ["We received your request", "Medical Records is reviewing your access code request. Most requests are handled the same working day.", "support"],
    ["Appointment reminder", "Bring a valid ID to your scheduled visit and arrive fifteen minutes early for registration.", "reminder"],
  ];
  const rows: Row[] = [];
  let n = 0;
  for (const recipient of recipients) {
    for (let i = 0; i < int(1, 3); i += 1) {
      const [title, body, type] = TITLES[i]!;
      const when = daysAgo(int(0, 40));
      const read = chance(55);
      rows.push({
        tuple: `(@nr${n}, @nt${n}, @nti${n}, @nb${n}, @ne${n}, @nid${n}, @np${n}, @ni${n}, @nra${n}, @nc${n})`,
        params: [
          [`nr${n}`, sql.Int, recipient.userId],
          [`nt${n}`, sql.NVarChar(64), `demo_${type}`],
          [`nti${n}`, sql.NVarChar(255), title],
          [`nb${n}`, sql.NVarChar(1000), body],
          [`ne${n}`, sql.NVarChar(64), type],
          [`nid${n}`, sql.Int, recipient.docs[i]?.resultId ?? null],
          [`np${n}`, sql.NVarChar(32), i === 2 ? "important" : "normal"],
          [`ni${n}`, sql.Bit, read],
          [`nra${n}`, sql.DateTimeOffset, read ? when : null],
          [`nc${n}`, sql.DateTimeOffset, when],
        ],
      });
      n += 1;
    }
  }
  return insertRows(
    "dbo.notifications",
    ["recipient_user_id", "type", "title", "body", "entity_type", "entity_id", "priority", "is_read", "read_at", "created_at"],
    rows,
    80,
  );
}

async function seedMessages(
  portalPatients: PatientRow[],
  staffIds: number[],
  docsByPatient: Map<number, PlannedDocument[]>,
  threadCount: number,
): Promise<number> {
  let threads = 0;
  const rounds = Math.min(threadCount, portalPatients.length * 2);
  for (let i = 0; i < rounds; i += 1) {
    const patient = portalPatients[i % portalPatients.length]!;
    const staffId = staffIds[i % staffIds.length]!;
    const when = daysAgo(int(0, 60));
    const created = await run(
      `INSERT INTO dbo.message_threads (subject, patient_id, created_by_id, is_closed, created_at, updated_at)
       OUTPUT INSERTED.id
       VALUES (@subject, @pid, @creator, @closed, @when, @when);`,
      [
        ["subject", sql.NVarChar(255), pick(MESSAGE_ASKS)],
        ["pid", sql.Int, patient.id!],
        ["creator", sql.Int, patient.userId!],
        ["closed", sql.Bit, chance(25)],
        ["when", sql.DateTimeOffset, when],
      ],
    );
    const threadId = Number(created[0]?.id ?? 0);
    if (!threadId) continue;
    threads += 1;

    const docs = docsByPatient.get(patient.id!) ?? [];
    const rows: Row[] = [];
    for (let turn = 0; turn < int(2, 5); turn += 1) {
      const fromPatient = turn % 2 === 0;
      const at = new Date(when.getTime() + turn * 3600_000 * int(3, 20));
      const ask = fromPatient ? pick(MESSAGE_ASKS) : pick(MESSAGE_REPLIES);
      rows.push({
        tuple: `(@mt${threadId}_${turn}, @ms${threadId}_${turn}, @mb${threadId}_${turn}, 0, @ma${threadId}_${turn}, CAST(NULL AS DATETIMEOFFSET))`,
        params: [
          [`mt${threadId}_${turn}`, sql.Int, threadId],
          [`ms${threadId}_${turn}`, sql.Int, fromPatient ? patient.userId! : staffId],
          [`mb${threadId}_${turn}`, sql.NVarChar(sql.MAX), docs[turn] ? `${ask} Reference: ${docs[turn]!.resultId}.` : ask],
          [`ma${threadId}_${turn}`, sql.DateTimeOffset, at],
        ],
      });
    }
    await insertRows(
      "dbo.messages",
      ["thread_id", "sender_user_id", "body", "is_deleted", "created_at", "edited_at"],
      rows,
      20,
    );

    // The patient keeps last_read_at NULL so the message badge stays lit during a walkthrough.
    await run(
      `INSERT INTO dbo.message_participants (thread_id, user_id, last_read_at, joined_at)
       SELECT @tid, v.user_id, v.last_read_at, @when
       FROM (VALUES (@patient, CAST(NULL AS DATETIMEOFFSET)), (@staff, @when)) AS v(user_id, last_read_at)
       WHERE NOT EXISTS (SELECT 1 FROM dbo.message_participants mp
                         WHERE mp.thread_id = @tid AND mp.user_id = v.user_id);`,
      [
        ["patient", sql.Int, patient.userId!],
        ["staff", sql.Int, staffId],
        ["when", sql.DateTimeOffset, when],
        ["tid", sql.Int, threadId],
      ],
    );
  }
  return threads;
}

async function seedAnnouncements(adminId: number, staffId: number): Promise<number> {
  let count = 0;
  for (const [title, body, priority, published] of ANNOUNCEMENTS) {
    const when = daysAgo(int(1, 45));
    const rows = await run(
      `INSERT INTO dbo.announcements (title, body, priority, created_by_id, is_published, published_at, expires_at, created_at, updated_at)
       OUTPUT INSERTED.id
       VALUES (@title, @body, @priority, @creator, @published, @publishedAt, @expires, @when, @when);`,
      [
        ["title", sql.NVarChar(255), title],
        ["body", sql.NVarChar(sql.MAX), body],
        ["priority", sql.NVarChar(32), priority],
        ["creator", sql.Int, count % 3 === 0 ? adminId : staffId],
        ["published", sql.Bit, published],
        ["publishedAt", sql.DateTimeOffset, published ? when : null],
        ["expires", sql.DateTimeOffset, published ? new Date(when.getTime() + 90 * 86400_000) : null],
        ["when", sql.DateTimeOffset, when],
      ],
    );
    const id = Number(rows[0]?.id ?? 0);
    if (!id) continue;
    count += 1;
    const targets: Array<[string, string | null]> = published
      ? [["all_staff", null], ["all_physicians", null], ["department", "laboratory"]]
      : [["all_staff", null]];
    await run(
      `INSERT INTO dbo.announcement_targets (announcement_id, target_type, target_value, created_at)
       VALUES ${targets.map((_, index) => `(@aid, @tt${index}, @tv${index}, SYSDATETIMEOFFSET())`).join(",")};`,
      [
        ["aid", sql.Int, id],
        ...targets.flatMap(([type, value], index): Param[] => [
          [`tt${index}`, sql.NVarChar(32), type],
          [`tv${index}`, sql.NVarChar(64), value],
        ]),
      ],
    );
  }
  return count;
}

async function seedSupportRequests(patients: PatientRow[], staffId: number, total: number): Promise<number> {
  if (!(await tableExists("dbo.patient_support_requests"))) return 0;
  const rows: Row[] = [];
  for (let i = 0; i < total && i < patients.length; i += 1) {
    const patient = patients[i]!;
    const when = daysAgo(int(0, 45));
    const bucket = i % 5;
    const status = bucket === 0 ? "pending" : bucket === 1 ? "processing" : "completed";
    const isPassword = i % 3 === 0;
    rows.push({
      tuple: `(@sc${i}, @sh${i}, @sl${i}, @se${i}, @sd${i}, @ss${i}, @sm${i}, @sp${i}, @sa${i}, @sn${i}, @si${i}, @sw${i})`,
      params: [
        [`sc${i}`, sql.NVarChar(64), isPassword ? "temporary_password" : "diagnostic_access_code"],
        [`sh${i}`, sql.NVarChar(64), patient.hisId],
        [`sl${i}`, sql.NVarChar(100), patient.lastName],
        [`se${i}`, sql.NVarChar(255), patient.email.split("\n").pop() ?? null],
        [`sd${i}`, sql.NVarChar(1000), isPassword
          ? "I forgot the password for the portal and cannot sign in."
          : "The access code in my email is expired. Please send a new one."],
        [`ss${i}`, sql.NVarChar(32), status],
        [`sm${i}`, sql.Int, status === "pending" ? null : patient.id!],
        [`sp${i}`, sql.Int, status === "completed" ? staffId : null],
        [`sa${i}`, sql.DateTimeOffset, status === "completed" ? when : null],
        [`sn${i}`, sql.NVarChar(500), status === "completed" ? "Verified by mobile number and re-sent the code." : null],
        [`si${i}`, sql.NVarChar(64), `198.15.0.${int(20, 240)}`],
        [`sw${i}`, sql.DateTimeOffset, when],
      ],
    });
  }
  return insertRows(
    "dbo.patient_support_requests",
    ["category", "patient_his_id", "last_name", "contact_email", "details", "status", "matched_patient_id",
     "processed_by_id", "processed_at", "admin_notes", "requester_ip_hash", "created_at", "updated_at"],
    rows.map((row) => ({ tuple: row.tuple.replace(")", ", SYSDATETIMEOFFSET())"), params: row.params })),
    20,
  );
}

/** The admin overview reads audit_logs for its activity trend, so a portal without rows looks flat. */
async function seedAuditLog(
  actors: Array<{ id: number; name: string }>,
  patients: PatientRow[],
  docs: PlannedDocument[],
  total: number,
): Promise<number> {
  if (actors.length === 0 || patients.length === 0 || !(await tableExists("dbo.audit_logs"))) return 0;
  const actions = ["login", "logout", "upload", "view", "download", "access_code_regen", "access_denied"];
  const rows: Row[] = [];
  for (let i = 0; i < total; i += 1) {
    const actor = pick(actors);
    const action = pick(actions);
    const patient = pick(patients);
    const doc = pick(docs);
    rows.push({
      tuple: `(@aa${i}, @au${i}, @an${i}, @ah${i}, @ar${i}, @ai${i}, @ad${i}, @aw${i})`,
      params: [
        [`aa${i}`, sql.NVarChar(32), action],
        [`au${i}`, sql.Int, actor.id],
        [`an${i}`, sql.NVarChar(200), actor.name],
        [`ah${i}`, sql.NVarChar(64), patient.hisId],
        [`ar${i}`, sql.Int, action === "upload" || action === "download" || action === "view" ? doc.resultId ?? null : null],
        [`ai${i}`, sql.NVarChar(64), `198.15.0.${int(20, 240)}`],
        [`ad${i}`, sql.NVarChar(sql.MAX), `Demo ${action} recorded by seed-demo.`],
        [`aw${i}`, sql.DateTimeOffset, daysAgo(int(0, 180))],
      ],
    });
  }
  return insertRows(
    "dbo.audit_logs",
    ["action", "user_id", "user_name", "patient_his_id", "result_id", "ip_address", "details", "created_at"],
    rows,
    80,
  );
}

async function seedOurDoctors(): Promise<number> {
  if (!(await tableExists("dbo.hospital_doctors"))) {
    console.log("Our Doctors:   dbo.hospital_doctors is missing — apply migrations 034 and 035");
    return 0;
  }
  const hasDescription = await columnExists("dbo.hospital_doctors", "description");
  let count = 0;
  for (const [fullName, specialty, description] of OUR_DOCTORS) {
    const inserted = await run(
      hasDescription
        ? `INSERT INTO dbo.hospital_doctors (full_name, specialty, description, is_active, sort_order)
           OUTPUT INSERTED.id
           SELECT @name, @specialty, @description, 1, @sort
           WHERE NOT EXISTS (SELECT 1 FROM dbo.hospital_doctors WHERE full_name = @name);`
        : `INSERT INTO dbo.hospital_doctors (full_name, specialty, is_active, sort_order)
           OUTPUT INSERTED.id
           SELECT @name, @specialty, 1, @sort
           WHERE NOT EXISTS (SELECT 1 FROM dbo.hospital_doctors WHERE full_name = @name);`,
      [
        ["name", sql.NVarChar(150), fullName],
        ["specialty", sql.NVarChar(120), specialty],
        ["description", sql.NVarChar(sql.MAX), description],
        ["sort", sql.Int, (count + 1) * 10],
      ],
    );
    if (inserted.length > 0) count += 1;
  }
  const existing = await run("SELECT COUNT(*) AS total FROM dbo.hospital_doctors WHERE is_active = 1");
  return count > 0 ? count : Number(existing[0]?.total ?? 0);
}

/* -------------------------------------------------------------------------- */
/* orchestration                                                               */
/* -------------------------------------------------------------------------- */

export interface DemoSeedSummary {
  database: string;
  accounts: number;
  patients: number;
  documents: number;
  files: number;
  reviews: number;
  notes: number;
  prescriptions: number;
  notifications: number;
  threads: number;
  announcements: number;
  supportRequests: number;
  auditRows: number;
  doctors: number;
}

export async function seed(): Promise<DemoSeedSummary> {
  loadRootEnv();

  const database = argValue("db", process.env.DB_DEMO_DATABASE ?? DEFAULT_DEMO_DATABASE);
  assertDemoSeedAllowed(process.env, database);
  const scaleName = argValue("scale", "realistic") as DemoScaleName;
  const scale = DEMO_SCALES[scaleName];
  if (!scale) throw new Error(`Unknown --scale "${scaleName}". Use light, realistic or heavy.`);
  random = makeRandom(20261224 + scale.patients);

  process.env.DB_DATABASE = database;
  await initDb();

  const target = await run("SELECT @@SERVERNAME AS srv, DB_NAME() AS db");
  const resolved = String(target[0]?.db ?? "");
  if (resolved.toLowerCase() === LIVE_DATABASE_NAME.toLowerCase()) {
    await closePool();
    throw new Error(`Connection resolved to the live database "${resolved}". Aborting before any write.`);
  }
  console.log(`Target database: ${String(target[0]?.srv)} / ${resolved}`);
  console.log(`Scale:           ${scaleName} — ${scale.patients} patients across ${scale.months} months`);
  console.log(`Result files:    ${ensureStorageReady()}\n`);

  if (!(await tableExists("dbo.results"))) {
    throw new Error(
      `dbo.results is missing in ${resolved}. Give the demo database the portal schema first — docs/29-DEMO-TENANT.md, step 1.`,
    );
  }

  // Notifications, messages, prescriptions and audit rows are appended, not merged, so a second run
  // without a clear would double them. A deliberate reset produces a predictable screenshot set.
  const existing = await run(`SELECT COUNT(*) AS total FROM dbo.patients WHERE patient_his_id LIKE N'${DEMO_HIS_PREFIX}%'`);
  if (Number(existing[0]?.total ?? 0) > 0 && !process.argv.includes("--force")) {
    throw new Error(
      `${existing[0]?.total} demo patients already exist in ${resolved}. Clear them first: pnpm --dir scripts run clear-demo -- --yes`,
    );
  }

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);
  const accessCodeHash = await bcrypt.hash(DEMO_ACCESS_CODE, 12);

  const departmentIds = await ensureReferenceData();

  const ids: Record<string, number> = {};
  for (const spec of [...Object.values(DEMO_ACCOUNTS), ...DEMO_PHYSICIANS]) {
    ids[spec.username] = await upsertUser(spec, passwordHash);
  }
  const staffId = ids["demo.staff"]!;
  const adminId = ids["demo.admin"]!;
  const uploaderIds = [staffId, ids["demo.lab"]!, ids["demo.rad"]!].filter(Boolean);
  const physicianIds = [ids["demo.doctor"]!, ...DEMO_PHYSICIANS.map((spec) => ids[spec.username]!)].filter(Boolean);
  console.log(`Accounts:        ${Object.keys(ids).length} staff, doctor and admin logins ready`);

  const patients = buildPatientRows(scale);
  await insertPatientAccounts(patients, passwordHash);
  await insertPatients(patients, accessCodeHash);
  const portalPatients = patients.filter((patient) => patient.userId && patient.id);
  console.log(`Patients:        ${patients.length} rows, ${portalPatients.length} with portal logins`);

  const docs = planDocuments(patients, scale);
  await insertDocuments(docs, uploaderIds, accessCodeHash);
  const files = await writeDocumentFiles(docs);
  console.log(`Documents:       ${docs.length} rows, ${files} PDFs written`);

  const docsByPatient = new Map<number, PlannedDocument[]>();
  for (const doc of docs) {
    if (!doc.resultId) continue;
    const list = docsByPatient.get(doc.patientId) ?? [];
    list.push(doc);
    docsByPatient.set(doc.patientId, list);
  }
  const stored = [...docsByPatient.values()].flat();

  const { reviews } = await linkPhysicians(docsByPatient, patients, physicianIds, staffId, scale);
  const { notes, prescriptions } = await seedClinicalExtras(patients, physicianIds);
  await seedDepartments(patients, departmentIds, staffId);
  console.log(`Clinical:        reviewed ${reviews} documents, ${notes} notes, ${prescriptions} prescriptions`);

  const notifications = await seedNotifications([
    ...portalPatients.map((patient) => ({ userId: patient.userId!, docs: docsByPatient.get(patient.id!) ?? [] })),
    ...[...physicianIds, ...uploaderIds, adminId].map((userId) => ({ userId, docs: [] as PlannedDocument[] })),
  ]);
  const threads = await seedMessages(portalPatients, [staffId, ids["demo.lab"]!, ids["demo.rad"]!], docsByPatient, scale.threads);
  const announcements = await seedAnnouncements(adminId, staffId);
  const supportRequests = await seedSupportRequests(patients, staffId, scale.supportRequests);
  const auditRows = await seedAuditLog(
    [
      ...portalPatients.map((patient) => ({ id: patient.userId!, name: patient.username ?? "" })),
      ...Object.entries(ids).map(([username, id]) => ({ id, name: username })),
    ],
    patients,
    stored,
    scale.auditRows,
  );
  const doctors = await seedOurDoctors();
  console.log(`Engagement:      ${notifications} notifications, ${threads} threads, ${announcements} announcements, ${supportRequests} support requests`);
  console.log(`Audit:           ${auditRows} rows, Our Doctors: ${doctors} cards`);

  return {
    database: resolved,
    accounts: Object.keys(ids).length + portalPatients.length,
    patients: patients.length,
    documents: docs.length,
    files,
    reviews,
    notes,
    prescriptions,
    notifications,
    threads,
    announcements,
    supportRequests,
    auditRows,
    doctors,
  };
}

async function main(): Promise<void> {
  const scaleName = argValue("scale", "realistic");
  const database = argValue("db", process.env.DB_DEMO_DATABASE ?? DEFAULT_DEMO_DATABASE);
  const scale = DEMO_SCALES[scaleName as DemoScaleName];
  const estimate = scale
    ? Math.round(scale.patients * ((scale.documentsPerPatient[0] + scale.documentsPerPatient[1]) / 2))
    : 0;
  if (!process.argv.includes("--yes")) {
    console.log(
      [
        "Seeds a bulk demo tenant into a SEPARATE database. The live portal is never the target.",
        "",
        `  target     --db=${database}`,
        `             refuses ${LIVE_DATABASE_NAME} even if .env points there`,
        `  scale      --scale=${scaleName}  (${scale?.patients ?? "?"} patients / ${scale?.months ?? "?"} months, about ${estimate} documents)`,
        `  password   ${DEMO_PASSWORD}          (every demo account)`,
        `  access     ${DEMO_ACCESS_CODE}       (every released demo document)`,
        "",
        "  writes     users, patients, results + PDFs, physician assignments, reviews, notes,",
        "             prescriptions, department membership, notifications, messages, announcements,",
        "             support requests, audit rows, Our Doctors cards",
        "  never      LiveDB_ACE or ShanScheduler — neither pool is imported by this file",
        "",
        'Re-run with "--yes" to proceed.',
        "Undo with:  pnpm --dir scripts run clear-demo -- --yes",
      ].join("\n"),
    );
    process.exit(1);
  }
  await seed();
  console.log(
    [
      "",
      "Demo tenant ready. Point .env at the same database, restart the API, then:",
      `  Patient   ${DEMO_PATIENT_USERNAME}  /  ${DEMO_PASSWORD}  /  last name "Demo"`,
      `  Unlock    ${DEMO_ACCESS_CODE}  for any released document`,
      `  Staff     demo.staff, demo.lab, demo.rad, demo.endo  /  ${DEMO_PASSWORD}`,
      `  Doctor    demo.doctor, demo.doc2 ... demo.doc6  /  ${DEMO_PASSWORD}`,
      `  Admin     demo.admin  /  ${DEMO_PASSWORD}`,
      "",
      "Other patient logins exist for volume only (demo.pt002 onward); their last names are in the",
      "Patients list. Appointments and payments stay thin because they read ShanScheduler and HIS.",
    ].join("\n"),
  );
}

if (isMainModule()) {
  main()
    .then(async () => {
      await closePool().catch(() => undefined);
    })
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await closePool().catch(() => undefined);
      process.exit(1);
    });
}
