import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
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
import { useToast } from "@/hooks/use-toast";
import {
  createAdminPromotion,
  deleteAdminPromotion,
  fetchAdminPromotions,
  updateAdminPromotion,
  type PromotionItem,
} from "@/lib/admin-api";
import { BANNER_SPEC, fileToBannerDataUrl } from "@/lib/doctor-photo";
import { Camera, DatabaseBackup, ImagePlus, Megaphone, Pencil, Plus, Trash2, X } from "lucide-react";

const MAX_TITLE_LEN = 150;
/** The server rejects stored data URLs above 1.5M characters; check locally to fail fast. */
const MAX_IMAGE_DATA_URL_CHARS = 1_500_000;

function readErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "data" in err) {
    const data = (err as { data?: { error?: string } }).data;
    if (data?.error) return data.error;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function FieldLabel({ text, required }: { text: string; required?: boolean }) {
  return (
    <span className="mb-1.5 block text-[13px] font-bold text-[#101D3A]">
      {text}
      {required ? <span className="ml-0.5 text-[#C8102E]">*</span> : null}
    </span>
  );
}

function BannerPreview({
  imageDataUrl,
  alt,
  hint,
}: {
  imageDataUrl: string | null;
  alt: string;
  hint: string;
}) {
  return (
    <div className="relative aspect-[16/9] w-full overflow-hidden rounded-xl border border-dashed border-[#9FCDB4] bg-[#F2FAF5]">
      {imageDataUrl ? (
        <img src={imageDataUrl} alt={alt} className="h-full w-full object-cover" />
      ) : (
        <span className="flex h-full w-full flex-col items-center justify-center gap-2 text-[#2F7D4A]">
          <ImagePlus className="h-8 w-8" strokeWidth={1.5} />
          <span className="px-4 text-center text-[12px] leading-snug text-[#687A93]">{hint}</span>
        </span>
      )}
    </div>
  );
}

export default function AdminPromotionsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const addImageInputRef = useRef<HTMLInputElement>(null);
  const editImageInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState("");
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [isActive, setIsActive] = useState(true);
  const [sortOrder, setSortOrder] = useState("0");

  const [editing, setEditing] = useState<PromotionItem | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editImage, setEditImage] = useState<string | null>(null);
  const [editActive, setEditActive] = useState(true);
  const [editSortOrder, setEditSortOrder] = useState("0");
  const [deleting, setDeleting] = useState<PromotionItem | null>(null);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["admin-promotions"],
    queryFn: fetchAdminPromotions,
  });

  const promotions = useMemo(
    () =>
      [...(data?.data ?? [])].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.id - b.id,
      ),
    [data],
  );

  async function invalidatePromotions() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin-promotions"] }),
      queryClient.invalidateQueries({ queryKey: ["portal-promotions"] }),
    ]);
  }

  const createMut = useMutation({
    mutationFn: () =>
      createAdminPromotion({
        title: title.trim(),
        imageDataUrl: imageDataUrl ?? "",
        isActive,
        sortOrder: parseSortOrder(sortOrder),
      }),
    onSuccess: async (created) => {
      await invalidatePromotions();
      clearAddForm();
      toast({
        title: "Promotion added",
        description: `${created.title} is now in the patient carousel.`,
      });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not add promotion"), variant: "destructive" });
    },
  });

  const updateMut = useMutation({
    mutationFn: (payload: {
      id: number;
      patch: Partial<Pick<PromotionItem, "title" | "imageDataUrl" | "isActive" | "sortOrder">>;
    }) => updateAdminPromotion(payload.id, payload.patch),
    onSuccess: async () => {
      await invalidatePromotions();
      setEditing(null);
      toast({ title: "Promotion updated" });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not update promotion"), variant: "destructive" });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteAdminPromotion(id),
    onSuccess: async () => {
      await invalidatePromotions();
      setDeleting(null);
      toast({ title: "Promotion removed" });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not delete promotion"), variant: "destructive" });
    },
  });

  const mutating = createMut.isPending || updateMut.isPending || deleteMut.isPending;

  async function handlePickImage(
    event: ChangeEvent<HTMLInputElement>,
    onLoaded: (dataUrl: string) => void,
  ) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await fileToBannerDataUrl(file);
      if (dataUrl.length > MAX_IMAGE_DATA_URL_CHARS) {
        toast({
          title: "Image too large",
          description: "This banner is too detailed after resizing. Try a smaller or simpler image.",
          variant: "destructive",
        });
        return;
      }
      onLoaded(dataUrl);
    } catch (err) {
      toast({
        title: "Invalid image",
        description:
          err instanceof Error ? err.message : "Choose a JPG, PNG or WebP image under 5 MB.",
        variant: "destructive",
      });
    }
  }

  function clearAddForm() {
    setTitle("");
    setImageDataUrl(null);
    setIsActive(true);
    setSortOrder("0");
    if (addImageInputRef.current) addImageInputRef.current.value = "";
  }

  function onAddSubmit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) {
      toast({ title: "Title is required", variant: "destructive" });
      return;
    }
    if (!imageDataUrl) {
      toast({ title: "A banner image is required", variant: "destructive" });
      return;
    }
    createMut.mutate();
  }

  function openEdit(promotion: PromotionItem) {
    setEditing(promotion);
    setEditTitle(promotion.title);
    setEditImage(promotion.imageDataUrl);
    setEditActive(promotion.isActive);
    setEditSortOrder(String(promotion.sortOrder));
  }

  function onEditSubmit(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    if (!editTitle.trim()) {
      toast({ title: "Title is required", variant: "destructive" });
      return;
    }
    if (!editImage) {
      toast({ title: "A banner image is required", variant: "destructive" });
      return;
    }
    updateMut.mutate({
      id: editing.id,
      patch: {
        title: editTitle.trim(),
        imageDataUrl: editImage,
        isActive: editActive,
        sortOrder: parseSortOrder(editSortOrder),
      },
    });
  }

  return (
    <AdminLayout
      title="Promotions and Updates"
      subtitle="Manage the banner slides patients see in the “Promotions and Updates” carousel on their dashboard."
    >
      {isError ? (
        <AdminCard className="mx-auto max-w-2xl rounded-2xl p-8 text-center">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#075C3B]">
            <DatabaseBackup className="h-6 w-6" />
          </span>
          <h2 className="mt-4 text-[16px] font-extrabold text-[#075C3B]">
            Promotions storage is not ready
          </h2>
          <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-[#687A93]">
            {readErrorMessage(
              error,
              "Could not load promotions. Please try refreshing the page.",
            )}
          </p>
        </AdminCard>
      ) : (
        <>
          <AdminCard className="mb-4 rounded-2xl border-[#DFE9E4] bg-[#F4FBF7] p-5">
            <div className="mb-4 flex items-center gap-3">
              <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#075C3B]">
                <Megaphone className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-[17px] font-extrabold leading-tight text-[#075C3B]">
                  Add Promotion
                </h2>
                <p className="mt-0.5 text-[13px] text-[#687A93]">
                  Upload a banner image for a new carousel slide. Active slides appear on every
                  patient dashboard in order.
                </p>
              </div>
            </div>

            <form
              onSubmit={onAddSubmit}
              className="rounded-2xl border border-[#DFE9E4] bg-white p-4 sm:p-5"
            >
              <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-5">
                <div className="flex flex-col rounded-xl border border-[#DFE9E4] bg-[#F4FBF7] p-3">
                  <input
                    ref={addImageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => void handlePickImage(e, setImageDataUrl)}
                  />
                  <BannerPreview
                    imageDataUrl={imageDataUrl}
                    alt={title || "Promotion banner preview"}
                    hint={`Upload a ${BANNER_SPEC} banner.`}
                  />
                  <p className="mt-2 text-[11.5px] leading-snug text-[#687A93]">
                    Standard size: <strong className="font-semibold text-[#101D3A]">{BANNER_SPEC}</strong>. Any larger
                    landscape image is cropped to this frame; portrait or low-resolution files are rejected.
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => addImageInputRef.current?.click()}
                      disabled={mutating}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFE9E4] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#101D3A] hover:bg-[#F6F9F7] disabled:opacity-60"
                    >
                      <Camera className="h-3.5 w-3.5 text-[#07864B]" />
                      {imageDataUrl ? "Change Image" : "Upload Image"}
                    </button>
                    {imageDataUrl ? (
                      <button
                        type="button"
                        onClick={() => {
                          setImageDataUrl(null);
                          if (addImageInputRef.current) addImageInputRef.current.value = "";
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8E3344] hover:underline"
                      >
                        <X className="h-3 w-3" />
                        Remove
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-col justify-center gap-3">
                  <label className="block">
                    <FieldLabel text="Title" required />
                    <Input
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder="e.g. Free flu shots this December"
                      maxLength={MAX_TITLE_LEN}
                      className="h-11 border-[#DFE9E4] bg-white text-[14px]"
                      required
                    />
                    <span className="mt-1 block text-right text-[11px] tabular-nums text-[#687A93]">
                      {title.length}/{MAX_TITLE_LEN}
                    </span>
                  </label>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <FieldLabel text="Order" />
                      <Input
                        type="number"
                        min={0}
                        step={1}
                        value={sortOrder}
                        onChange={(event) => setSortOrder(event.target.value)}
                        className="h-11 border-[#DFE9E4] bg-white text-[14px]"
                      />
                      <span className="mt-1 block text-[11px] text-[#687A93]">
                        Lower numbers show first in the carousel.
                      </span>
                    </label>

                    <div className="flex items-center gap-3 self-end rounded-xl border border-[#DFE9E4] bg-[#F4FBF7] px-4 py-3">
                      <Switch
                        checked={isActive}
                        onCheckedChange={setIsActive}
                        disabled={mutating}
                        aria-label="Active"
                        className="data-[state=checked]:bg-[#07864B]"
                      />
                      <span>
                        <span className="block text-[13px] font-bold text-[#101D3A]">Active</span>
                        <span className="block text-[11px] text-[#687A93]">
                          Shown to patients right away.
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={clearAddForm}
                  disabled={mutating}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#DFE9E4] bg-white px-4 text-[13px] font-semibold text-[#101D3A] hover:bg-[#F6F9F7] disabled:opacity-60"
                >
                  <X className="h-4 w-4" />
                  Clear
                </button>
                <button
                  type="submit"
                  disabled={mutating}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#07864B] px-4 text-[13px] font-bold text-white hover:bg-[#075C3B] disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  {createMut.isPending ? "Adding…" : "Add Promotion"}
                </button>
              </div>
            </form>
          </AdminCard>

          <AdminCard className="overflow-hidden rounded-2xl">
            <div className="border-b border-[#DFE9E4] px-5 py-4">
              <h2 className="text-[15px] font-extrabold text-[#075C3B]">
                Carousel Slides ({promotions.length})
              </h2>
              <p className="mt-0.5 text-[12.5px] text-[#687A93]">
                Active slides appear in the Patient Portal dashboard carousel, lowest order first.
              </p>
            </div>

            {isLoading ? (
              <div className="grid gap-4 p-5 sm:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div
                    key={i}
                    className="aspect-[16/10] animate-pulse rounded-xl border border-[#DFE9E4] bg-[#F6F9F7]"
                  />
                ))}
              </div>
            ) : promotions.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#E4F5EC] text-[#07864B]">
                  <Megaphone className="h-6 w-6" />
                </span>
                <p className="mt-3 text-sm text-[#687A93]">
                  No promotions added yet. Upload your first banner above.
                </p>
              </div>
            ) : (
              <div className="grid gap-4 p-5 sm:grid-cols-2 xl:grid-cols-3">
                {promotions.map((promotion) => (
                  <article
                    key={promotion.id}
                    className="flex flex-col overflow-hidden rounded-2xl border border-[#DFE9E4] bg-white shadow-[0_4px_14px_rgb(21_61_43_/_0.05)]"
                  >
                    <div className="aspect-[16/9] w-full overflow-hidden bg-[#F4FBF7]">
                      <img
                        src={promotion.imageDataUrl}
                        alt={promotion.title}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="flex flex-1 flex-col p-4">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="min-w-0 flex-1 truncate text-[14px] font-bold text-[#101D3A]">
                          {promotion.title}
                        </h3>
                        <StatusPill active={promotion.isActive} />
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#E4F5EC] px-2.5 py-1 text-[11px] font-semibold text-[#075C3B]">
                          Order {promotion.sortOrder}
                        </span>
                        <div className="flex flex-shrink-0 gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(promotion)}
                            disabled={mutating}
                            aria-label={`Edit ${promotion.title}`}
                            title="Edit"
                            className="rounded-lg bg-[#F1F5F2] p-1.5 text-[#26364C] hover:bg-[#E4F5EC] disabled:opacity-60"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleting(promotion)}
                            disabled={mutating}
                            aria-label={`Delete ${promotion.title}`}
                            title="Delete"
                            className="rounded-lg bg-[#FBECEF] p-1.5 text-[#C8102E] hover:bg-[#F7D9DF] disabled:opacity-60"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </AdminCard>

          <Dialog
            open={Boolean(editing)}
            onOpenChange={(open) => (!open ? setEditing(null) : undefined)}
          >
            <DialogContent className="w-[min(96vw,32rem)] sm:rounded-2xl">
              <DialogHeader className="text-left">
                <DialogTitle className="text-[#101D3A]">Edit promotion</DialogTitle>
                <DialogDescription className="text-[#687A93]">
                  Replace the banner image or change how this slide is shown.
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={onEditSubmit} className="space-y-4">
                <div>
                  <input
                    ref={editImageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => void handlePickImage(e, setEditImage)}
                  />
                  <BannerPreview
                    imageDataUrl={editImage}
                    alt={editTitle || "Promotion banner preview"}
                    hint={`Choose a ${BANNER_SPEC} replacement.`}
                  />
                  <button
                    type="button"
                    onClick={() => editImageInputRef.current?.click()}
                    disabled={updateMut.isPending}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#DFE9E4] bg-white px-3 py-1.5 text-xs font-semibold text-[#101D3A] hover:bg-[#F6F9F7] disabled:opacity-60"
                  >
                    <Camera className="h-3.5 w-3.5 text-[#07864B]" />
                    {editImage ? "Change image" : "Upload image"}
                  </button>
                </div>

                <label className="block">
                  <FieldLabel text="Title" required />
                  <Input
                    value={editTitle}
                    onChange={(event) => setEditTitle(event.target.value)}
                    maxLength={MAX_TITLE_LEN}
                    className="border-[#DFE9E4]"
                    required
                  />
                </label>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <FieldLabel text="Order" />
                    <Input
                      type="number"
                      min={0}
                      step={1}
                      value={editSortOrder}
                      onChange={(event) => setEditSortOrder(event.target.value)}
                      className="border-[#DFE9E4]"
                    />
                  </label>

                  <div className="flex items-center gap-3 self-end rounded-xl border border-[#DFE9E4] bg-[#F4FBF7] px-4 py-3">
                    <Switch
                      checked={editActive}
                      onCheckedChange={setEditActive}
                      disabled={updateMut.isPending}
                      aria-label="Active"
                      className="data-[state=checked]:bg-[#07864B]"
                    />
                    <span className="text-[13px] font-bold text-[#101D3A]">Active</span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={updateMut.isPending}
                  className="w-full rounded-lg bg-[#07864B] py-2.5 text-sm font-semibold text-white hover:bg-[#075C3B] disabled:opacity-60"
                >
                  {updateMut.isPending ? "Saving…" : "Save changes"}
                </button>
              </form>
            </DialogContent>
          </Dialog>

          <AlertDialog
            open={Boolean(deleting)}
            onOpenChange={(open) => (!open ? setDeleting(null) : undefined)}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove promotion?</AlertDialogTitle>
                <AlertDialogDescription>
                  This removes <strong>{deleting?.title}</strong> from the Promotions and Updates
                  carousel in the Patient Portal.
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
        </>
      )}
    </AdminLayout>
  );
}

function parseSortOrder(value: string): number {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
