import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/admin-layout";
import { AdminCard, StatusPill } from "@/components/admin/shared";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  createAdminFaq,
  deleteAdminFaq,
  fetchAdminFaqs,
  updateAdminFaq,
  type FaqItem,
} from "@/lib/admin-api";
import {
  AlignLeft,
  ArrowDownWideNarrow,
  BookOpen,
  ClipboardList,
  HelpCircle,
  MessageCircleQuestion,
  Minus,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  ShieldOff,
  SortAsc,
  Trash2,
} from "lucide-react";

const MAX_QUESTION_LEN = 300;
const MAX_ANSWER_LEN = 2000;

function readErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "data" in err) {
    const data = (err as { data?: { error?: string } }).data;
    if (data?.error) return data.error;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function formatFaqDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** The setup state is the migration not being applied yet, which the API signals with a 503 naming the SQL file. */
function isSetupProblem(msg: string): boolean {
  return /migration|\.sql|not (?:been )?(?:applied|run)|037/i.test(msg);
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function FieldLabel({ text, required }: { text: string; required?: boolean }) {
  return (
    <span className="mb-1.5 block text-[13px] font-bold text-[#17221D]">
      {text}
      {required ? <span className="ml-0.5 text-[#C8102E]">*</span> : null}
    </span>
  );
}

function OrderChip({ sortOrder }: { sortOrder: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F3F6F4] px-2.5 py-1 text-[11px] font-semibold text-[#5B6B62]">
      <ArrowDownWideNarrow className="h-3 w-3 text-[#075C3B]" />
      Order {sortOrder}
    </span>
  );
}

type Draft = {
  question: string;
  answer: string;
  isActive: boolean;
  sortOrder: number;
};

const EMPTY_DRAFT: Draft = { question: "", answer: "", isActive: true, sortOrder: 0 };

function FaqDraftFields({
  draft,
  onChange,
  idPrefix,
}: {
  draft: Draft;
  onChange: (next: Draft) => void;
  idPrefix: string;
}) {
  return (
    <>
      <label className="block">
        <FieldLabel text="Question" required />
        <span className="relative block">
          <HelpCircle className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#8A9A92]" />
          <Input
            id={`${idPrefix}-question`}
            value={draft.question}
            onChange={(event) => onChange({ ...draft, question: event.target.value.slice(0, MAX_QUESTION_LEN) })}
            placeholder="e.g. How long does it take for my results to appear?"
            maxLength={MAX_QUESTION_LEN}
            className="h-11 border-[#DDE5E0] bg-white pl-9 pr-14 text-[14px]"
            required
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[11px] tabular-nums text-[#8A9A92]">
            {draft.question.length}/{MAX_QUESTION_LEN}
          </span>
        </span>
      </label>

      <label className="block">
        <FieldLabel text="Answer" required />
        <Textarea
          id={`${idPrefix}-answer`}
          value={draft.answer}
          onChange={(event) => onChange({ ...draft, answer: event.target.value.slice(0, MAX_ANSWER_LEN) })}
          placeholder="The answer patients see when they open this question."
          rows={7}
          maxLength={MAX_ANSWER_LEN}
          className="max-h-64 resize-y border-[#DDE5E0] bg-white text-[13px] leading-relaxed"
        />
        {/* Patients read this text verbatim, so the editor has to say the line breaks are kept. */}
        <p className="mt-1 text-[11px] leading-snug text-[#64706A]">
          Line breaks are preserved: patients read this exactly as you type it.
        </p>
        <span className="mt-1 block text-right text-[11px] tabular-nums text-[#8A9A92]">
          {draft.answer.length}/{MAX_ANSWER_LEN}
        </span>
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#DDE5E0] bg-[#F8FBF9] px-3 py-2.5">
          <span className="text-[13px] font-bold text-[#17221D]">Show in portal</span>
          <Switch
            checked={draft.isActive}
            onCheckedChange={(checked) => onChange({ ...draft, isActive: checked })}
            aria-label="Show this question in the Patient Portal"
            className="data-[state=checked]:bg-[#07864B]"
          />
        </div>
        <label className="block">
          <FieldLabel text="Order" />
          <span className="relative block">
            <SortAsc className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A9A92]" />
            <Input
              id={`${idPrefix}-sort-order`}
              type="number"
              value={String(draft.sortOrder)}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                onChange({ ...draft, sortOrder: Number.isFinite(parsed) ? parsed : 0 });
              }}
              min={0}
              max={9999}
              className="h-11 border-[#DDE5E0] bg-white pl-9 text-[14px] tabular-nums"
            />
          </span>
          <p className="mt-1 text-[11px] leading-snug text-[#64706A]">Lower numbers appear first.</p>
        </label>
      </div>
    </>
  );
}

