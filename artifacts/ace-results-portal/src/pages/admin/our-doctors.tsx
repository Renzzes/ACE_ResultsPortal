import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/admin-layout";
import { AdminCard, StatusPill } from "@/components/admin/shared";
import { DoctorProfileFrame } from "@/components/portal/doctor-profile-frame";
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
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  createAdminOurDoctor,
  deleteAdminOurDoctor,
  fetchAdminOurDoctors,
  updateAdminOurDoctor,
  type OurDoctorItem,
} from "@/lib/admin-api";
import { fileToPhotoDataUrl } from "@/lib/doctor-photo";
import {
  Baby,
  BookOpen,
  Bone,
  Brain,
  Camera,
  ChevronDown,
  Ear,
  Eye,
  Hand,
  HeartPulse,
  ImagePlus,
  Microscope,
  Pencil,
  Plus,
  ScanLine,
  Search,
  ShieldCheck,
  ShieldOff,
  Stethoscope,
  Syringe,
  Tag,
  Trash2,
  Upload,
  UserRound,
  Venus,
  Wind,
  X,
} from "lucide-react";

const SPECIALTY_SUGGESTIONS = [
  "Internal Medicine",
  "Obstetrics & Gynecology",
  "Orthopedics",
  "Pediatrics",
  "Cardiology",
  "General Surgery",
  "Pulmonology",
  "Radiology",
  "Pathology",
  "Ophthalmology",
  "ENT",
  "Dermatology",
  "Neurology",
  "Anesthesiology",
];

const MAX_DESCRIPTION_LEN = 2000;

/** The little icon beside each specialty in the list, keyed by the words an admin actually types. */
function specialtyIcon(specialty: string) {
  const s = specialty.toLowerCase();
  if (s.includes("pediatr")) return Baby;
  if (s.includes("orthop")) return Bone;
  if (s.includes("neuro")) return Brain;
  if (s.includes("ent") || s.includes("ear") || s.includes("throat")) return Ear;
  if (s.includes("radiol") || s.includes("imaging")) return ScanLine;
  if (s.includes("pathol") || s.includes("lab")) return Microscope;
  if (s.includes("cardi") || s.includes("heart")) return HeartPulse;
  if (s.includes("anesth")) return Syringe;
  if (s.includes("obstetr") || s.includes("gynec") || s.includes("gyne")) return Venus;
  if (s.includes("ophthalm") || s.includes("eye")) return Eye;
  if (s.includes("dermat") || s.includes("skin")) return Hand;
  if (s.includes("pulmon") || s.includes("respir") || s.includes("chest")) return Wind;
  if (s.includes("surger")) return Syringe;
  return Stethoscope;
}

function doctorInitials(fullName: string): string {
  const cleaned = fullName.replace(/^Dr\.?\s+/i, "").trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) ?? "DR").toUpperCase();
}

function readErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "data" in err) {
    const data = (err as { data?: { error?: string } }).data;
    if (data?.error) return data.error;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function formatDoctorDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function DoctorAvatar({
  fullName,
  photoDataUrl,
  size = "sm",
}: {
  fullName: string;
  photoDataUrl: string | null;
  size?: "sm" | "lg" | "xl";
}) {
  const dim =
    size === "xl" ? "h-20 w-20 text-xl" : size === "lg" ? "h-16 w-16 text-lg" : "h-10 w-10 text-xs";
  return (
    <span
      className={`inline-flex flex-shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#E4F5EC] font-bold text-[#075C3B] ${dim}`}
    >
      {photoDataUrl ? (
        <img src={photoDataUrl} alt={fullName} className="h-full w-full object-cover" />
      ) : (
        doctorInitials(fullName)
      )}
    </span>
  );
}

function FieldLabel({ text, required }: { text: string; required?: boolean }) {
  return (
    <span className="mb-1.5 block text-[13px] font-bold text-[#17221D]">
      {text}
      {required ? <span className="ml-0.5 text-[#C8102E]">*</span> : null}
    </span>
  );
}

/**
 * The mint banner's artwork: a tilted clipboard with a patient glyph and a plus badge, sitting on two
 * soft waves. Decorative, so it is hidden from the accessibility tree and never takes pointer events.
 */
function AddDoctorBannerArt() {
  return (
    <svg
      viewBox="0 0 260 130"
      aria-hidden
      className="pointer-events-none absolute right-0 top-0 h-full w-auto"
    >
      <path d="M20 130C60 104 96 66 150 48s78-12 90-6v88Z" fill="#CFF0DD" opacity="0.75" />
      <path d="M70 130c34-28 66-46 106-48s70 8 84 18v30Z" fill="#B4E7CB" opacity="0.6" />
      <g transform="rotate(-8 168 62)">
        <rect
          x="130"
          y="24"
          width="76"
          height="90"
          rx="13"
          fill="#FFFFFF"
          stroke="#0B5C3B"
          strokeWidth="5"
        />
        <rect x="152" y="14" width="32" height="18" rx="8" fill="#0B5C3B" />
        <circle cx="168" cy="60" r="11" fill="none" stroke="#0B5C3B" strokeWidth="5" />
        <path
          d="M148 96v-8c0-11 9-17 20-17s20 6 20 17v8"
          fill="none"
          stroke="#0B5C3B"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <circle cx="198" cy="100" r="16" fill="#0FBE2C" stroke="#FFFFFF" strokeWidth="4" />
        <path
          d="M198 93v14M191 100h14"
          stroke="#FFFFFF"
          strokeWidth="4"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

export default function AdminOurDoctorsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const addPhotoInputRef = useRef<HTMLInputElement>(null);
  const editPhotoInputRef = useRef<HTMLInputElement>(null);

  const [fullName, setFullName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [description, setDescription] = useState("");
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const [editing, setEditing] = useState<OurDoctorItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editSpecialty, setEditSpecialty] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editPhoto, setEditPhoto] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<OurDoctorItem | null>(null);
  const [viewing, setViewing] = useState<OurDoctorItem | null>(null);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["admin-our-doctors"],
    queryFn: fetchAdminOurDoctors,
  });

  const doctors = useMemo(() => data?.data ?? [], [data]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return doctors;
    return doctors.filter(
      (doc) =>
        doc.fullName.toLowerCase().includes(q) ||
        doc.specialty.toLowerCase().includes(q) ||
        (doc.description ?? "").toLowerCase().includes(q),
    );
  }, [doctors, search]);

  async function invalidateDoctors() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin-our-doctors"] }),
      queryClient.invalidateQueries({ queryKey: ["portal-doctors"] }),
    ]);
  }

  const createMut = useMutation({
    mutationFn: () =>
      createAdminOurDoctor({
        fullName: fullName.trim(),
        specialty: specialty.trim(),
        description: description.trim() || null,
        photoDataUrl,
      }),
    onSuccess: async (created) => {
      await invalidateDoctors();
      setFullName("");
      setSpecialty("");
      setDescription("");
      setPhotoDataUrl(null);
      if (addPhotoInputRef.current) addPhotoInputRef.current.value = "";
      toast({ title: "Doctor added", description: `${created.fullName} · ${created.specialty}` });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not add doctor"), variant: "destructive" });
    },
  });

  const updateMut = useMutation({
    mutationFn: (payload: {
      id: number;
      patch: Partial<
        Pick<
          OurDoctorItem,
          "fullName" | "specialty" | "description" | "photoDataUrl" | "isActive"
        >
      >;
    }) => updateAdminOurDoctor(payload.id, payload.patch),
    onSuccess: async () => {
      await invalidateDoctors();
      setEditing(null);
      setViewing(null);
      toast({ title: "Doctor updated" });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not update doctor"), variant: "destructive" });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteAdminOurDoctor(id),
    onSuccess: async () => {
      await invalidateDoctors();
      setDeleting(null);
      toast({ title: "Doctor removed" });
    },
    onError: (err) => {
      toast({ title: readErrorMessage(err, "Could not delete doctor"), variant: "destructive" });
    },
  });

  async function handlePickPhoto(
    event: ChangeEvent<HTMLInputElement>,
    onLoaded: (dataUrl: string) => void,
  ) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await fileToPhotoDataUrl(file);
      onLoaded(dataUrl);
    } catch (err) {
      toast({
        title: "Invalid photo",
        description: err instanceof Error ? err.message : "Choose a JPG or PNG image under 5 MB.",
        variant: "destructive",
      });
    }
  }

  function clearAddForm() {
    setFullName("");
    setSpecialty("");
    setDescription("");
    setPhotoDataUrl(null);
    if (addPhotoInputRef.current) addPhotoInputRef.current.value = "";
  }

  function onAddSubmit(event: FormEvent) {
    event.preventDefault();
    if (!fullName.trim()) {
      toast({ title: "Doctor name is required", variant: "destructive" });
      return;
    }
    if (!specialty.trim()) {
      toast({ title: "Specialty is required", variant: "destructive" });
      return;
    }
    createMut.mutate();
  }

  function openEdit(doctor: OurDoctorItem) {
    setEditing(doctor);
    setEditName(doctor.fullName);
    setEditSpecialty(doctor.specialty);
    setEditDescription(doctor.description ?? "");
    setEditPhoto(doctor.photoDataUrl);
  }

  function onEditSubmit(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    if (!editName.trim() || !editSpecialty.trim()) {
      toast({ title: "Profile name and specialty are required", variant: "destructive" });
      return;
    }
    updateMut.mutate({
      id: editing.id,
      patch: {
        fullName: editName.trim(),
        specialty: editSpecialty.trim(),
        description: editDescription.trim() || null,
        photoDataUrl: editPhoto,
      },
    });
  }

  return (
    <AdminLayout
      title="Our Doctors"
      subtitle="Add and manage the doctors shown in the Patient Portal (Profile and Specialty)."
    >
      <datalist id="doctor-specialty-suggestions">
        {SPECIALTY_SUGGESTIONS.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>

      <AdminCard className="mb-4 overflow-hidden border-[#D7EBDD] bg-white p-0">
        <div className="relative flex items-center gap-4 overflow-hidden bg-gradient-to-r from-[#EAF8F0] via-[#F2FBF6] to-[#D8F1E5] px-6 py-5">
          <AddDoctorBannerArt />
          <span className="relative flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-2xl bg-white/85 text-[#0B5C3B] shadow-[0_2px_8px_rgb(21_61_43_/_0.08)]">
            <Stethoscope className="h-6 w-6" />
          </span>
          <span className="relative h-11 w-px flex-shrink-0 bg-[#BFE4CF]" aria-hidden />
          <div className="relative">
            <h2 className="text-[20px] font-extrabold leading-tight text-[#12233F]">Add Doctor</h2>
            <p className="mt-0.5 text-[13px] text-[#5B6B62]">
              Enter the doctor&apos;s profile details and specialty to display in Our Doctors.
            </p>
          </div>
        </div>

        <form onSubmit={onAddSubmit} className="px-6 py-6">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,15.5rem)_minmax(0,1.3fr)_minmax(0,1fr)]">
            <div className="flex flex-col items-center rounded-2xl border border-dashed border-[#9FCDB4] bg-[#F4FBF7] px-4 py-6 text-center">
              <input
                ref={addPhotoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handlePickPhoto(e, setPhotoDataUrl)}
              />
              {photoDataUrl ? (
                <DoctorProfileFrame
                  photo={photoDataUrl}
                  name={fullName.trim() || "Selected photo"}
                  className="w-36"
                />
              ) : (
                <ImagePlus className="h-16 w-16 text-[#0B5C3B]" strokeWidth={1.5} />
              )}
              <p className="mt-3 text-[14px] font-extrabold text-[#12233F]">Profile Photo</p>
              <p className="mt-1 text-[12.5px] leading-snug text-[#64706A]">
                Upload a clear photo of the doctor.
              </p>
              <button
                type="button"
                onClick={() => addPhotoInputRef.current?.click()}
                className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl border border-[#BFE4CF] bg-white px-4 text-[13px] font-bold text-[#0B5C3B] hover:bg-[#EFF9F3]"
              >
                <Upload className="h-4 w-4" />
                Choose Photo
              </button>
              {photoDataUrl ? (
                <button
                  type="button"
                  onClick={() => {
                    setPhotoDataUrl(null);
                    if (addPhotoInputRef.current) addPhotoInputRef.current.value = "";
                  }}
                  className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[#8E3344] hover:underline"
                >
                  <X className="h-3 w-3" />
                  Remove
                </button>
              ) : null}
              <p className="mt-3 text-[12px] text-[#8A9A92]">JPG, PNG (Max 5 MB)</p>
            </div>

            <div className="lg:border-l lg:border-[#E3EDE7] lg:pl-6">
              <label className="block">
                <FieldLabel text="Doctor Name" required />
                <span className="relative block">
                  <UserRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A9A92]" />
                  <Input
                    value={fullName}
                    onChange={(event) => setFullName(event.target.value)}
                    placeholder="e.g. Dr. Adrian S. Reyes"
                    maxLength={150}
                    className="h-11 border-[#DDE5E0] bg-white pl-9 text-[14px]"
                    required
                  />
                </span>
              </label>

              {/* Description sits under the name box, inside the same column, so the row stays level. */}
              <label className="mt-4 block">
                <FieldLabel text="Description" />
                <Textarea
                  value={description}
                  onChange={(event) => setDescription(event.target.value.slice(0, MAX_DESCRIPTION_LEN))}
                  placeholder="Short profile shown to patients in the Read Description dialog."
                  rows={6}
                  maxLength={MAX_DESCRIPTION_LEN}
                  className="max-h-48 resize-y border-[#DDE5E0] bg-white text-[13px] leading-relaxed"
                />
                <span className="mt-1 block text-right text-[11px] tabular-nums text-[#8A9A92]">
                  {description.length} / {MAX_DESCRIPTION_LEN}
                </span>
              </label>
            </div>

            <label className="block self-start">
              <FieldLabel text="Specialty" required />
              <span className="relative block">
                <Tag className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A9A92]" />
                <Input
                  value={specialty}
                  onChange={(event) => setSpecialty(event.target.value)}
                  placeholder="e.g. Internal Medicine"
                  list="doctor-specialty-suggestions"
                  maxLength={120}
                  className="h-11 border-[#DDE5E0] bg-white pl-9 pr-9 text-[14px]"
                  required
                />
                <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A9A92]" />
              </span>
            </label>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              onClick={clearAddForm}
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-[#DDE5E0] bg-white px-5 text-[13px] font-bold text-[#153D2B] hover:bg-[#F6F9F7]"
            >
              <X className="h-4 w-4" />
              Clear
            </button>
            <button
              type="submit"
              disabled={createMut.isPending}
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0B5C3B] px-5 text-[13px] font-bold text-white hover:bg-[#094C31] disabled:opacity-60"
            >
              <Plus className="h-4 w-4" />
              {createMut.isPending ? "Adding…" : "Add Doctor"}
            </button>
          </div>
        </form>
      </AdminCard>

      <AdminCard className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#E8EEEA] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[15px] font-extrabold text-[#0B5C3B]">
              Doctors List ({doctors.length})
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[#64706A]">
              Active doctors appear in the Patient Portal &ldquo;Our Doctors&rdquo; container.
            </p>
          </div>
          <span className="relative block w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A9A92]" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search name or specialty…"
              className="h-10 border-[#DDE5E0] bg-white pl-9"
            />
          </span>
        </div>

        {isError ? (
          <p className="px-5 py-8 text-center text-sm text-[#8E3344]">
            {readErrorMessage(error, "Could not load doctors. Please try refreshing the page.")}
          </p>
        ) : isLoading ? (
          <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-44 animate-pulse rounded-xl border border-[#E8EEEA] bg-[#F6F9F7]" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-[#64706A]">
            {search ? "No doctors match your search." : "No doctors added yet. Add one above."}
          </p>
        ) : (
          <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((doctor) => {
              const Icon = specialtyIcon(doctor.specialty);
              return (
                <article
                  key={doctor.id}
                  className="relative flex flex-col overflow-hidden rounded-xl border border-[#E3EDE7] bg-white p-4 shadow-[0_4px_14px_rgb(21_61_43_/_0.05)]"
                >
                  <span
                    className="pointer-events-none absolute -bottom-10 -right-8 h-24 w-24 rounded-full bg-[#EAF7EF]"
                    aria-hidden
                  />
                  <div className="relative flex items-start gap-3">
                    <DoctorAvatar
                      fullName={doctor.fullName}
                      photoDataUrl={doctor.photoDataUrl}
                      size="lg"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <StatusPill active={doctor.isActive} />
                        <div className="flex flex-shrink-0 gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(doctor)}
                            aria-label={`Edit ${doctor.fullName}`}
                            title="Edit"
                            className="rounded-lg bg-[#F1F5F2] p-1.5 text-[#3F4E47] hover:bg-[#E4F5EC]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleting(doctor)}
                            aria-label={`Delete ${doctor.fullName}`}
                            title="Delete"
                            className="rounded-lg bg-[#FBECEF] p-1.5 text-[#C8102E] hover:bg-[#F7D9DF]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <h3 className="mt-1.5 text-[15px] font-bold leading-snug text-[#17221D]">
                        {doctor.fullName}
                      </h3>
                      <p className="mt-1 flex items-center gap-1.5 text-[12.5px] text-[#64706A]">
                        <Icon className="h-3.5 w-3.5 flex-shrink-0 text-[#0B5C3B]" />
                        <span className="truncate">{doctor.specialty}</span>
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setViewing(doctor)}
                    className="relative mt-4 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#CBE0D4] bg-white px-3 py-2 text-[12px] font-semibold text-[#075C3B] transition hover:border-[#07864B] hover:bg-[#F3FAF6]"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    Read Description
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </AdminCard>

      <Dialog open={Boolean(viewing)} onOpenChange={(open) => (!open ? setViewing(null) : undefined)}>
        <DialogContent className="ace-scroll max-h-[88vh] w-[min(96vw,34rem)] overflow-y-auto rounded-2xl border-[#E3EDE7] bg-white">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-3 text-[#0B5C3B]">
              {viewing ? (
                <DoctorAvatar fullName={viewing.fullName} photoDataUrl={viewing.photoDataUrl} />
              ) : null}
              {viewing?.fullName}
            </DialogTitle>
            <DialogDescription className="text-[#64706A]">
              Everything stored for this doctor in the Our Doctors directory.
            </DialogDescription>
          </DialogHeader>

          {viewing ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill active={viewing.isActive} />
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F5ED] px-3 py-1 text-[11px] font-semibold text-[#075C3B]">
                  <Tag className="h-3 w-3" />
                  {viewing.specialty}
                </span>
              </div>

              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#8A9A92]">
                  Description
                </p>
                {viewing.description ? (
                  <p className="mt-1.5 whitespace-pre-line text-[13.5px] leading-relaxed text-[#2A3B52]">
                    {viewing.description}
                  </p>
                ) : (
                  <p className="mt-1.5 rounded-lg bg-[#F6F9F7] px-3 py-2.5 text-[13px] text-[#64706A]">
                    No description has been added for this doctor yet.
                  </p>
                )}
              </div>

              <dl className="grid grid-cols-2 gap-3 rounded-xl border border-[#E8EEEA] bg-[#F8FBF9] px-4 py-3 text-[12.5px]">
                <div>
                  <dt className="text-[#8A9A92]">Added</dt>
                  <dd className="mt-0.5 font-semibold text-[#17221D]">
                    {formatDoctorDate(viewing.createdAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#8A9A92]">Last updated</dt>
                  <dd className="mt-0.5 font-semibold text-[#17221D]">
                    {formatDoctorDate(viewing.updatedAt)}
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

      <Dialog open={Boolean(editing)} onOpenChange={(open) => (!open ? setEditing(null) : undefined)}>
        <DialogContent className="w-[min(96vw,28rem)] sm:rounded-2xl">
          <DialogHeader className="text-left">
            <DialogTitle className="text-[#153D2B]">Edit doctor</DialogTitle>
            <DialogDescription className="text-[#64706A]">
              Update the doctor&apos;s profile, specialty and description.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onEditSubmit} className="space-y-4">
            <div className="flex items-center gap-4">
              <DoctorAvatar fullName={editName || "DR"} photoDataUrl={editPhoto} size="lg" />
              <div className="flex flex-col gap-1.5">
                <input
                  ref={editPhotoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handlePickPhoto(e, setEditPhoto)}
                />
                <button
                  type="button"
                  onClick={() => editPhotoInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDE5E0] bg-white px-3 py-1.5 text-xs font-semibold text-[#153D2B] hover:bg-[#F6F9F7]"
                >
                  <Camera className="h-3.5 w-3.5 text-[#2F7D4A]" />
                  {editPhoto ? "Change photo" : "Upload photo"}
                </button>
                {editPhoto ? (
                  <button
                    type="button"
                    onClick={() => {
                      setEditPhoto(null);
                      if (editPhotoInputRef.current) editPhotoInputRef.current.value = "";
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8E3344] hover:underline"
                  >
                    <X className="h-3 w-3" />
                    Remove photo
                  </button>
                ) : null}
              </div>
            </div>

            <label className="block">
              <FieldLabel text="Doctor Name" required />
              <Input
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
                maxLength={150}
                className="border-[#DDE5E0]"
                required
              />
            </label>

            <label className="block">
              <FieldLabel text="Specialty" required />
              <Input
                value={editSpecialty}
                onChange={(event) => setEditSpecialty(event.target.value)}
                list="doctor-specialty-suggestions"
                maxLength={120}
                className="border-[#DDE5E0]"
                required
              />
            </label>

            <label className="block">
              <FieldLabel text="Description" />
              <Textarea
                value={editDescription}
                onChange={(event) => setEditDescription(event.target.value.slice(0, MAX_DESCRIPTION_LEN))}
                rows={5}
                maxLength={MAX_DESCRIPTION_LEN}
                className="max-h-48 resize-y text-[13px] leading-relaxed"
              />
            </label>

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

      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => (!open ? setDeleting(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove doctor?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes <strong>{deleting?.fullName}</strong> from the Our Doctors directory in the
              Patient Portal.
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
