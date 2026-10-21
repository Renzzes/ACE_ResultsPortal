import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, customFetch } from "@workspace/api-client-react";
import { Lock, NotebookPen, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { EmptyState, Skeleton } from "@/components/doctor/shared";
import { NOTE_CONTENT_CLASSES, RichTextEditor } from "@/components/doctor/rich-text-editor";
import { useToast } from "@/hooks/use-toast";
import { noteHtmlToPlainText, sanitizeNoteHtml } from "@/lib/note-html";

export type PhysicianNote = {
  id: number;
  patientId: number;
  bodyHtml: string;
  bodyText: string;
  createdAt: string;
  updatedAt: string;
};

export function physicianNotesQueryKey(patientId: number) {
  return ["/api/physician/patients", patientId, "notes"] as const;
}

function formatNoteStamp(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });
}

function errorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

function hasContent(html: string) {
  return noteHtmlToPlainText(html).length > 0 || /<(img|hr|table)\b/i.test(html);
}

function NoteComposer({
  patientId,
  note,
  onDone,
}: {
  patientId: number;
  note?: PhysicianNote;
  onDone?: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [html, setHtml] = useState(note?.bodyHtml ?? "");
  const [resetKey, setResetKey] = useState(0);

  const save = useMutation({
    mutationFn: () =>
      note
        ? customFetch<PhysicianNote>(`/api/physician/notes/${note.id}`, {
            method: "PUT",
            body: JSON.stringify({ bodyHtml: html }),
          })
        : customFetch<PhysicianNote>(`/api/physician/patients/${patientId}/notes`, {
            method: "POST",
            body: JSON.stringify({ bodyHtml: html }),
          }),
    onSuccess: () => {
      toast({ title: note ? "Note updated" : "Note saved" });
      void queryClient.invalidateQueries({ queryKey: physicianNotesQueryKey(patientId) });
      if (!note) {
        setHtml("");
        setResetKey((key) => key + 1);
      }
      onDone?.();
    },
    onError: (err) => toast({ title: errorMessage(err, "Could not save the note"), variant: "destructive" }),
  });

  const canSave = hasContent(html) && !save.isPending;

  return (
    <div className="space-y-2">
      <RichTextEditor
        initialHtml={note?.bodyHtml ?? ""}
        resetKey={`${note?.id ?? "new"}-${resetKey}`}
        onChange={setHtml}
        placeholder={note ? "Edit your note…" : "Write a note about this patient…"}
        disabled={save.isPending}
      />
      <div className="flex items-center justify-end gap-2">
        {onDone ? (
          <Button type="button" variant="outline" className="rounded-xl" onClick={onDone} disabled={save.isPending}>
            Cancel
          </Button>
        ) : null}
        <Button
          type="button"
          className="rounded-xl bg-[hsl(var(--doc-green))] text-white hover:opacity-95"
          disabled={!canSave}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "Saving…" : note ? "Save changes" : "Save note"}
        </Button>
      </div>
    </div>
  );
}

function NoteCard({ note, patientId }: { note: PhysicianNote; patientId: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const remove = useMutation({
    mutationFn: () => customFetch<void>(`/api/physician/notes/${note.id}`, { method: "DELETE" }),
    onSuccess: () => {
      toast({ title: "Note deleted" });
      void queryClient.invalidateQueries({ queryKey: physicianNotesQueryKey(patientId) });
    },
    onError: (err) => toast({ title: errorMessage(err, "Could not delete the note"), variant: "destructive" }),
  });

  const edited = note.updatedAt !== note.createdAt;

  return (
    <article className="doc-card rounded-2xl px-4 py-3">
      <div className="mb-2 flex items-start justify-between gap-3">
        <p className="text-xs doc-muted">
          {formatNoteStamp(note.createdAt)}
          {edited ? ` · Edited ${formatNoteStamp(note.updatedAt)}` : ""}
        </p>
        {!editing ? (
          <div className="flex flex-shrink-0 items-center gap-1">
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setEditing(true)}>
              <Pencil className="mr-1 h-3.5 w-3.5" />
              Edit
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-[hsl(var(--doc-maroon))]"
              disabled={remove.isPending}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" />
              Delete
            </Button>
          </div>
        ) : null}
      </div>
      {editing ? (
        <NoteComposer patientId={patientId} note={note} onDone={() => setEditing(false)} />
      ) : (
        <div className={NOTE_CONTENT_CLASSES} dangerouslySetInnerHTML={{ __html: sanitizeNoteHtml(note.bodyHtml) }} />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent className="doctor-shell">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this note?</AlertDialogTitle>
            <AlertDialogDescription>The note is removed from your Notes list. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>Delete note</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}

/** Doctor Portal > Patient > Notes. Notes are private to the doctor who writes them. */
export function PhysicianPatientNotes({ patientId }: { patientId: number }) {
  const notesQuery = useQuery({
    queryKey: physicianNotesQueryKey(patientId),
    queryFn: () => customFetch<PhysicianNote[]>(`/api/physician/patients/${patientId}/notes`),
    retry: false,
    refetchOnWindowFocus: false,
  });

  const notSetUp = notesQuery.error instanceof ApiError && notesQuery.error.status === 503;
  const notAllowed = notesQuery.error instanceof ApiError && notesQuery.error.status === 403;

  return (
    <div className="space-y-3">
      <div className="doc-card rounded-2xl px-4 py-3">
        <div className="mb-2 flex items-center gap-2">
          <NotebookPen className="h-4 w-4 text-[hsl(var(--doc-green))]" />
          <p className="text-sm font-semibold text-[hsl(var(--doc-text))]">New note</p>
          <span className="ml-auto inline-flex items-center gap-1 text-[11px] doc-muted">
            <Lock className="h-3 w-3" />
            Only you can see your notes
          </span>
        </div>
        {notSetUp ? (
          <p className="text-sm doc-muted">
            Doctor notes are not set up on the server yet. Ask the administrator to run the notes database update.
          </p>
        ) : notAllowed ? (
          <p className="text-sm doc-muted">You can write notes once this patient is on your care team or a result is assigned to you.</p>
        ) : (
          <NoteComposer patientId={patientId} />
        )}
      </div>

      {notesQuery.isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : notesQuery.isError ? (
        notSetUp || notAllowed ? null : (
          <div className="doc-card rounded-2xl">
            <EmptyState
              icon={NotebookPen}
              title="Could not load your notes"
              description={errorMessage(notesQuery.error, "Try again in a moment.")}
              compact
              action={
                <Button type="button" variant="outline" className="rounded-xl" onClick={() => void notesQuery.refetch()}>
                  Retry
                </Button>
              }
            />
          </div>
        )
      ) : (notesQuery.data ?? []).length === 0 ? (
        <div className="doc-card rounded-2xl">
          <EmptyState
            icon={NotebookPen}
            title="No notes yet"
            description="Notes you save for this patient appear here, newest first."
            compact
          />
        </div>
      ) : (
        (notesQuery.data ?? []).map((note) => <NoteCard key={note.id} note={note} patientId={patientId} />)
      )}
    </div>
  );
}