export default function AdminFaqsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<FaqItem | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  const [viewing, setViewing] = useState<FaqItem | null>(null);
  const [deleting, setDeleting] = useState<FaqItem | null>(null);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [search, setSearch] = useState("");

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["admin-faqs"],
    queryFn: fetchAdminFaqs,
  });

  const faqs = useMemo(() => data?.data ?? [], [data]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return faqs;
    return faqs.filter(
      (faq) =>
        faq.question.toLowerCase().includes(q) || faq.answer.toLowerCase().includes(q),
    );
  }, [faqs, search]);

  const errorMessage = isError ? readErrorMessage(error, "Could not load FAQs.") : "";
  const isSetup = isError && isSetupProblem(errorMessage);

  async function invalidateFaqs() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin-faqs"] }),
      queryClient.invalidateQueries({ queryKey: ["portal-faqs"] }),
    ]);
  }

  const createMut = useMutation({
    mutationFn: () =>
      createAdminFaq({
        question: draft.question.trim(),
        answer: draft.answer,
        isActive: draft.isActive,
        sortOrder: draft.sortOrder,
      }),
    onSuccess: async (created) => {
      await invalidateFaqs();
      setDraft(EMPTY_DRAFT);
      setAddOpen(false);
      toast({
        title: "FAQ added",
        description: truncate(created.question, 80),
      });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not add FAQ"), variant: "destructive" });
    },
  });

  const updateMut = useMutation({
    mutationFn: (payload: {
      id: number;
      patch: Partial<Pick<FaqItem, "question" | "answer" | "isActive" | "sortOrder">>;
    }) => updateAdminFaq(payload.id, payload.patch),
    onSuccess: async () => {
      await invalidateFaqs();
      setEditing(null);
      setViewing(null);
      toast({ title: "FAQ updated" });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not update FAQ"), variant: "destructive" });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteAdminFaq(id),
    onSuccess: async () => {
      await invalidateFaqs();
      setDeleting(null);
      toast({ title: "FAQ removed" });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not delete FAQ"), variant: "destructive" });
    },
  });

  const anyPending = createMut.isPending || updateMut.isPending || deleteMut.isPending;

  function onAddSubmit(event: FormEvent) {
    event.preventDefault();
    if (!draft.question.trim()) {
      toast({ title: "Question is required", variant: "destructive" });
      return;
    }
    if (!draft.answer.trim()) {
      toast({ title: "Answer is required", variant: "destructive" });
      return;
    }
    createMut.mutate();
  }

  function openEdit(faq: FaqItem) {
    setEditing(faq);
    setEditDraft({
      question: faq.question,
      answer: faq.answer,
      isActive: faq.isActive,
      sortOrder: faq.sortOrder,
    });
  }

  function onEditSubmit(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    if (!editDraft.question.trim() || !editDraft.answer.trim()) {
      toast({ title: "Question and answer are required", variant: "destructive" });
      return;
    }
    updateMut.mutate({
      id: editing.id,
      patch: {
        question: editDraft.question.trim(),
        answer: editDraft.answer,
        isActive: editDraft.isActive,
        sortOrder: editDraft.sortOrder,
      },
    });
  }

  return (
    <AdminLayout
      title="FAQs"
      subtitle="Write the questions and answers shown in the Patient Portal dashboard FAQs card."
    >
      <AdminCard className="mb-4 border-[#D7EBDD] bg-[#F4FBF7] p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-[#DDEFE4] text-[#0B5C3B]">
              <MessageCircleQuestion className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-[17px] font-extrabold leading-tight text-[#0B5C3B]">
                Patient questions
              </h2>
              <p className="mt-0.5 max-w-2xl text-[13px] leading-snug text-[#5B6B62]">
                These are the questions patients see on their dashboard. When a patient clicks one,
                its answer opens in a dialog exactly as written here.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setDraft(EMPTY_DRAFT);
              setAddOpen(true);
            }}
            disabled={anyPending}
            className="inline-flex h-10 flex-shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#0B5C3B] px-4 text-[13px] font-bold text-white hover:bg-[#094C31] disabled:opacity-60"
          >
            <Plus className="h-4 w-4" />
            Add FAQ
          </button>
        </div>
      </AdminCard>

      {isError ? (
        <AdminCard className="p-5">
          {isSetup ? (
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-[#FBEFDD] text-[#8a5a2b]">
                <ClipboardList className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-[15px] font-extrabold text-[#0B5C3B]">Setup required</h2>
                <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[#5B6B62]">
                  The FAQ storage is not installed yet, so this page cannot save anything.
                </p>
                <p className="mt-2 whitespace-pre-line rounded-lg border border-[#E8EEEA] bg-[#F8FBF9] px-3 py-2.5 text-[12.5px] leading-relaxed text-[#2A3B52]">
                  {errorMessage}
                </p>
              </div>
            </div>
          ) : (
            <p className="py-4 text-center text-sm text-[#8E3344]">{errorMessage}</p>
          )}
        </AdminCard>
      ) : (
        <AdminCard className="overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-[#E8EEEA] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-[15px] font-extrabold text-[#0B5C3B]">FAQ List ({faqs.length})</h2>
              <p className="mt-0.5 text-[12.5px] text-[#64706A]">
                Only active questions appear in the Patient Portal &ldquo;FAQs&rdquo; card.
              </p>
            </div>
            <span className="relative block w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A9A92]" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search question or answer…"
                className="h-10 border-[#DDE5E0] bg-white pl-9"
              />
            </span>
          </div>

          {isLoading ? (
            <div className="space-y-3 p-5">
              {Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-xl border border-[#E8EEEA] bg-[#F6F9F7]"
                />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <p className="px-5 py-10 text-center text-sm text-[#64706A]">
              {search
                ? "No questions or answers match your search."
                : "No FAQs added yet. Add your first question above."}
            </p>
          ) : (
            <div className="space-y-3 p-5">
              {filtered.map((faq) => {
                const open = Boolean(expanded[faq.id]);
                const needsExpand = faq.answer.length > 180;
                return (
                  <article
                    key={faq.id}
                    className="relative overflow-hidden rounded-2xl border border-[#E3EDE7] bg-white p-4 shadow-[0_4px_14px_rgb(21_61_43_/_0.05)] sm:p-5"
                  >
                    <span
                      className="pointer-events-none absolute -bottom-10 -right-8 h-24 w-24 rounded-full bg-[#EAF7EF]"
                      aria-hidden
                    />
                    <div className="relative flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <p className="flex items-start gap-2 text-[14.5px] font-bold leading-snug text-[#17221D]">
                          <HelpCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#075C3B]" />
                          <span>{faq.question}</span>
                        </p>
                        <p
                          className={`mt-2 pl-6 text-[13px] leading-relaxed text-[#2A3B52] ${
                            open ? "whitespace-pre-line" : "line-clamp-2"
                          }`}
                        >
                          {open ? faq.answer : truncate(faq.answer, 180)}
                        </p>
                        {needsExpand ? (
                          <button
                            type="button"
                            onClick={() => setExpanded((prev) => ({ ...prev, [faq.id]: !open }))}
                            className="mt-1.5 inline-flex items-center gap-1 pl-6 text-[12px] font-semibold text-[#075C3B] hover:underline"
                          >
                            {open ? (
                              <>
                                <Minus className="h-3 w-3" />
                                Show less
                              </>
                            ) : (
                              <>
                                <AlignLeft className="h-3 w-3" />
                                Show full answer
                              </>
                            )}
                          </button>
                        ) : null}
                        <div className="mt-3 flex flex-wrap items-center gap-2 pl-6">
                          <StatusPill active={faq.isActive} />
                          <OrderChip sortOrder={faq.sortOrder} />
                          <span className="text-[11px] text-[#8A9A92]">
                            Updated {formatFaqDate(faq.updatedAt)}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-shrink-0 items-center gap-1 sm:flex-col sm:items-end">
                        <button
                          type="button"
                          onClick={() => setViewing(faq)}
                          aria-label={`Preview ${faq.question}`}
                          title="Preview answer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBE0D4] bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#075C3B] transition hover:border-[#07864B] hover:bg-[#F3FAF6]"
                        >
                          <BookOpen className="h-3.5 w-3.5" />
                          Preview
                        </button>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(faq)}
                            disabled={anyPending}
                            aria-label={`Edit ${faq.question}`}
                            title="Edit"
                            className="rounded-lg bg-[#F1F5F2] p-1.5 text-[#3F4E47] hover:bg-[#E4F5EC] disabled:opacity-60"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleting(faq)}
                            disabled={anyPending}
                            aria-label={`Delete ${faq.question}`}
                            title="Delete"
                            className="rounded-lg bg-[#FBECEF] p-1.5 text-[#C8102E] hover:bg-[#F7D9DF] disabled:opacity-60"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </AdminCard>
      )}

      <Dialog open={addOpen} onOpenChange={(open) => (open ? setAddOpen(true) : setAddOpen(false))}>
        <DialogContent className="ace-scroll max-h-[88vh] w-[min(96vw,34rem)] overflow-y-auto rounded-2xl border-[#E3EDE7] bg-white">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-2 text-[#153D2B]">
              <Plus className="h-4 w-4 text-[#07864B]" />
              Add FAQ
            </DialogTitle>
            <DialogDescription className="text-[#64706A]">
              Write the question patients click on their dashboard and the answer they read after.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onAddSubmit} className="space-y-4">
            <FaqDraftFields draft={draft} onChange={setDraft} idPrefix="faq-add" />
            <div className="flex flex-wrap items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => {
                  setDraft(EMPTY_DRAFT);
                  setAddOpen(false);
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#DDE5E0] bg-white px-4 text-[13px] font-semibold text-[#153D2B] hover:bg-[#F6F9F7]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={createMut.isPending}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0B5C3B] px-4 text-[13px] font-bold text-white hover:bg-[#094C31] disabled:opacity-60"
              >
                <Plus className="h-4 w-4" />
                {createMut.isPending ? "Adding…" : "Add FAQ"}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editing)} onOpenChange={(open) => (!open ? setEditing(null) : undefined)}>
        <DialogContent className="ace-scroll max-h-[88vh] w-[min(96vw,34rem)] overflow-y-auto rounded-2xl border-[#E3EDE7] bg-white">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-2 text-[#153D2B]">
              <Pencil className="h-4 w-4 text-[#07864B]" />
              Edit FAQ
            </DialogTitle>
            <DialogDescription className="text-[#64706A]">
              Changes are visible in the Patient Portal as soon as you save.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onEditSubmit} className="space-y-4">
            <FaqDraftFields draft={editDraft} onChange={setEditDraft} idPrefix="faq-edit" />
            <button
              type="submit"
              disabled={updateMut.isPending}
              className="w-full rounded-lg bg-[#0B5C3B] py-2.5 text-sm font-semibold text-white hover:bg-[#094C31] disabled:opacity-60"
            >
              {updateMut.isPending ? "Saving…" : "Save changes"}
            </button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(viewing)} onOpenChange={(open) => (!open ? setViewing(null) : undefined)}>
        <DialogContent className="ace-scroll max-h-[88vh] w-[min(96vw,34rem)] overflow-y-auto rounded-2xl border-[#E3EDE7] bg-white">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-2 text-[#0B5C3B]">
              <HelpCircle className="h-5 w-5 flex-shrink-0" />
              {viewing?.question}
            </DialogTitle>
            <DialogDescription className="text-[#64706A]">
              This is what patients read in the answer dialog.
            </DialogDescription>
          </DialogHeader>

          {viewing ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill active={viewing.isActive} />
                <OrderChip sortOrder={viewing.sortOrder} />
              </div>

              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#8A9A92]">
                  Answer
                </p>
                <p className="mt-1.5 whitespace-pre-line text-[13.5px] leading-relaxed text-[#2A3B52]">
                  {viewing.answer}
                </p>
              </div>

              <dl className="grid grid-cols-2 gap-3 rounded-xl border border-[#E8EEEA] bg-[#F8FBF9] px-4 py-3 text-[12.5px]">
                <div>
                  <dt className="text-[#8A9A92]">Added</dt>
                  <dd className="mt-0.5 font-semibold text-[#17221D]">
                    {formatFaqDate(viewing.createdAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#8A9A92]">Last updated</dt>
                  <dd className="mt-0.5 font-semibold text-[#17221D]">
                    {formatFaqDate(viewing.updatedAt)}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() =>
                    updateMut.mutate({ id: viewing.id, patch: { isActive: !viewing.isActive } })
                  }
                  disabled={updateMut.isPending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDE5E0] bg-white px-3 py-2 text-[12px] font-semibold text-[#153D2B] hover:bg-[#F6F9F7] disabled:opacity-60"
                >
                  {viewing.isActive ? (
                    <ShieldOff className="h-3.5 w-3.5 text-[#8E3344]" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5 text-[#2F7D4A]" />
                  )}
                  {viewing.isActive ? "Hide from portal" : "Show in portal"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setViewing(null);
                    openEdit(viewing);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B5C3B] px-3 py-2 text-[12px] font-bold text-white hover:bg-[#094C31]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit details
                </button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => (!open ? setDeleting(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove FAQ?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes <strong>{deleting?.question}</strong> and its answer from the Patient
              Portal FAQs card.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => (deleting ? deleteMut.mutate(deleting.id) : undefined)}
              className="bg-[#8E3344] text-white hover:bg-[#762837]"
            >
              {deleteMut.isPending ? "Removing…" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminLayout>
  );
}
