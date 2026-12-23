import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/admin-layout";
import { AdminCard, AdminTable, StatusPill } from "@/components/admin/shared";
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
import { useToast } from "@/hooks/use-toast";
import {
  createAdminOurDoctor,
  deleteAdminOurDoctor,
  fetchAdminOurDoctors,
  updateAdminOurDoctor,
  type OurDoctorItem,
} from "@/lib/admin-api";
import { fileToPhotoDataUrl } from "@/lib/doctor-photo";
import { Camera, Pencil, Plus, ShieldCheck, ShieldOff, Stethoscope, Trash2, X } from "lucide-react";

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
];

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

function DoctorAvatar({
  fullName,
  photoDataUrl,
  size = "sm",
}: {
  fullName: string;
  photoDataUrl: string | null;
  size?: "sm" | "lg";
}) {
  const dim = size === "lg" ? "h-16 w-16 text-lg" : "h-10 w-10 text-xs";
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

export default function AdminOurDoctorsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const addPhotoInputRef = useRef<HTMLInputElement>(null);
  const editPhotoInputRef = useRef<HTMLInputElement>(null);

  const [fullName, setFullName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const [editing, setEditing] = useState<OurDoctorItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editSpecialty, setEditSpecialty] = useState("");
  const [editPhoto, setEditPhoto] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<OurDoctorItem | null>(null);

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
        doc.specialty.toLowerCase().includes(q),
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
        photoDataUrl,
      }),
    onSuccess: async (created) => {
      await invalidateDoctors();
      setFullName("");
      setSpecialty("");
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
      patch: Partial<Pick<OurDoctorItem, "fullName" | "specialty" | "photoDataUrl" | "isActive">>;
    }) => updateAdminOurDoctor(payload.id, payload.patch),
    onSuccess: async () => {
      await invalidateDoctors();
      setEditing(null);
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

      <AdminCard className="mb-4 p-5">
        <div className="mb-3 flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#E4F5EC] text-[#2F7D4A]">
            <Stethoscope className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-[#153D2B]">Add doctor</h2>
            <p className="text-[12px] text-[#64706A]">
              Enter the doctor&apos;s profile details and specialty to display in Our Doctors.
            </p>
          </div>
        </div>

        <form onSubmit={onAddSubmit} className="grid gap-4 md:grid-cols-[auto_1.3fr_1.1fr_auto] md:items-end">
          <div>
            <span className="mb-1 block text-[12px] font-medium text-[#17221D]">Profile photo</span>
            <div className="flex items-center gap-3">
              <DoctorAvatar fullName={fullName || "DR"} photoDataUrl={photoDataUrl} size="lg" />
              <div className="flex flex-col gap-1.5">
                <input
                  ref={addPhotoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handlePickPhoto(e, setPhotoDataUrl)}
                />
                <button
                  type="button"
                  onClick={() => addPhotoInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDE5E0] bg-white px-3 py-1.5 text-xs font-semibold text-[#153D2B] hover:bg-[#F6F9F7]"
                >
                  <Camera className="h-3.5 w-3.5 text-[#2F7D4A]" />
                  {photoDataUrl ? "Change" : "Upload"}
                </button>
                {photoDataUrl ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPhotoDataUrl(null);
                      if (addPhotoInputRef.current) addPhotoInputRef.current.value = "";
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8E3344] hover:underline"
                  >
                    <X className="h-3 w-3" />
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[#17221D]">Doctor name</span>
            <Input
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              placeholder="e.g. Dr. Adrian S. Reyes"
              maxLength={150}
              className="border-[#DDE5E0] bg-white"
              required
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[#17221D]">Specialty</span>
            <Input
              value={specialty}
              onChange={(event) => setSpecialty(event.target.value)}
              placeholder="e.g. Internal Medicine"
              list="doctor-specialty-suggestions"
              maxLength={120}
              className="border-[#DDE5E0] bg-white"
              required
            />
          </label>

          <div>
            <button
              type="submit"
              disabled={createMut.isPending}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#2F7D4A] px-4 text-sm font-semibold text-white hover:bg-[#25653C] disabled:opacity-60 md:w-auto"
            >
              <Plus className="h-4 w-4" />
              {createMut.isPending ? "Adding…" : "Add doctor"}
            </button>
          </div>
        </form>
      </AdminCard>

      <AdminCard className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#E8EEEA] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#153D2B]">
              Doctors list ({doctors.length})
            </h2>
            <p className="text-[12px] text-[#64706A]">
              Active doctors appear in the Patient Portal &ldquo;Our Doctors&rdquo; container.
            </p>
          </div>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name or specialty…"
            className="w-full border-[#DDE5E0] bg-white sm:w-64"
          />
        </div>

        {isError ? (
          <p className="px-5 py-8 text-center text-sm text-[#8E3344]">
            {readErrorMessage(error, "Could not load doctors. Please try refreshing the page.")}
          </p>
        ) : (
          <AdminTable
            headers={["Profile", "Specialty", "Status", ""]}
            loading={isLoading}
            empty={
              !isLoading && filtered.length === 0
                ? search
                  ? "No doctors match your search."
                  : "No doctors added yet. Add one above."
                : undefined
            }
          >
            {filtered.map((doctor) => (
              <tr key={doctor.id} className="hover:bg-[#F6F4EF]/80">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <DoctorAvatar fullName={doctor.fullName} photoDataUrl={doctor.photoDataUrl} />
                    <span className="font-semibold text-[#17221D]">{doctor.fullName}</span>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F5ED] px-3 py-1 text-xs font-semibold text-[#075C3B]">
                    <Stethoscope className="h-3.5 w-3.5" />
                    {doctor.specialty}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <StatusPill active={doctor.isActive} />
                </td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => openEdit(doctor)}
                      aria-label="Edit doctor"
                      title="Edit"
                      className="rounded-lg p-1.5 text-[#64706A] hover:bg-[#F6F4EF]"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateMut.mutate({ id: doctor.id, patch: { isActive: !doctor.isActive } })
                      }
                      aria-label={doctor.isActive ? "Deactivate doctor" : "Activate doctor"}
                      title={doctor.isActive ? "Deactivate" : "Activate"}
                      className="rounded-lg p-1.5 text-[#64706A] hover:bg-[#F6F4EF]"
                    >
                      {doctor.isActive ? <ShieldOff className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleting(doctor)}
                      aria-label="Delete doctor"
                      title="Delete"
                      className="rounded-lg p-1.5 text-[#8E3344] hover:bg-[#FBECEF]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </AdminTable>
        )}
      </AdminCard>

      <Dialog open={Boolean(editing)} onOpenChange={(open) => (!open ? setEditing(null) : undefined)}>
        <DialogContent className="w-[min(96vw,28rem)] sm:rounded-2xl">
          <DialogHeader className="text-left">
            <DialogTitle className="text-[#153D2B]">Edit doctor</DialogTitle>
            <DialogDescription className="text-[#64706A]">
              Update the doctor&apos;s profile and specialty.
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
              <span className="mb-1 block text-[12px] font-medium text-[#17221D]">Doctor name</span>
              <Input
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
                maxLength={150}
                className="border-[#DDE5E0]"
                required
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-[#17221D]">Specialty</span>
              <Input
                value={editSpecialty}
                onChange={(event) => setEditSpecialty(event.target.value)}
                list="doctor-specialty-suggestions"
                maxLength={120}
                className="border-[#DDE5E0]"
                required
              />
            </label>

            <button
              type="submit"
              disabled={updateMut.isPending}
              className="w-full rounded-lg bg-[#2F7D4A] py-2.5 text-sm font-semibold text-white hover:bg-[#25653C] disabled:opacity-60"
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
              This removes <strong>{deleting?.fullName}</strong> from the Our Doctors directory in the Patient Portal.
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
