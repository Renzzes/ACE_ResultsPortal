/**
 * Local demo tenant: four `demo.*` accounts plus fabricated portal-side content, so every role
 * has something to look at before real data is pointed at the portal.
 *
 * Writes ONLY to the portal database. LiveDB_ACE is never opened here — this script imports no HIS
 * or scheduler pool, so a HIS write is not possible by construction. Refuses to run when
 * NODE_ENV=production and requires an explicit --yes.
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
  sql,
} from "@workspace/db";

/** One password for all four accounts: easy to type, impossible to mistake for a real credential. */
export const DEMO_PASSWORD = "Demo@2026";
/** Every released demo document unlocks with this code. */
export const DEMO_ACCESS_CODE = "ACE-DEMO-2026";
export const DEMO_PATIENT_HIS_ID = "DEMO-PT-001";

export type DemoRole = "super_admin" | "medical_records" | "physician" | "patient";

export interface DemoAccountSpec {
  username: string;
  role: DemoRole;
  firstName: string;
  lastName: string;
  email: string;
}

export const DEMO_ACCOUNTS = {
  admin: {
    username: "demo.admin",
    role: "super_admin",
    firstName: "Demo",
    lastName: "Administrator",
    email: "demo.admin@example.com",
  },
  staff: {
    username: "demo.staff",
    role: "medical_records",
    firstName: "Demo",
    lastName: "Staff",
    email: "demo.staff@example.com",
  },
  doctor: {
    username: "demo.doctor",
    role: "physician",
    firstName: "Demo",
    lastName: "Doctor",
    email: "demo.doctor@example.com",
  },
  patient: {
    username: "demo.patient",
    role: "patient",
    firstName: "Maria Elena",
    lastName: "Demo",
    email: "demo.patient@example.com",
  },
} satisfies Record<string, DemoAccountSpec>;

type DemoCategory =
  | "laboratory"
  | "radiology"
  | "ultrasound"
  | "ct_scan"
  | "mri"
  | "ecg"
  | "rehabilitation";

interface DemoDocumentSpec {
  category: DemoCategory;
  title: string;
  status: "pending" | "released";
  releaseOption: "immediate" | "after_physician_review" | "scheduled";
  daysAgo: number;
  findings: Array<[string, string, string]>;
}

