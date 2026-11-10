import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/admin-layout";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { OptionSelect } from "@/components/ui/option-select";
import {
  createAnnouncement,
  deleteAnnouncement,
  fetchAnnouncements,
  publishAnnouncement,
  reviseAnnouncement,
  type Announcement,
} from "@/lib/comms-api";
import { formatRelativeTime } from "@/lib/notification-utils";

const TARGET_OPTIONS = [
  { key: "all_staff", label: "All Staff", targetType: "all_staff" as const, targetValue: null },
  { key: "all_physicians", label: "All Physicians", targetType: "all_physicians" as const, targetValue: null },
  { key: "all_patients", label: "All Patients", targetType: "all_patients" as const, targetValue: null },
  { key: "laboratory", label: "Laboratory", targetType: "department" as const, targetValue: "laboratory" },
  { key: "radiology", label: "Radiology", targetType: "department" as const, targetValue: "radiology" },
  { key: "medical_records", label: "Medical Records", targetType: "department" as const, targetValue: "medical_records" },
];

type Draft = {
  title: string;
  body: string;
  priority: string;
  targets: Array<{ targetType: string; targetValue: string | null }>;
};

function apiError(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "data" in err) {
    const data = (err as { data?: { error?: string } }).data;
    if (data?.error) return data.error;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/** Stored audience -> the checkbox keys, so Reuse can re-tick them. */
function targetKeysOf(targets: Announcement["targets"]): string[] {
  return targets
    .map(
      (t) =>
        TARGET_OPTIONS.find(
          (o) =>
            o.targetType === t.targetType &&
            (t.targetType !== "department" || o.targetValue === t.targetValue),
        )?.key,
    )
    .filter((key): key is string => Boolean(key));
}

export default function AdminAnnouncementsPage() {
  const queryClient = useQueryClient();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState("normal");
  const [selectedTargets, setSelectedTargets] = useState<string[]>(["all_staff"]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Announcement | null>(null);

  const listQuery = useQuery({
    queryKey: ["announcements-admin"],
    queryFn: () => fetchAnnouncements({ includeDrafts: true, page: 1, limit: 50 }),
  });

  const resetForm = () => {
    setTitle("");
    setBody("");
    setPriority("normal");
    setSelectedTargets(["all_staff"]);
    setEditingId(null);
  };

  const invalidateLists = () => {
    void queryClient.invalidateQueries({ queryKey: ["announcements-admin"] });
    void queryClient.invalidateQueries({ queryKey: ["announcement-prompt"] });
    void queryClient.invalidateQueries({ queryKey: ["notifications-unread"] });
  };

  const createMut = useMutation({
    mutationFn: createAnnouncement,
    onSuccess: () => {
      resetForm();
      void queryClient.invalidateQueries({ queryKey: ["announcements-admin"] });
    },
  });

  const reviseMut = useMutation({
    mutationFn: (draft: Draft) => reviseAnnouncement(editingId as number, draft),
    onSuccess: () => {
      resetForm();
      invalidateLists();
    },
  });

  const publishMut = useMutation({
    mutationFn: publishAnnouncement,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["announcements-admin"] });
      void queryClient.invalidateQueries({ queryKey: ["notifications-unread"] });
    },
  });

  const removeMut = useMutation({
    mutationFn: deleteAnnouncement,
    onSuccess: () => {
      setRemoveTarget(null);
      invalidateLists();
    },
  });

  const toggleTarget = (key: string) => {
    setSelectedTargets((current) =>
      current.includes(key) ? current.filter((k) => k !== key) : [...current, key],
    );
  };

  const reuse = (item: Announcement) => {
    setTitle(item.title);
    setBody(item.body);
    setPriority(item.priority);
    setSelectedTargets(targetKeysOf(item.targets));
    setEditingId(item.id);
    titleRef.current?.focus();
  };

  const submit = () => {
    const targets = TARGET_OPTIONS.filter((o) => selectedTargets.includes(o.key)).map((o) => ({
      targetType: o.targetType,
      targetValue: o.targetValue,
    }));
    if (!title.trim() || !body.trim() || targets.length === 0) return;
    const draft: Draft = { title: title.trim(), body: body.trim(), priority, targets };
    if (editingId === null) createMut.mutate(draft);
    else reviseMut.mutate(draft);
  };

  const items: Announcement[] = listQuery.data?.data ?? [];
  const formError = createMut.error ?? reviseMut.error;
  const isBusy = createMut.isPending || reviseMut.isPending;

  return (
    <AdminLayout title="Announcements" subtitle="Publish operational notices to staff, physicians, and patients.">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_1fr]">
        <section className="ad-card rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-bold text-[#0F3D2E]">
            {editingId === null ? "Create announcement" : `Edit announcement #${editingId}`}
          </h2>
          {editingId !== null ? (
            <p className="rounded-md bg-[#F1F6F2] px-2 py-1 text-[11px] text-[#1F6B45]">
              Saving updates this announcement in place and re-sends it to its audience. No second copy is
              created.
            </p>
          ) : null}
          <Input
            ref={titleRef}
            placeholder="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={255}
          />
          <Textarea placeholder="Body" value={body} onChange={(e) => setBody(e.target.value)} rows={6} />
          <label className="block text-xs font-semibold text-[#66756C]">
            Priority
            <OptionSelect
              value={priority}
              onChange={(value) => setPriority(value)}
              className="mt-1 w-full min-w-0"
              ariaLabel="Priority"
              options={[
                { value: "normal", label: "Normal" },
                { value: "important", label: "Important" },
                { value: "urgent", label: "Urgent" },
              ]}
            />
          </label>
          <div>
            <p className="text-xs font-semibold text-[#66756C] mb-2">Audience</p>
            <div className="space-y-1">
              {TARGET_OPTIONS.map((opt) => (
                <label key={opt.key} className="flex items-center gap-2 text-sm text-[#17251E]">
                  <input
                    type="checkbox"
                    checked={selectedTargets.includes(opt.key)}
                    onChange={() => toggleTarget(opt.key)}
                  />
                  {opt.label}
                </label>
              ))}
            </div>
          </div>
          {formError ? (
            <p className="text-xs text-[#8B3A46]">{apiError(formError, "Could not save announcement.")}</p>
          ) : null}
          <Button
            type="button"
            className="w-full bg-[#1F6B45] text-white hover:bg-[#185536]"
            disabled={isBusy || !title.trim() || !body.trim() || selectedTargets.length === 0}
            onClick={submit}
          >
            {editingId === null ? "Save draft" : "Update announcement"}
          </Button>
          {editingId !== null ? (
            <Button type="button" variant="ghost" className="w-full" onClick={resetForm}>
              Discard and start a new one
            </Button>
          ) : null}
        </section>

        <section className="ad-card rounded-xl overflow-hidden">
          <div className="border-b border-[#E3E8E4] px-4 py-3">
            <h2 className="text-sm font-bold text-[#0F3D2E]">History</h2>
            <p className="text-[11px] text-[#66756C]">
              Newest first — {items.length} of {listQuery.data?.total ?? items.length} shown. Reuse edits that
              announcement instead of adding a duplicate; Remove withdraws it for everyone.
            </p>
          </div>
          {listQuery.isLoading ? <p className="px-4 py-6 text-sm text-[#66756C]">Loading…</p> : null}
          {listQuery.isError ? (
            <p className="px-4 py-6 text-sm text-[#66756C]">Unable to load announcements.</p>
          ) : null}
          {removeMut.isError ? (
            <p className="px-4 py-2 text-sm text-[#8B3A46]">
              {apiError(removeMut.error, "Could not remove the announcement.")}
            </p>
          ) : null}
          {!listQuery.isLoading && !listQuery.isError && items.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-[#66756C]">No announcements.</p>
          ) : null}
          <ul>
            {items.map((item) => (
              <li key={item.id} className="border-b border-[#E3E8E4] px-4 py-4 last:border-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-[#17251E]">{item.title}</p>
                    <p className="mt-1 text-sm text-[#66756C] line-clamp-3">{item.body}</p>
                    <p className="mt-2 text-[11px] text-[#66756C]">
                      {item.isPublished ? "Published" : "Draft"} · {item.priority} ·{" "}
                      {formatRelativeTime(item.createdAt)}
                      {" · "}
                      {item.targets
                        .map((t) => (t.targetType === "department" ? t.targetValue : t.targetType))
                        .join(", ")}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="border-[#1F6B45] text-[#1F6B45]"
                        onClick={() => reuse(item)}
                      >
                        Reuse
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="border-[#8B3A46] text-[#8B3A46]"
                        disabled={removeMut.isPending}
                        onClick={() => setRemoveTarget(item)}
                      >
                        Remove
                      </Button>
                    </div>
                    {!item.isPublished ? (
                      <Button
                        type="button"
                        size="sm"
                        className="bg-[#1F6B45] text-white"
                        disabled={publishMut.isPending}
                        onClick={() => publishMut.mutate(item.id)}
                      >
                        Publish
                      </Button>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <AlertDialog open={removeTarget !== null} onOpenChange={(open) => !open && setRemoveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this announcement?</AlertDialogTitle>
            <AlertDialogDescription>
              "{removeTarget?.title}" and the notices already sent for it are withdrawn for every recipient.
              This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => removeTarget && removeMut.mutate(removeTarget.id)}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminLayout>
  );
}
