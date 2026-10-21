import { getPool, request, sql } from "../pool";

export type PhysicianNoteRow = {
  id: number;
  patientId: number;
  physicianId: number;
  bodyHtml: string;
  bodyText: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const NOTE_COLUMNS = `id, patient_id, physician_id, body_html, body_text, created_at, updated_at`;

function mapNote(row: Record<string, unknown>): PhysicianNoteRow {
  return {
    id: Number(row.id),
    patientId: Number(row.patient_id),
    physicianId: Number(row.physician_id),
    bodyHtml: String(row.body_html ?? ""),
    bodyText: row.body_text == null ? null : String(row.body_text),
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at)),
    updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(String(row.updated_at)),
  };
}

/** True when 021_physician_patient_notes.sql has been applied. */
export async function schemaReady(): Promise<boolean> {
  try {
    await getPool();
    const result = await request().query(`
      SELECT OBJECT_ID(N'dbo.physician_patient_notes', N'U') AS notes_oid
    `);
    const row = result.recordset[0] as { notes_oid?: number | null } | undefined;
    return Boolean(row?.notes_oid);
  } catch {
    return false;
  }
}

/** Only the authoring physician's notes for this patient, newest first. */
export async function listNotesForPhysician(patientId: number, physicianId: number): Promise<PhysicianNoteRow[]> {
  await getPool();
  const result = await request()
    .input("patientId", sql.Int, patientId)
    .input("physicianId", sql.Int, physicianId)
    .query(`
      SELECT ${NOTE_COLUMNS}
      FROM dbo.physician_patient_notes
      WHERE patient_id = @patientId AND physician_id = @physicianId AND deleted_at IS NULL
      ORDER BY updated_at DESC, id DESC
    `);
  return (result.recordset as Record<string, unknown>[]).map(mapNote);
}

export async function findNoteForPhysician(noteId: number, physicianId: number): Promise<PhysicianNoteRow | undefined> {
  await getPool();
  const result = await request()
    .input("id", sql.Int, noteId)
    .input("physicianId", sql.Int, physicianId)
    .query(`
      SELECT ${NOTE_COLUMNS}
      FROM dbo.physician_patient_notes
      WHERE id = @id AND physician_id = @physicianId AND deleted_at IS NULL
    `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapNote(row) : undefined;
}

export async function createNote(input: {
  patientId: number;
  physicianId: number;
  bodyHtml: string;
  bodyText: string;
}): Promise<PhysicianNoteRow> {
  await getPool();
  const result = await request()
    .input("patientId", sql.Int, input.patientId)
    .input("physicianId", sql.Int, input.physicianId)
    .input("bodyHtml", sql.NVarChar(sql.MAX), input.bodyHtml)
    .input("bodyText", sql.NVarChar(sql.MAX), input.bodyText)
    .query(`
      INSERT INTO dbo.physician_patient_notes (patient_id, physician_id, body_html, body_text)
      OUTPUT INSERTED.id, INSERTED.patient_id, INSERTED.physician_id, INSERTED.body_html,
             INSERTED.body_text, INSERTED.created_at, INSERTED.updated_at
      VALUES (@patientId, @physicianId, @bodyHtml, @bodyText)
    `);
  return mapNote(result.recordset[0] as Record<string, unknown>);
}

/** Updates only when the note belongs to this physician. */
export async function updateNote(input: {
  id: number;
  physicianId: number;
  bodyHtml: string;
  bodyText: string;
}): Promise<PhysicianNoteRow | undefined> {
  await getPool();
  const result = await request()
    .input("id", sql.Int, input.id)
    .input("physicianId", sql.Int, input.physicianId)
    .input("bodyHtml", sql.NVarChar(sql.MAX), input.bodyHtml)
    .input("bodyText", sql.NVarChar(sql.MAX), input.bodyText)
    .query(`
      UPDATE dbo.physician_patient_notes
      SET body_html = @bodyHtml, body_text = @bodyText, updated_at = SYSDATETIMEOFFSET()
      OUTPUT INSERTED.id, INSERTED.patient_id, INSERTED.physician_id, INSERTED.body_html,
             INSERTED.body_text, INSERTED.created_at, INSERTED.updated_at
      WHERE id = @id AND physician_id = @physicianId AND deleted_at IS NULL
    `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapNote(row) : undefined;
}

export async function softDeleteNote(id: number, physicianId: number): Promise<boolean> {
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .input("physicianId", sql.Int, physicianId)
    .query(`
      UPDATE dbo.physician_patient_notes
      SET deleted_at = SYSDATETIMEOFFSET()
      WHERE id = @id AND physician_id = @physicianId AND deleted_at IS NULL
    `);
  return (result.rowsAffected[0] ?? 0) > 0;
}