/** Eight documents: six the patient can unlock, one held for review, one awaiting release. */
const DEMO_DOCUMENTS: DemoDocumentSpec[] = [
  {
    category: "laboratory",
    title: "Complete Blood Count",
    status: "released",
    releaseOption: "immediate",
    daysAgo: 12,
    findings: [
      ["Hemoglobin", "13.8 g/dL", "12.0 - 16.0"],
      ["White blood cell count", "7.1 10^3/uL", "4.5 - 11.0"],
      ["Platelet count", "254 10^3/uL", "150 - 400"],
      ["Hematocrit", "41.2 %", "36.0 - 46.0"],
    ],
  },
  {
    category: "laboratory",
    title: "Fasting Blood Sugar",
    status: "released",
    releaseOption: "immediate",
    daysAgo: 12,
    findings: [
      ["Glucose, fasting", "104 mg/dL", "70 - 99"],
      ["HbA1c", "5.9 %", "below 5.7"],
    ],
  },
  {
    category: "radiology",
    title: "Chest X-Ray PA View",
    status: "released",
    releaseOption: "after_physician_review",
    daysAgo: 9,
    findings: [
      ["Lungs", "Clear, no consolidation", "Normal"],
      ["Heart size", "Normal cardiothoracic ratio", "Normal"],
      ["Impression", "No acute cardiopulmonary process", ""],
    ],
  },
  {
    category: "ultrasound",
    title: "Abdominal Ultrasound",
    status: "released",
    releaseOption: "immediate",
    daysAgo: 6,
    findings: [
      ["Liver", "Normal echotexture", "Normal"],
      ["Gallbladder", "No stones, wall 2 mm", "Normal"],
      ["Kidneys", "No hydronephrosis", "Normal"],
    ],
  },
  {
    category: "ecg",
    title: "12-Lead Electrocardiogram",
    status: "released",
    releaseOption: "immediate",
    daysAgo: 4,
    findings: [
      ["Rate", "72 bpm", "60 - 100"],
      ["Rhythm", "Normal sinus rhythm", "Normal"],
      ["Intervals", "PR 158 ms, QRS 92 ms, QTc 410 ms", "Normal"],
    ],
  },
  {
    category: "mri",
    title: "MRI Brain Without Contrast",
    status: "released",
    releaseOption: "scheduled",
    daysAgo: 3,
    findings: [
      ["Brain parenchyma", "No acute infarct or mass", "Normal"],
      ["Ventricles", "Normal in size and configuration", "Normal"],
      ["Impression", "Unremarkable study", ""],
    ],
  },
  {
    category: "ct_scan",
    title: "CT Chest Without Contrast",
    status: "pending",
    releaseOption: "immediate",
    daysAgo: 1,
    findings: [
      ["Lung windows", "Awaiting radiologist read", ""],
      ["Mediastinum", "Awaiting radiologist read", ""],
    ],
  },
  {
    category: "rehabilitation",
    title: "Rehabilitation Movement Assessment",
    status: "released",
    releaseOption: "immediate",
    daysAgo: 0,
    findings: [
      ["Cervical rotation", "Right 55 degrees, left 62 degrees", "Reduced right"],
      ["Shoulder flexion", "168 degrees", "Near full"],
      ["Plan", "Twice-weekly mobility program, four weeks", ""],
    ],
  },
];

export function assertDemoSeedAllowed(env = process.env): void {
  if ((env.NODE_ENV ?? "").toLowerCase() === "production") {
    throw new Error("The demo tenant is development-only and must not be seeded in production.");
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d;
}

type Param = [name: string, type: unknown, value: unknown];

async function run(query: string, params: Param[] = []): Promise<Record<string, unknown>[]> {
  const pool = await getPool();
  const req = pool.request();
  for (const [name, type, value] of params) req.input(name, type as never, value as never);
  const result = await req.query(query);
  return result.recordset as Record<string, unknown>[];
}

async function insertReturningId(query: string, params: Param[] = []): Promise<number> {
  const rows = await run(query, params);
  return Number((rows[0]?.id as number | undefined) ?? 0);
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await run(
    `SELECT CASE WHEN OBJECT_ID(N'${name}', N'U') IS NULL THEN 0 ELSE 1 END AS present`,
  );
  return Number(rows[0]?.present ?? 0) === 1;
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await run(
    `SELECT CASE WHEN COL_LENGTH(N'${table}', N'${column}') IS NULL THEN 0 ELSE 1 END AS present`,
  );
  return Number(rows[0]?.present ?? 0) === 1;
}

async function insertUser(spec: DemoAccountSpec, passwordHash: string): Promise<number> {
  return insertReturningId(
    `MERGE dbo.users AS target
     USING (SELECT @username AS username) AS source
       ON target.username = source.username
     WHEN MATCHED THEN
       UPDATE SET password_hash = @passwordHash, role = @role, is_active = 1,
                  failed_login_attempts = 0, locked_until = NULL, must_change_password = 0,
                  first_name = @firstName, last_name = @lastName, email = @email,
                  updated_at = SYSDATETIMEOFFSET()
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
}

async function upsertDemoPatient(portalUserId: number, passwordHash: string): Promise<number> {
  const spec = DEMO_ACCOUNTS.patient;
  // patients.email carries "username<newline>email"; the portal resolves a login identifier from it.
  return insertReturningId(
    `MERGE dbo.patients AS target
     USING (SELECT @hisId AS patient_his_id) AS source
       ON target.patient_his_id = source.patient_his_id
     WHEN MATCHED THEN
       UPDATE SET first_name = @firstName, last_name = @lastName, date_of_birth = @dob,
                  mobile_number = @mobile, email = @email, access_code_hash = @passwordHash,
                  portal_user_id = @portalUserId, updated_at = SYSDATETIMEOFFSET()
     WHEN NOT MATCHED THEN
       INSERT (patient_his_id, last_name, first_name, middle_name, date_of_birth, mobile_number,
               email, access_code_hash, created_by_id, portal_user_id)
       VALUES (@hisId, @lastName, @firstName, N'', @dob, @mobile, @email, @passwordHash, NULL, @portalUserId)
     OUTPUT INSERTED.id;`,
    [
      ["hisId", sql.NVarChar(64), DEMO_PATIENT_HIS_ID],
      ["firstName", sql.NVarChar(100), spec.firstName],
      ["lastName", sql.NVarChar(100), spec.lastName],
      ["dob", sql.Date, new Date("1985-03-12T12:00:00Z")],
      ["mobile", sql.NVarChar(32), "+63 900 000 0000"],
      ["email", sql.NVarChar(255), `${spec.username}\n${spec.email}`],
      ["passwordHash", sql.NVarChar(255), passwordHash],
      ["portalUserId", sql.Int, portalUserId],
    ],
  );
}

async function insertResult(input: {
  patientId: number;
  uploadedById: number;
  spec: DemoDocumentSpec;
  accessCodeHash: string | null;
  uploadedAt: Date;
}): Promise<{ id: number; bytes: number }> {
  const originalFileName = `DEMO-${input.spec.title.replace(/[^A-Za-z0-9]+/g, "-")}.pdf`;
  const id = await insertReturningId(
    `INSERT INTO dbo.results
       (patient_id, category, file_name, original_file_name, file_type, file_size_bytes,
        release_option, scheduled_release_date, date_released, status, remarks, uploaded_by_id,
        uploaded_at, created_at, updated_at, access_code_hash, access_code_issued_at)
     OUTPUT INSERTED.id
     VALUES (@patientId, @category, N'placeholder.pdf', @originalFileName, N'pdf', 0,
             @releaseOption, @scheduledRelease, @dateReleased, @status, @remarks, @uploadedById,
             @uploadedAt, @uploadedAt, SYSDATETIMEOFFSET(), @accessCodeHash, @accessCodeIssuedAt);`,
    [
      ["patientId", sql.Int, input.patientId],
      ["category", sql.NVarChar(32), input.spec.category],
      ["originalFileName", sql.NVarChar(255), originalFileName],
      ["releaseOption", sql.NVarChar(32), input.spec.releaseOption],
      ["scheduledRelease", sql.Date, input.spec.releaseOption === "scheduled" ? input.uploadedAt : null],
      ["dateReleased", sql.DateTimeOffset, input.spec.status === "released" ? input.uploadedAt : null],
      ["status", sql.NVarChar(16), input.spec.status],
      ["remarks", sql.NVarChar(sql.MAX), "Demo fixture — safe to delete."],
      ["uploadedById", sql.Int, input.uploadedById],
      ["uploadedAt", sql.DateTimeOffset, input.uploadedAt],
      ["accessCodeHash", sql.NVarChar(255), input.accessCodeHash],
      ["accessCodeIssuedAt", sql.DateTimeOffset, input.accessCodeHash ? input.uploadedAt : null],
    ],
  );

  const fileName = finalRelativeName(id, "pdf");
  const bytes = await buildDemoPdf(input.spec, originalFileName);
  const absolute = path.join(ensureStorageReady(), ...fileName.split("/"));
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, bytes);

  await run(
    `UPDATE dbo.results SET file_name = @fileName, file_size_bytes = @bytes WHERE id = @id;`,
    [
      ["fileName", sql.NVarChar(255), fileName],
      ["bytes", sql.BigInt, bytes.length],
      ["id", sql.Int, id],
    ],
  );
  return { id, bytes: bytes.length };
}

async function buildDemoPdf(spec: DemoDocumentSpec, originalFileName: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(0.02, 0.24, 0.16);
  const ink = rgb(0.1, 0.13, 0.16);
  const muted = rgb(0.42, 0.47, 0.5);

  page.drawRectangle({ x: 0, y: 782, width: 595, height: 60, color: green });
  page.drawText("ACE MEDICAL CENTER - CEBU", { x: 40, y: 812, size: 15, font: bold, color: rgb(1, 1, 1) });
  page.drawText("Compassion. Expertise. A Healthier Cebu.", {
    x: 40,
    y: 794,
    size: 9,
    font: regular,
    color: rgb(0.85, 0.95, 0.9),
  });

  page.drawText(spec.title, { x: 40, y: 740, size: 18, font: bold, color: ink });
  page.drawText(`Category: ${spec.category.replace("_", " ")}`, {
    x: 40,
    y: 722,
    size: 10,
    font: regular,
    color: muted,
  });
  page.drawText("Patient: Maria Elena Demo     Patient ID: DEMO-PT-001     DOB: 1985-03-12", {
    x: 40,
    y: 702,
    size: 10,
    font: regular,
    color: ink,
  });
  page.drawText("Requested by: Demo Doctor", { x: 40, y: 686, size: 10, font: regular, color: ink });
  page.drawLine({ start: { x: 40, y: 668 }, end: { x: 555, y: 668 }, thickness: 1, color: green });

  page.drawText("Findings", { x: 40, y: 646, size: 12, font: bold, color: green });
  page.drawText("Analyte / Observation", { x: 40, y: 622, size: 10, font: bold, color: muted });
  page.drawText("Value", { x: 290, y: 622, size: 10, font: bold, color: muted });
  page.drawText("Reference", { x: 440, y: 622, size: 10, font: bold, color: muted });

  let y = 602;
  for (const [analyte, value, reference] of spec.findings) {
    page.drawText(analyte, { x: 40, y, size: 10, font: regular, color: ink, maxWidth: 240 });
    page.drawText(value, { x: 290, y, size: 10, font: regular, color: ink, maxWidth: 145 });
    page.drawText(reference, { x: 440, y, size: 10, font: regular, color: muted, maxWidth: 115 });
    y -= 20;
  }

  page.drawText("This document is synthetic demo data generated by scripts/src/seed-demo.ts.", {
    x: 40,
    y: 120,
    size: 10,
    font: bold,
    color: rgb(0.78, 0.06, 0.18),
  });
  page.drawText(`File: ${originalFileName}`, { x: 40, y: 104, size: 9, font: regular, color: muted });

  return Buffer.from(await doc.save());
}

async function linkPatientDepartments(patientId: number, staffId: number): Promise<string[]> {
  const linked: string[] = [];
  for (const code of ["medical_records", "laboratory", "radiology"]) {
    const rows = await run(`SELECT id FROM dbo.departments WHERE code = @code`, [
      ["code", sql.NVarChar(32), code],
    ]);
    const departmentId = Number((rows[0]?.id as number | undefined) ?? 0);
    if (!departmentId) continue;
    await run(
      `MERGE dbo.patient_departments AS target
       USING (SELECT @pid AS patient_id, @dep AS department_id) AS source
         ON target.patient_id = source.patient_id AND target.department_id = source.department_id
       WHEN NOT MATCHED THEN
         INSERT (patient_id, department_id, registered_by_id) VALUES (@pid, @dep, @staff);`,
      [
        ["pid", sql.Int, patientId],
        ["dep", sql.Int, departmentId],
        ["staff", sql.Int, staffId],
      ],
    );
    linked.push(code);
  }
  return linked;
}

async function seed(): Promise<void> {
  loadRootEnv();
  assertDemoSeedAllowed();
  await initDb();

  const target = await run(`SELECT @@SERVERNAME AS srv, DB_NAME() AS db`);
  const storageRoot = ensureStorageReady();
  console.log(`Target database: ${String(target[0]?.srv)} / ${String(target[0]?.db)}`);
  console.log(`Result files:    ${storageRoot}`);
  console.log("LiveDB_ACE is not connected to by this script.\n");

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);
  const accessCodeHash = await bcrypt.hash(DEMO_ACCESS_CODE, 12);

  const adminId = await insertUser(DEMO_ACCOUNTS.admin, passwordHash);
  const staffId = await insertUser(DEMO_ACCOUNTS.staff, passwordHash);
  const doctorId = await insertUser(DEMO_ACCOUNTS.doctor, passwordHash);
  const patientUserId = await insertUser(DEMO_ACCOUNTS.patient, passwordHash);
  const patientId = await upsertDemoPatient(patientUserId, passwordHash);
  console.log(
    `Accounts ready: demo.admin #${adminId}, demo.staff #${staffId}, demo.doctor #${doctorId}, ` +
      `demo.patient #${patientUserId} (patient #${patientId})`,
  );

  const already = await run(
    `SELECT COUNT(*) AS total FROM dbo.results WHERE patient_id = @pid AND original_file_name LIKE N'DEMO-%'`,
    [["pid", sql.Int, patientId]],
  );
  if (Number(already[0]?.total ?? 0) > 0) {
    console.log(
      "\nDemo documents already exist for this patient. Run \"pnpm --dir scripts run clear-demo -- --yes\" first to re-seed.",
    );
    return;
  }

  await run(
    `MERGE dbo.patient_physicians AS target
     USING (SELECT @pid AS patient_id, @doc AS physician_id) AS source
       ON target.patient_id = source.patient_id AND target.physician_id = source.physician_id
     WHEN NOT MATCHED THEN
       INSERT (patient_id, physician_id, assigned_by_id) VALUES (@pid, @doc, @staff);`,
    [
      ["pid", sql.Int, patientId],
      ["doc", sql.Int, doctorId],
      ["staff", sql.Int, staffId],
    ],
  );
  const linked = await linkPatientDepartments(patientId, staffId);
  console.log(`Department membership: ${linked.join(", ") || "none (dbo.departments empty)"}`);

  const seeded: Array<{ id: number; spec: DemoDocumentSpec }> = [];
  for (const spec of DEMO_DOCUMENTS) {
    const stored = await insertResult({
      patientId,
      uploadedById: staffId,
      spec,
      accessCodeHash: spec.status === "released" ? accessCodeHash : null,
      uploadedAt: daysAgo(spec.daysAgo),
    });
    seeded.push({ id: stored.id, spec });
    console.log(`  result #${stored.id}  ${spec.status.padEnd(8)} ${spec.title}  (${stored.bytes} B)`);
  }

  const released = seeded.filter((row) => row.spec.status === "released");
  for (const row of released) {
    await run(
      `MERGE dbo.result_physicians AS target
       USING (SELECT @rid AS result_id, @doc AS physician_id) AS source
         ON target.result_id = source.result_id AND target.physician_id = source.physician_id
       WHEN NOT MATCHED THEN
         INSERT (result_id, physician_id, assigned_by_id) VALUES (@rid, @doc, @staff);`,
      [
        ["rid", sql.Int, row.id],
        ["doc", sql.Int, doctorId],
        ["staff", sql.Int, staffId],
      ],
    );
  }

  // Two reviews: one the patient can read, one held back, so both states exist on screen.
  const review = (title: string, comment: string, patientVisible: boolean) => {
    const row = released.find((item) => item.spec.title === title);
    if (!row) return Promise.resolve();
    return run(
      `MERGE dbo.result_reviews AS target
       USING (SELECT @rid AS result_id, @doc AS physician_id) AS source
         ON target.result_id = source.result_id AND target.physician_id = source.physician_id
       WHEN MATCHED THEN
         UPDATE SET comment = @comment, patient_visible = @visible, reviewed_at = SYSDATETIMEOFFSET()
       WHEN NOT MATCHED THEN
         INSERT (result_id, physician_id, comment, patient_visible) VALUES (@rid, @doc, @comment, @visible);`,
      [
        ["rid", sql.Int, row.id],
        ["doc", sql.Int, doctorId],
        ["comment", sql.NVarChar(sql.MAX), comment],
        ["visible", sql.Bit, patientVisible],
      ],
    );
  };
  await review(
    "Chest X-Ray PA View",
    "Clear lung fields and a normal heart size. Nothing to treat; repeat only if the cough changes. — Demo Doctor",
    true,
  );
  await review(
    "Complete Blood Count",
    "Fasting glucose and HbA1c sit just above range. Lifestyle review at the next visit. Internal note, not released to the patient.",
    false,
  );

  const notes: Array<[string, string]> = [
    [
      "Follow-up: blood pressure review",
      "BP 132/84 today, down from 142/90. Advised the low-sodium plan and twice-weekly walking. Repeat office BP in four weeks.",
    ],
    [
      "Medication reconciliation",
      "Continuing amlodipine and metformin with good adherence and no side effects. Statin started after the lipid discussion.",
    ],
  ];
  for (const [heading, body] of notes) {
    await run(
      `INSERT INTO dbo.physician_patient_notes (patient_id, physician_id, body_html, body_text)
       VALUES (@pid, @doc, @html, @text);`,
      [
        ["pid", sql.Int, patientId],
        ["doc", sql.Int, doctorId],
        ["html", sql.NVarChar(sql.MAX), `<p><strong>${heading}</strong><br/>${body}</p>`],
        ["text", sql.NVarChar(sql.MAX), `${heading}\n${body}`],
      ],
    );
  }

  const prescriptions: Array<{
    status: "active" | "completed";
    diagnosis: string;
    instructions: string;
    items: Array<[string, string, string, string, string]>;
  }> = [
    {
      status: "active",
      diagnosis: "Essential hypertension with impaired fasting glucose",
      instructions: "Take with food. Bring this list to every visit.",
      items: [
        ["Amlodipine", "5 mg", "Once daily in the morning", "30 days", "30 tablets"],
        ["Metformin", "500 mg", "Twice daily after meals", "30 days", "60 tablets"],
        ["Atorvastatin", "20 mg", "Once daily at night", "30 days", "30 tablets"],
      ],
    },
    {
      status: "completed",
      diagnosis: "Acute bronchitis",
      instructions: "Finish the course even if the cough settles.",
      items: [
        ["Amoxicillin", "500 mg", "Three times daily for seven days", "7 days", "21 capsules"],
        ["Salbutamol inhaler", "100 mcg", "Two puffs as needed", "7 days", "1 inhaler"],
      ],
    },
  ];
  for (const rx of prescriptions) {
    const prescriptionId = await insertReturningId(
      `INSERT INTO dbo.prescriptions (patient_id, physician_id, status, diagnosis_or_indication, general_instructions, notes)
       OUTPUT INSERTED.id
       VALUES (@pid, @doc, @status, @diagnosis, @instructions, N'Demo prescription — safe to delete.');`,
      [
        ["pid", sql.Int, patientId],
        ["doc", sql.Int, doctorId],
        ["status", sql.NVarChar(32), rx.status],
        ["diagnosis", sql.NVarChar(500), rx.diagnosis],
        ["instructions", sql.NVarChar(sql.MAX), rx.instructions],
      ],
    );
    for (const [name, dosage, frequency, duration, quantity] of rx.items) {
      await run(
        `INSERT INTO dbo.prescription_items
           (prescription_id, medicine_name, generic_name, dosage, route, frequency, duration, quantity, instructions)
         VALUES (@rx, @name, @name, @dosage, N'oral', @frequency, @duration, @quantity, @instructions);`,
        [
          ["rx", sql.Int, prescriptionId],
          ["name", sql.NVarChar(255), name],
          ["dosage", sql.NVarChar(100), dosage],
          ["frequency", sql.NVarChar(100), frequency],
          ["duration", sql.NVarChar(100), duration],
          ["quantity", sql.NVarChar(100), quantity],
          ["instructions", sql.NVarChar(500), rx.instructions],
        ],
      );
    }
  }

  const recipients: Record<string, number> = {
    patient: patientUserId,
    staff: staffId,
    doctor: doctorId,
    admin: adminId,
  };
  const notifications: Array<[string, string, string, string]> = [
    ["patient", "Your result is ready to unlock", "A rehabilitation assessment is available in Your Diagnostic Results. Each document needs its own access code.", "normal"],
    ["patient", "Your imaging result is ready", "Your MRI Brain Without Contrast report has been released.", "normal"],
    ["patient", "Welcome to the demo account", "Everything in this account is synthetic test data created by seed-demo.ts.", "important"],
    ["staff", "One document awaiting release", "CT Chest Without Contrast for Maria Elena Demo is still pending.", "normal"],
    ["doctor", "Seven results assigned to you", "Two already carry a review; the rest are waiting on your comment.", "normal"],
    ["admin", "Demo tenant seeded", "Four demo accounts and eight synthetic documents are ready for local walkthroughs.", "normal"],
  ];
  for (const [who, title, body, priority] of notifications) {
    await run(
      `INSERT INTO dbo.notifications (recipient_user_id, type, title, body, entity_type, priority, is_read)
       VALUES (@recipient, N'demo_seed', @title, @body, N'demo', @priority, 0);`,
      [
        ["recipient", sql.Int, recipients[who]],
        ["title", sql.NVarChar(255), title],
        ["body", sql.NVarChar(1000), body],
        ["priority", sql.NVarChar(32), priority],
      ],
    );
  }

  const threadId = await insertReturningId(
    `INSERT INTO dbo.message_threads (subject, patient_id, created_by_id, is_closed)
     OUTPUT INSERTED.id
     VALUES (N'Demo - question about my lab results', @pid, @patient, 0);`,
    [
      ["pid", sql.Int, patientId],
      ["patient", sql.Int, patientUserId],
    ],
  );
  const conversation: Array<[number, string]> = [
    [patientUserId, "Hello, do I need to fast again before the repeat blood test?"],
    [staffId, "Good morning. Yes, at least ten hours without food; water is fine. Bring this request number to the laboratory."],
    [patientUserId, "Thank you. When will the result appear here?"],
    [staffId, "Usually within two working days. You will get a notification and a separate access code for that document."],
  ];
  for (const [sender, body] of conversation) {
    await run(
      `INSERT INTO dbo.messages (thread_id, sender_user_id, body) VALUES (@thread, @sender, @body);`,
      [
        ["thread", sql.Int, threadId],
        ["sender", sql.Int, sender],
        ["body", sql.NVarChar(sql.MAX), body],
      ],
    );
  }
  // The patient has not read the last reply, so the badge shows an unread thread.
  await run(
    `INSERT INTO dbo.message_participants (thread_id, user_id, last_read_at)
     VALUES (@thread, @patient, NULL), (@thread, @staff, SYSDATETIMEOFFSET());`,
    [
      ["thread", sql.Int, threadId],
      ["patient", sql.Int, patientUserId],
      ["staff", sql.Int, staffId],
    ],
  );

  const announcementId = await insertReturningId(
    `INSERT INTO dbo.announcements (title, body, priority, created_by_id, is_published, published_at, expires_at)
     OUTPUT INSERTED.id
     VALUES (N'Demo announcement - laboratory hours',
             N'Created by seed-demo.ts. The laboratory opens at 6:00 AM every Saturday next month.',
             N'normal', @admin, 1, SYSDATETIMEOFFSET(), DATEADD(day, 30, SYSDATETIMEOFFSET()));`,
    [["admin", sql.Int, adminId]],
  );
  await run(
    `INSERT INTO dbo.announcement_targets (announcement_id, target_type, target_value)
     VALUES (@ann, N'all_staff', NULL), (@ann, N'all_physicians', NULL);`,
    [["ann", sql.Int, announcementId]],
  );

  if (await tableExists("dbo.hospital_doctors")) {
    const withDescription = await columnExists("dbo.hospital_doctors", "description");
    const doctors: Array<[string, string, string]> = [
      [
        "Dr. Demo Pediatrician",
        "Pediatrics",
        "Board-certified paediatrician with the hospital since 2019. Sees children from newborn check-ups through adolescence and runs the immunisation clinic every Wednesday morning.",
      ],
      [
        "Dr. Demo Cardiologist",
        "Cardiology",
        "Interventional cardiologist. Consults for hypertension, cholesterol and post-event follow-up; outpatient echocardiography is booked through the cardiac diagnostics unit.",
      ],
      [
        "Dr. Demo Radiologist",
        "Radiology",
        "Reads chest, abdominal and musculoskeletal imaging, and reports most studies within two working days.",
      ],
    ];
    for (const [index, [fullName, specialty, description]] of doctors.entries()) {
      await run(
        withDescription
          ? `INSERT INTO dbo.hospital_doctors (full_name, specialty, photo_data_url, is_active, sort_order, description)
             VALUES (@name, @specialty, NULL, 1, @sort, @description);`
          : `INSERT INTO dbo.hospital_doctors (full_name, specialty, photo_data_url, is_active, sort_order)
             VALUES (@name, @specialty, NULL, 1, @sort);`,
        withDescription
          ? [
              ["name", sql.NVarChar(150), fullName],
              ["specialty", sql.NVarChar(120), specialty],
              ["sort", sql.Int, (index + 1) * 10],
              ["description", sql.NVarChar(2000), description],
            ]
          : [
              ["name", sql.NVarChar(150), fullName],
              ["specialty", sql.NVarChar(120), specialty],
              ["sort", sql.Int, (index + 1) * 10],
            ],
      );
    }
    console.log(`Our Doctors directory: ${doctors.length} demo rows added.`);
  } else {
    console.log(
      "dbo.hospital_doctors is missing — run docs/migration/sql/034_create_hospital_doctors.sql, then re-run this script for the directory rows.",
    );
  }
}

async function main(): Promise<void> {
  if (!process.argv.includes("--yes")) {
    console.log(
      [
        "This seeds a demo tenant into the portal database your .env points at.",
        "",
        `  accounts   ${Object.values(DEMO_ACCOUNTS).map((account) => account.username).join(", ")}`,
        `  password   ${DEMO_PASSWORD}  (all four accounts)`,
        `  code       ${DEMO_ACCESS_CODE}  (every released demo document)`,
        "  content    8 result PDFs, physician reviews and notes, prescriptions,",
        "             notifications, a message thread, an announcement, Our Doctors rows",
        "  never      LiveDB_ACE (read-only HIS) is not connected to",
        "",
        'Re-run with "--yes" to proceed.',
        "Remove everything again with:  pnpm --dir scripts run clear-demo -- --yes",
      ].join("\n"),
    );
    process.exit(1);
  }
  await seed();
  console.log("\nDemo tenant ready.");
  console.log(`  Patient:  /login -> demo.patient / ${DEMO_PASSWORD} / last name "Demo"`);
  console.log(`  Unlock:   ${DEMO_ACCESS_CODE} for any released document`);
  console.log(`  Staff:    /login -> demo.staff / ${DEMO_PASSWORD}`);
  console.log(`  Doctor:   /login -> demo.doctor / ${DEMO_PASSWORD}`);
  console.log(`  Admin:    /login -> demo.admin / ${DEMO_PASSWORD}`);
}

if (isMainModule()) {
  main()
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await closePool().catch(() => undefined);
      process.exit(1);
    })
    .then(() => closePool().catch(() => undefined));
}
