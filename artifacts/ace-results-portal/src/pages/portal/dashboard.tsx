import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  getGetPortalOverviewQueryKey,
  getGetPortalResultsQueryKey,
  useGetPortalOverview,
  useGetPortalResults,
  ApiError,
} from "@workspace/api-client-react";
import { PatientLayout } from "@/components/layout/patient-layout";
import { PatientProfileAvatar } from "@/components/portal/patient-profile-avatar";
import { ContactSupportDialog } from "@/components/portal/contact-support-dialog";
import { AssignedDoctorsSummary } from "@/components/portal/assigned-doctors-summary";
import { PortalResultsUnlockDialog } from "@/components/portal/results-unlock-dialog";
import { IdentityCaptureDialog } from "@/components/portal/identity-capture-dialog";
import {
  ResultDocumentLoadingOverlay,
  ResultFileViewer,
  useCloseViewerWhenGrantEnds,
  viewerStateFor,
  type ResultViewerState,
} from "@/components/portal/result-preview";
import { getPortalResultDownloadUrl } from "@workspace/api-client-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { publicAsset } from "@/components/layout/auth-split-layout";
import {
  beginPortalResultDownload,
  clearPortalResultGrants,
  closePortalResult,
  endPortalResultDownload,
  hasPortalResultGrant,
  portalDocumentOpenErrorMessage,
  portalResultLockNotice,
  relockIfGrantRefused,
  requestPortalAccessCode,
  takePortalResultLockReason,
  unlockPortalResult,
  usePortalResultGrants,
} from "@/lib/portal-results-access";
import {
  fetchPortalDoctors,
  fetchPortalFaqs,
  fetchPortalPromotions,
  type FaqItem,
  type OurDoctorItem,
  type PromotionItem,
} from "@/lib/admin-api";
import {
  fetchPortalMessageThreads,
  fetchPortalMessageUnreadCount,
  usePortalMessagesEnabled,
} from "@/lib/comms-api";
import { formatRelativeTime } from "@/lib/notification-utils";
import {
  ageFromDob,
  formatPortalDate,
  formatPortalLongDate,
  portalFullName,
  portalPhotoKey,
  resultCategoryLabel,
  resultReleasedAt,
  sortPortalResultsByRelease,
} from "@/lib/patient-identity";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import {
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight as ChevronRightIcon,
  ExternalLink,
  FileText,
  Headphones,
  Lock,
  LockOpen,
  Mail,
  Megaphone,
  MessageSquare,
  MessagesSquare,
  Phone,
  Search,
  Stethoscope,
  UserRound,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PortalResult } from "@workspace/api-client-react";

const DOCTORS_PER_PAGE = 4;
const FAQ_PREVIEW_COUNT = 5;

/** A slide needs long enough to be read but short enough that the carousel still moves. */
const PROMOTION_AUTO_ADVANCE_MS = 7000;

function DocumentHeroIcon() {
  return (
    <svg
      viewBox="0 0 48 48"
      className="h-10 w-10 text-[#075C3B]"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14 8h14l8 8v24a2 2 0 0 1-2 2H14a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z" />
      <path d="M28 8v8h8" />
      <path d="M18 24h12M18 30h12M18 36h8" />
    </svg>
  );
}

export default function PortalDashboardPage() {
  const { portalAuth } = useAuth();
  const { toast } = useToast();
  const [viewer, setViewer] = useState<ResultViewerState | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [accessHelpOpen, setAccessHelpOpen] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestMessage, setRequestMessage] = useState<string | null>(null);
  const [requestSucceeded, setRequestSucceeded] = useState(true);
  const [doctorPage, setDoctorPage] = useState(0);
  const [allDoctorsOpen, setAllDoctorsOpen] = useState(false);
  const [doctorBio, setDoctorBio] = useState<OurDoctorItem | null>(null);
  const [documentOpening, setDocumentOpening] = useState(false);
  const [promotionIndex, setPromotionIndex] = useState(0);
  const [allPromotionsOpen, setAllPromotionsOpen] = useState(false);
  const [allFaqsOpen, setAllFaqsOpen] = useState(false);
  const [faqAnswer, setFaqAnswer] = useState<FaqItem | null>(null);
  const [unlockResultId, setUnlockResultId] = useState<number | null>(null);
  const [unlockNotice, setUnlockNotice] = useState<string | null>(null);
  const [captureFor, setCaptureFor] = useState<PortalResult | null>(null);
  usePortalResultGrants();

  const promptForCode = useCallback((resultId: number) => {
    setUnlockNotice(portalResultLockNotice(takePortalResultLockReason(resultId)));
    setUnlockResultId(resultId);
    setUnlockError(null);
    setRequestMessage(null);
    setUnlockOpen(true);
  }, []);
  const closeViewer = useCallback(() => setViewer(null), []);
  useCloseViewerWhenGrantEnds(viewer, closeViewer, promptForCode);

  const overviewQuery = useGetPortalOverview({
    query: { queryKey: getGetPortalOverviewQueryKey() },
  });
  // Catalog is available without an access code; content download still requires unlock.
  const resultsQuery = useGetPortalResults({
    query: {
      queryKey: getGetPortalResultsQueryKey(),
      retry: false,
    },
  });
  const messages = usePortalMessagesEnabled(Boolean(portalAuth.token));
  const messageUnreadQuery = useQuery({
    queryKey: ["portal-messages-unread", "dashboard"],
    queryFn: fetchPortalMessageUnreadCount,
    enabled: messages.enabled,
    refetchInterval: 45_000,
    refetchOnWindowFocus: true,
  });
  const messageUnreadCount = messageUnreadQuery.data?.count ?? 0;
  // Newest first (the API orders by last activity); the card shows the three latest.
  const messageThreadsQuery = useQuery({
    queryKey: ["portal-messages-threads", "dashboard"],
    queryFn: () => fetchPortalMessageThreads({ page: 1, limit: 3 }),
    enabled: messages.enabled,
    refetchInterval: 45_000,
    refetchOnWindowFocus: true,
  });
  const recentThreads = messageThreadsQuery.data?.data ?? [];

  const patient = overviewQuery.data?.patient;
  const doctors = overviewQuery.data?.assignedDoctors ?? [];
  const appointments = overviewQuery.data?.appointments;
  const nextAppointment = appointments?.next ?? null;
  const appointmentsUnavailable =
    appointments?.status === "unavailable" || appointments?.status === "unconfigured";
  const fullName = portalFullName(patient);
  const age = ageFromDob(patient?.dateOfBirth);
  const photoKey = portalPhotoKey(patient?.patientHisId, patient?.id);

  const sortedResults = useMemo(
    () => sortPortalResultsByRelease(resultsQuery.data ?? []),
    [resultsQuery.data],
  );
  const displayedResults = sortedResults.slice(0, 5);

  const doctorsQuery = useQuery({
    queryKey: ["portal-doctors"],
    queryFn: fetchPortalDoctors,
    retry: false,
  });
  const portalDoctors = doctorsQuery.data?.data ?? [];
  const totalDoctorPages = Math.max(1, Math.ceil(portalDoctors.length / DOCTORS_PER_PAGE));
  const safeDoctorPage = Math.min(doctorPage, totalDoctorPages - 1);
  const visibleDoctors = portalDoctors.slice(
    safeDoctorPage * DOCTORS_PER_PAGE,
    safeDoctorPage * DOCTORS_PER_PAGE + DOCTORS_PER_PAGE,
  );

  const promotionsQuery = useQuery({
    queryKey: ["portal-promotions"],
    queryFn: fetchPortalPromotions,
    retry: false,
  });
  const promotions = promotionsQuery.data?.data ?? [];
  const safePromotionIndex = promotions.length
    ? Math.min(promotionIndex, promotions.length - 1)
    : 0;

  const faqsQuery = useQuery({
    queryKey: ["portal-faqs"],
    queryFn: fetchPortalFaqs,
    retry: false,
  });
  const portalFaqs = faqsQuery.data?.data ?? [];
  const visibleFaqs = portalFaqs.slice(0, FAQ_PREVIEW_COUNT);

  const loading = overviewQuery.isLoading;
  const errored = overviewQuery.isError;
  const resultsRejected =
    resultsQuery.isError &&
    resultsQuery.error instanceof ApiError &&
    resultsQuery.error.status === 403;

  async function openResultDocument(result: PortalResult) {
    if (!hasPortalResultGrant(result.id)) {
      promptForCode(result.id);
      return;
    }
    setDocumentOpening(true);
    beginPortalResultDownload(result.id);
    try {
      const data = await getPortalResultDownloadUrl(result.id);
      if (!data?.url) {
        toast({
          title: "Document unavailable",
          description: "The authorized file could not be opened. Try again from My Results.",
          variant: "destructive",
        });
        return;
      }
      setViewer(viewerStateFor(result, data.url, resultCategoryLabel(result.category)));
    } catch (err) {
      if (relockIfGrantRefused(err, result.id)) {
        promptForCode(result.id);
        return;
      }
      const message = portalDocumentOpenErrorMessage(err);
      toast({
        title: message.title,
        description: message.description,
        variant: "destructive",
      });
    } finally {
      endPortalResultDownload();
      setDocumentOpening(false);
    }
  }

  useEffect(() => {
    if (resultsRejected) clearPortalResultGrants();
  }, [resultsRejected]);

  useEffect(() => {
    if (promotions.length < 2) return;
    const timer = window.setInterval(
      () => setPromotionIndex((idx) => (idx + 1) % promotions.length),
      PROMOTION_AUTO_ADVANCE_MS,
    );
    return () => window.clearInterval(timer);
  }, [promotions.length]);

  async function handleUnlock(accessCode: string) {
    if (unlockResultId == null) {
      setUnlockError("Select a document to unlock.");
      return;
    }
    setUnlockBusy(true);
    setUnlockError(null);
    const outcome = await unlockPortalResult(unlockResultId, accessCode);
    setUnlockBusy(false);
    if (!outcome.ok) {
      setUnlockError(outcome.error ?? "Invalid access code.");
      return;
    }
    const target = sortedResults.find((row) => row.id === unlockResultId);
    setUnlockOpen(false);
    setUnlockResultId(null);
    setUnlockNotice(null);
    if (target) setCaptureFor(target);
  }

  function handleCaptureDone(target: PortalResult, captured: boolean) {
    setCaptureFor(null);
    if (captured) {
      void openResultDocument(target);
      return;
    }
    closePortalResult(target.id);
    toast({
      title: "Photo required",
      description: "A security photo is required to open your result. Unlock it again when you are ready.",
    });
  }

  async function handleRequestAccessCode(email: string) {
    setRequestBusy(true);
    setRequestMessage(null);
    const outcome = await requestPortalAccessCode({ resultId: unlockResultId, email });
    setRequestBusy(false);
    setRequestSucceeded(outcome.ok);
    setRequestMessage(outcome.message);
    if (outcome.ok) toast({ title: "Access code requested", description: outcome.message });
  }

  function handlePickDocument(resultId: number) {
    const target = sortedResults.find((row) => row.id === resultId);
    if (!target) return;
    void openResultDocument(target);
  }

  return (
    <PatientLayout title="DASHBOARD" chromeless>
      {viewer ? <ResultFileViewer viewer={viewer} /> : null}
      {documentOpening ? <ResultDocumentLoadingOverlay /> : null}
      {captureFor ? (
        <IdentityCaptureDialog
          resultId={captureFor.id}
          documentTitle={`${resultCategoryLabel(captureFor.category)} · ${captureFor.originalFileName}`}
          onDone={(captured) => handleCaptureDone(captureFor, captured)}
        />
      ) : null}

      <PortalResultsUnlockDialog
        open={unlockOpen}
        busy={unlockBusy}
        error={unlockError}
        requestBusy={requestBusy}
        requestMessage={requestMessage}
        requestSucceeded={requestSucceeded}
        defaultEmail={patient?.email ?? null}
        documentTitle={
          unlockResultId != null
            ? (() => {
                const row = sortedResults.find((r) => r.id === unlockResultId);
                return row
                  ? `${resultCategoryLabel(row.category)} · ${row.originalFileName}`
                  : null;
              })()
            : null
        }
        codeExpiresAt={sortedResults.find((r) => r.id === unlockResultId)?.accessCodeExpiresAt ?? null}
        codeExpired={sortedResults.find((r) => r.id === unlockResultId)?.accessCodeExpired === true}
        notice={unlockNotice}
        onSubmit={(code) => void handleUnlock(code)}
        onClose={() => {
          setUnlockOpen(false);
          setUnlockResultId(null);
          setUnlockNotice(null);
        }}
        onRequestAccessCode={(email) => void handleRequestAccessCode(email)}
      />

      <div className="flex flex-col gap-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {/* Welcome band — the facade fades out at its base and the identity card overlaps it */}
        <section
          className="relative -mx-3 -mt-5 overflow-hidden px-3 pb-16 pt-16 sm:-mx-6 sm:px-6 sm:pb-20 sm:pt-20"
          style={{
            WebkitMaskImage: "linear-gradient(to bottom, black 58%, transparent 100%)",
            maskImage: "linear-gradient(to bottom, black 58%, transparent 100%)",
          }}
        >
          <img
            src={publicAsset("PatientDashboard_BG.png")}
            alt=""
            aria-hidden
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-90"
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#063D2B]/95 via-[#063D2B]/70 to-[#063D2B]/10" />
          <div className="relative z-10 max-w-lg">
            <h2 className="text-[1.5rem] font-extrabold leading-[1.1] tracking-tight text-white sm:text-[1.85rem]">
              Your Health,
              <span className="block bg-gradient-to-r from-[#DFF7E7] via-white to-[#6FDCA0] bg-clip-text text-transparent drop-shadow-[0_2px_10px_rgb(6_61_43_/_0.35)]">
                Our Commitment
              </span>
            </h2>
            <span
              className="mt-2 block h-[3px] w-24 rounded-full bg-gradient-to-r from-[#E8283C] via-[#C8102E] to-[#07864B]"
              aria-hidden
            />
            <p className="mt-2.5 max-w-md text-[12.5px] leading-relaxed sm:text-[13.5px]">
              <span className="font-bold text-white">Quality Care.</span>{" "}
              <span className="font-bold text-white">Accessible Records.</span>{" "}
              <span className="font-semibold italic text-[#B8F0C8]">For Everyone.</span>
            </p>
          </div>
        </section>

        {/* Patient identity card */}
        <section className="relative z-10 -mt-12 flex-shrink-0 rounded-2xl border border-[#DFE9E4] bg-white px-4 py-4 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)] sm:px-5">
          {loading ? (
            <div className="grid animate-pulse gap-4 lg:grid-cols-[auto_1fr_auto]">
              <div className="mx-auto h-20 w-20 rounded-full bg-[#E4F5EC] lg:mx-0" />
              <div className="space-y-3">
                <div className="h-4 w-28 rounded bg-[#E4F5EC]" />
                <div className="h-7 w-64 rounded bg-[#E4F5EC]" />
                <div className="h-4 w-full rounded bg-[#E4F5EC]" />
              </div>
              <div className="h-24 w-40 rounded bg-[#E4F5EC]" />
            </div>
          ) : errored || !patient ? (
            <div className="py-8 text-center">
              <p className="font-semibold text-[#101D3A]">Unable to load your information.</p>
              <button
                type="button"
                onClick={() => void overviewQuery.refetch()}
                className="mt-3 rounded-lg bg-[#07864B] px-4 py-2 text-sm font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)] lg:gap-0">
              <div className="flex min-w-0 flex-col items-center gap-3 sm:flex-row sm:items-center sm:gap-4 lg:pr-6">
                <PatientProfileAvatar
                  patientId={photoKey}
                  firstName={patient.firstName}
                  lastName={patient.lastName}
                  fullName={fullName}
                  size="dashboard"
                  className="shadow-[0_8px_20px_rgb(21_61_43_/_0.14)]"
                />
                <div className="min-w-0 text-center sm:text-left">
                  <span className="inline-flex rounded-full bg-[#FBECEF] px-2.5 py-1 text-[11px] font-semibold text-[#A20F2F]">
                    Patient ID: {patient.patientHisId}
                  </span>
                  <h2 className="mt-2 text-[1.15rem] font-bold uppercase leading-tight tracking-tight text-[#101D3A] sm:text-[1.35rem]">
                    {fullName}
                  </h2>
                  <p className="mt-1.5 text-[13px] text-[#687A93]">
                    {age != null ? `${age} years old` : "Age —"}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[13px] text-[#26364C] sm:justify-start">
                    <span className="inline-flex items-center gap-1.5">
                      <Phone className="h-3.5 w-3.5 text-[#07864B]" />
                      {patient.mobileNumber?.trim() || "—"}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Mail className="h-3.5 w-3.5 text-[#07864B]" />
                      {patient.email?.trim() || "—"}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex min-w-0 flex-col justify-center border-[#DFE9E4] py-1 max-lg:border-t max-lg:pt-3 lg:border-l lg:px-6">
                <AssignedDoctorsSummary
                  doctors={doctors}
                  loading={overviewQuery.isLoading}
                  error={overviewQuery.isError}
                  onRetry={() => void overviewQuery.refetch()}
                />
              </div>

              <div className="flex min-w-0 flex-col justify-center border-[#DFE9E4] py-1 max-lg:border-t max-lg:pt-3 lg:border-l lg:pl-6">
                <div className="flex items-start gap-2.5">
                  <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                    <CalendarDays className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-[11px] font-medium text-[#687A93]">Appointments</p>
                      {!overviewQuery.isLoading && nextAppointment ? (
                        <span className="inline-flex rounded-full bg-[#E4F5EC] px-2 py-0.5 text-[10px] font-semibold text-[#07864B]">
                          Upcoming
                        </span>
                      ) : null}
                    </div>
                    {overviewQuery.isLoading ? (
                      <div className="mt-1.5 space-y-1.5">
                        <div className="h-3.5 w-32 animate-pulse rounded bg-[#E4F5EC]" />
                        <div className="h-3 w-24 animate-pulse rounded bg-[#E4F5EC]" />
                      </div>
                    ) : appointmentsUnavailable ? (
                      <>
                        <p className="mt-0.5 text-[13px] font-semibold text-[#101D3A]">
                          Temporarily unavailable
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-[#687A93]">
                          {appointments?.message ??
                            "Appointment information could not be reached right now. Please check again later or contact the hospital."}
                        </p>
                      </>
                    ) : nextAppointment ? (
                      <>
                        <p className="mt-1 truncate text-[13px] font-semibold text-[#101D3A]">
                          {formatPortalLongDate(nextAppointment.date)}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-[#075C3B]">
                          {nextAppointment.time ?? "Time TBD"}
                          {" · "}
                          {nextAppointment.doctorName?.trim() || "Doctor not specified"}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-[#687A93]">
                          {nextAppointment.departmentName?.trim() ||
                            nextAppointment.specialtyName?.trim() ||
                            "Clinic not specified"}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="mt-0.5 text-[13px] font-semibold text-[#101D3A]">
                          Nothing scheduled
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-[#687A93]">
                          You have no upcoming appointments at this time.
                        </p>
                      </>
                    )}
                    <Link
                      href="/portal/history"
                      className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-semibold text-[#07864B] no-underline hover:underline"
                    >
                      View all
                      <ChevronRightIcon className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Main workspace */}
        <div className="grid grid-cols-1 items-stretch gap-3 xl:grid-cols-[minmax(0,0.62fr)_minmax(0,0.38fr)]">
          {/* Left column — diagnostic results, then the curated doctor directory */}
          <div className="flex min-w-0 flex-col gap-3">
            <section className="relative flex-shrink-0 overflow-hidden rounded-2xl border border-[#DFE9E4] bg-gradient-to-r from-white via-[#F8FCF9] to-[#EAF7F0] shadow-[0_4px_16px_rgb(21_61_43_/_0.05)]">
              <img
                src={publicAsset("LEAF_RESUTL_PATIENT_PORTAL1.png")}
                alt=""
                aria-hidden
                className="pointer-events-none absolute right-3 top-5 z-0 h-[13rem] w-auto object-contain object-right-top opacity-60 sm:right-6 sm:h-[15rem]"
              />
              <div className="relative z-10 flex flex-col gap-5 px-5 py-5 sm:px-6 lg:flex-row lg:items-stretch lg:gap-6">
                <div className="flex min-w-0 flex-shrink-0 items-start gap-3 sm:gap-4 lg:w-[31%]">
                  <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] sm:h-[4.5rem] sm:w-[4.5rem]">
                    <DocumentHeroIcon />
                  </div>
                  <div className="min-w-0 pt-0.5">
                    <h2 className="text-[1.3rem] font-bold leading-[1.15] tracking-tight text-[#101D3A] sm:text-[1.55rem]">
                      Your Diagnostic Results
                    </h2>
                    <p className="mt-2 text-[13px] leading-relaxed text-[#687A93]">
                      View your laboratory, radiology, and other diagnostic reports released by ACE
                      Medical Center. An access code is required to unlock your documents.
                    </p>
                  </div>
                </div>

                <span
                  className="hidden w-px flex-shrink-0 self-stretch bg-[#CFE3D7] lg:block"
                  aria-hidden
                />

                <div className="min-w-0 flex-1">
                  {resultsQuery.isError ? (
                    <div className="flex flex-col items-center rounded-2xl border border-[#DFE9E4] bg-white/85 px-4 py-7 text-center">
                      <p className="text-sm font-semibold text-[#101D3A]">Unable to load documents</p>
                      <Button
                        type="button"
                        variant="outline"
                        className="mt-3 rounded-xl"
                        onClick={() => void resultsQuery.refetch()}
                      >
                        Retry
                      </Button>
                    </div>
                  ) : resultsQuery.isLoading ? (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
                      {Array.from({ length: 5 }).map((_, i) => (
                        <div
                          key={i}
                          className="h-[8.5rem] animate-pulse rounded-xl border border-[#DFE9E4] bg-white/70"
                        />
                      ))}
                    </div>
                  ) : sortedResults.length > 0 ? (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                            <FileText className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <h3 className="truncate text-[15px] font-bold text-[#101D3A]">
                              {sortedResults.length} Available Document{sortedResults.length === 1 ? "" : "s"}
                            </h3>
                            <p className="text-[12px] text-[#687A93]">
                              Your latest released results and reports.
                            </p>
                          </div>
                        </div>
                        <Link
                          href="/portal/results"
                          className="inline-flex flex-shrink-0 items-center gap-1 rounded-xl border border-[#CBE0D4] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#075C3B] no-underline transition hover:border-[#07864B] hover:bg-[#F3FAF6]"
                        >
                          View All ({sortedResults.length})
                          <ChevronRightIcon className="h-3.5 w-3.5" />
                        </Link>
                      </div>

                      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
                        {displayedResults.map((result) => (
                          <DiagnosticDocumentCard
                            key={result.id}
                            result={result}
                            unlocked={hasPortalResultGrant(result.id)}
                            busy={documentOpening || unlockBusy}
                            onOpen={() => handlePickDocument(result.id)}
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-col items-center rounded-2xl border border-dashed border-[#CBE0D4] bg-white/85 px-4 py-8 text-center">
                      <p className="text-sm font-semibold text-[#101D3A]">No released documents yet</p>
                      <p className="mt-1 max-w-[26rem] text-[12px] text-[#687A93]">
                        Diagnostic reports appear here once ACE Medical Center releases them. An access
                        code is required to unlock each document.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Our Doctors — curated directory, profile and specialty only.
                flex-1 so its base lines up with the bottom of the right-hand column. */}
            <section className="flex min-h-0 flex-1 flex-col rounded-2xl border border-[#DFE9E4] bg-white p-5 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)] sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                    <UserRound className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-[1.15rem] font-bold leading-tight text-[#101D3A] sm:text-[1.25rem]">
                      Our Doctors
                    </h2>
                    <p className="mt-0.5 text-[13px] text-[#687A93]">
                      Meet our accredited doctors and specialists at ACE Medical Center.
                    </p>
                  </div>
                </div>
                {portalDoctors.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setAllDoctorsOpen(true)}
                    className="inline-flex flex-shrink-0 items-center gap-1 rounded-xl border border-[#CBE0D4] bg-white px-3.5 py-2 text-[12px] font-semibold text-[#075C3B] transition hover:border-[#07864B] hover:bg-[#F3FAF6]"
                  >
                    View All Doctors
                    <ChevronRightIcon className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>

              {doctorsQuery.isLoading ? (
                <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="h-48 animate-pulse rounded-2xl border border-[#DFE9E4] bg-[#F6F9F7]" />
                  ))}
                </div>
              ) : portalDoctors.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center py-8 text-center">
                  <img
                    src={publicAsset("no-doctors-illustration.png")}
                    alt="No Doctors Available"
                    className="h-36 w-auto object-contain"
                  />
                  <h3 className="mt-4 text-lg font-bold text-[#101D3A]">No Doctors Available</h3>
                  <p className="mt-1 text-sm text-[#687A93]">
                    There are currently no doctors or specialists to display.
                  </p>
                </div>
              ) : (
                <div className="mt-5">
                  <div className="relative">
                    {totalDoctorPages > 1 && safeDoctorPage > 0 ? (
                      <button
                        type="button"
                        onClick={() => setDoctorPage((p) => Math.max(0, p - 1))}
                        aria-label="Previous doctors"
                        className="absolute -left-3 top-1/2 z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-[#DFE9E4] bg-white text-[#07864B] shadow-md transition hover:bg-[#E4F5EC] lg:flex"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                    ) : null}

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                      {visibleDoctors.map((doc) => (
                        <PortalDoctorCard key={doc.id} doctor={doc} onReadDescription={setDoctorBio} />
                      ))}
                    </div>

                    {totalDoctorPages > 1 ? (
                      <button
                        type="button"
                        onClick={() => setDoctorPage((p) => (p + 1 >= totalDoctorPages ? 0 : p + 1))}
                        aria-label="Next doctors"
                        className="absolute -right-3 top-1/2 z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-[#DFE9E4] bg-white text-[#07864B] shadow-md transition hover:bg-[#E4F5EC] lg:flex"
                      >
                        <ChevronRightIcon className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>

                  {totalDoctorPages > 1 ? (
                    <div className="mt-4 flex items-center justify-center gap-2">
                      {Array.from({ length: totalDoctorPages }).map((_, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setDoctorPage(idx)}
                          aria-label={`Doctors page ${idx + 1}`}
                          className={`h-2 w-2 rounded-full transition ${
                            idx === safeDoctorPage ? "bg-[#07864B]" : "bg-[#D2DDD7]"
                          }`}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </section>
          </div>

          {/* Right column */}
          <aside className="flex min-w-0 flex-col gap-3">
            <section className="rounded-2xl border border-[#DFE9E4] bg-white p-4 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)]">
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2">
                  <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                    <Megaphone className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[15px] font-bold text-[#101D3A]">Promotions and Updates</h3>
                    <p className="mt-0.5 text-[12px] leading-snug text-[#687A93]">
                      Stay informed about our latest promos, health programs, and announcements.
                    </p>
                  </div>
                </div>
                {promotions.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setAllPromotionsOpen(true)}
                    className="inline-flex flex-shrink-0 items-center gap-1 text-[13px] font-semibold text-[#07864B] no-underline hover:underline"
                  >
                    View All
                    <ChevronRightIcon className="h-4 w-4" />
                  </button>
                ) : null}
              </div>

              {promotionsQuery.isLoading ? (
                <div className="aspect-[16/7] w-full animate-pulse rounded-xl bg-[#E4F5EC]" />
              ) : promotions.length === 0 ? (
                <div className="flex aspect-[16/7] w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#DFE9E4] bg-[#F6F9F7] px-4 text-center">
                  <Megaphone className="h-5 w-5 text-[#A9B8C6]" aria-hidden />
                  <p className="text-[13px] font-semibold text-[#26364C]">No promotions yet</p>
                  <p className="text-[11px] leading-snug text-[#687A93]">
                    Hospital promos and health programs will appear here.
                  </p>
                </div>
              ) : (
                <>
                  <div className="relative overflow-hidden rounded-xl bg-[#0B2117]">
                    <img
                      src={promotions[safePromotionIndex].imageDataUrl}
                      alt={promotions[safePromotionIndex].title}
                      className="aspect-[16/7] w-full object-cover"
                    />
                    {promotions.length > 1 ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setPromotionIndex(
                              (safePromotionIndex - 1 + promotions.length) % promotions.length,
                            )
                          }
                          aria-label="Previous promotion"
                          className="absolute left-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#075C3B] shadow-[0_2px_10px_rgb(16_29_58_/_0.2)] transition hover:bg-white"
                        >
                          <ChevronLeft className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPromotionIndex((safePromotionIndex + 1) % promotions.length)}
                          aria-label="Next promotion"
                          className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#075C3B] shadow-[0_2px_10px_rgb(16_29_58_/_0.2)] transition hover:bg-white"
                        >
                          <ChevronRightIcon className="h-4 w-4" />
                        </button>
                      </>
                    ) : null}
                  </div>
                  {promotions.length > 1 ? (
                    <>
                      <p className="mt-2 truncate text-[12px] font-semibold text-[#101D3A]">
                        {promotions[safePromotionIndex].title}
                      </p>
                      <div className="mt-2 flex items-center justify-center gap-2">
                        {promotions.map((promotion, idx) => (
                          <button
                            key={promotion.id}
                            type="button"
                            onClick={() => setPromotionIndex(idx)}
                            aria-label={`Promotion ${idx + 1}`}
                            aria-current={idx === safePromotionIndex}
                            className={`h-2 w-2 rounded-full transition ${
                              idx === safePromotionIndex ? "bg-[#07864B]" : "bg-[#D2DDD7]"
                            }`}
                          />
                        ))}
                      </div>
                    </>
                  ) : null}
                </>
              )}
            </section>

            <section className="rounded-2xl border border-[#DFE9E4] bg-white p-4 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)]">
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2">
                  <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                    <MessagesSquare className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[15px] font-bold text-[#101D3A]">FAQs</h3>
                    <p className="mt-0.5 text-[12px] leading-snug text-[#687A93]">
                      Find answers to common questions about your account, results, appointments, and
                      other hospital services.
                    </p>
                  </div>
                </div>
                {portalFaqs.length > FAQ_PREVIEW_COUNT ? (
                  <button
                    type="button"
                    onClick={() => setAllFaqsOpen(true)}
                    className="inline-flex flex-shrink-0 items-center gap-1 text-[13px] font-semibold text-[#07864B] no-underline hover:underline"
                  >
                    View All
                    <ChevronRightIcon className="h-4 w-4" />
                  </button>
                ) : null}
              </div>

              {faqsQuery.isLoading ? (
                <div className="space-y-1.5">
                  <div className="h-9 animate-pulse rounded-lg bg-[#E4F5EC]" />
                  <div className="h-9 animate-pulse rounded-lg bg-[#E4F5EC]" />
                  <div className="h-9 animate-pulse rounded-lg bg-[#E4F5EC]" />
                </div>
              ) : portalFaqs.length === 0 ? (
                <EmptyPanel
                  icon={MessagesSquare}
                  title="No FAQs yet"
                  body="Common questions and their answers will appear here."
                />
              ) : (
                <ul className="divide-y divide-[#DFE9E4] overflow-hidden rounded-xl border border-[#DFE9E4]">
                  {visibleFaqs.map((faq) => (
                    <li key={faq.id}>
                      <button
                        type="button"
                        onClick={() => setFaqAnswer(faq)}
                        className="flex w-full items-center gap-2 bg-white px-3 py-2.5 text-left transition hover:bg-[#F6F9F7]"
                      >
                        <span className="min-w-0 flex-1 text-[13px] font-semibold text-[#101D3A]">
                          {faq.question}
                        </span>
                        <ChevronDown className="h-4 w-4 flex-shrink-0 text-[#687A93]" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {messages.enabled ? (
            <section className="rounded-2xl border border-[#DFE9E4] bg-white p-4 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)]">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                    <MessageSquare className="h-4 w-4" />
                  </span>
                  <h3 className="text-[15px] font-bold text-[#101D3A]">Messages</h3>
                  {messageUnreadCount > 0 ? (
                    <span className="rounded-full bg-[#07864B] px-2 py-0.5 text-[11px] font-bold text-white">
                      {messageUnreadCount}
                    </span>
                  ) : null}
                </div>
                <Link
                  href="/portal/messages"
                  className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#07864B] no-underline hover:underline"
                >
                  View all
                  <ChevronRightIcon className="h-4 w-4" />
                </Link>
              </div>
              {messageThreadsQuery.isLoading ? (
                <div className="h-28 animate-pulse rounded-xl bg-[#E4F5EC]" />
              ) : recentThreads.length > 0 ? (
                <ul className="grid h-28 grid-rows-3 gap-1.5 overflow-hidden">
                  {recentThreads.slice(0, 3).map((thread) => (
                    <li key={thread.id} className="min-h-0">
                      <Link
                        href={`/portal/messages?threadId=${thread.id}`}
                        title={thread.lastMessagePreview ?? thread.subject}
                        className="flex h-full items-center gap-2 rounded-xl border border-[#DFE9E4] bg-[#F6F9F7] px-3 no-underline hover:bg-[#EAF5EF]"
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            thread.unreadCount > 0 ? "bg-[#07864B]" : "bg-[#C6D3CB]"
                          }`}
                        />
                        <span className="w-[104px] shrink-0 truncate text-[12px] font-bold text-[#101D3A]">
                          {thread.counterpart?.name || "ACE Medical Center"}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[12px] text-[#687A93]">
                          {(thread.lastMessagePreview ?? thread.subject).replace(/\s+/g, " ").trim()}
                        </span>
                        <span className="shrink-0 text-[11px] text-[#8A98AA]">
                          {formatRelativeTime(thread.lastMessageAt ?? thread.updatedAt)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="h-28 overflow-hidden">
                  <EmptyPanel
                    icon={MessageSquare}
                    title="No messages yet"
                    body="Doctor comments on your results and hospital messages will appear here."
                  />
                </div>
              )}
            </section>
            ) : null}

            <section className="rounded-2xl border border-[#DFE9E4] bg-white p-4 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)]">
              <div className="mb-3 flex items-center gap-2">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#FBECEF] text-[#A20F2F]">
                  <Headphones className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-[15px] font-bold text-[#101D3A]">Need Help?</h3>
                  <p className="mt-0.5 text-[12px] leading-snug text-[#687A93]">
                    If you cannot view your results or have questions, contact the hospital staff.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHelpOpen(true)}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#A20F2F] text-sm font-semibold text-white transition hover:opacity-95"
              >
                <Headphones className="h-4 w-4" />
                Get Help
              </button>

              <div className="mt-3 rounded-xl border border-[#F3D5DB] bg-[#FBECEF] px-3 py-3">
                <div className="flex items-start gap-2.5">
                  <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-white text-[#A20F2F]">
                    <Lock className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#A20F2F]">Results are secured</p>
                    <p className="mt-1 text-[12px] leading-snug text-[#8E3344]/90]">
                      You may be required to enter an access code to view your results. This code is
                      provided by the hospital.
                    </p>
                    <button
                      type="button"
                      onClick={() => setAccessHelpOpen(true)}
                      className="mt-2 inline-flex items-center gap-1 text-[12px] font-semibold text-[#A20F2F] underline underline-offset-2"
                    >
                      How to get my access code?
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </aside>
        </div>
      </div>

      <ContactSupportDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <AccessCodeInstructionsDialog open={accessHelpOpen} onOpenChange={setAccessHelpOpen} />
      <PromotionGalleryDialog
        open={allPromotionsOpen}
        onOpenChange={setAllPromotionsOpen}
        promotions={promotions}
      />
      <FaqAllDialog open={allFaqsOpen} onOpenChange={setAllFaqsOpen} faqs={portalFaqs} />
      <FaqAnswerDialog
        faq={faqAnswer}
        onOpenChange={(open) => (!open ? setFaqAnswer(null) : undefined)}
      />
      <AllDoctorsDialog
        open={allDoctorsOpen}
        onOpenChange={setAllDoctorsOpen}
        doctors={portalDoctors}
        onReadDescription={(doc) => {
          setAllDoctorsOpen(false);
          setDoctorBio(doc);
        }}
      />
      <DoctorDescriptionDialog
        doctor={doctorBio}
        onOpenChange={(open) => (!open ? setDoctorBio(null) : undefined)}
      />
    </PatientLayout>
  );
}

function AccessCodeInstructionsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md border-[#DFE9E4] bg-white sm:rounded-xl">
        <DialogHeader>
          <DialogTitle className="text-[#101D3A]">How to get your access code</DialogTitle>
          <DialogDescription className="text-[#687A93]">
            Your diagnostic results access code is issued by ACE Medical Center Cebu. It is separate from
            your Patient Portal password.
          </DialogDescription>
        </DialogHeader>
        <ol className="list-decimal space-y-3 pl-5 text-[13px] leading-relaxed text-[#26364C]">
          <li>
            Ask hospital staff at the Records / Results desk for your{" "}
            <span className="font-semibold">diagnostic results access code</span>.
          </li>
          <li>
            If an email is on your record, staff may also send the code to your registered email address.
          </li>
          <li>
            Click any document under <span className="font-semibold">Your Diagnostic Results</span> on the
            dashboard, or open <span className="font-semibold">My Results</span>, and enter the code when prompted.
          </li>
          <li>
            If you still cannot unlock results, use the{" "}
            <span className="font-semibold">Get Help</span> button to contact hospital support.
          </li>
        </ol>
        <p className="rounded-xl border border-[#F3D5DB] bg-[#FBECEF] px-3 py-2.5 text-[12px] leading-snug text-[#8E3344]">
          Never share your access code in chat or email unless you are speaking directly with authorized
          hospital staff.
        </p>
        <Button
          type="button"
          className="h-11 w-full rounded-xl bg-[#07864B] font-semibold text-white hover:bg-[#075C3B]"
          onClick={() => onOpenChange(false)}
        >
          Got it
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function EmptyPanel({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof CalendarDays;
  title: string;
  body: string;
}) {
  return (
    <div className="flex flex-col items-center rounded-xl bg-[#F8F1F3] px-4 py-6 text-center">
      <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#FBECEF] text-[#A20F2F]">
        <Icon className="h-5 w-5" />
      </span>
      <p className="text-sm font-bold text-[#A20F2F]">{title}</p>
      <p className="mt-1 max-w-xs text-[12px] leading-relaxed text-[#687A93]">{body}</p>
    </div>
  );
}

const DOCUMENT_CARD_TITLES: Record<string, string> = {
  laboratory: "Laboratory Result",
  radiology: "Radiology Report",
  ultrasound: "Ultrasound Report",
  ct_scan: "CT Scan Report",
  mri: "MRI Report",
  ecg: "ECG Report",
  echo_2d: "2D Echo Report",
  rehabilitation: "Rehabilitation Report",
  other: "Other Report",
};

function diagnosticCardTitle(category: string): string {
  return DOCUMENT_CARD_TITLES[category] ?? `${resultCategoryLabel(category)} Report`;
}

function doctorInitials(fullName: string): string {
  const cleaned = fullName.replace(/^Dr\.?\s+/i, "").trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) ?? "DR").toUpperCase();
}

function DocumentFileBadgeIcon({ fileType, unlocked }: { fileType: string; unlocked: boolean }) {
  const isPdf = fileType === "pdf";
  const label = isPdf ? "PDF" : fileType.slice(0, 4).toUpperCase();
  return (
    <div className="relative inline-flex items-center justify-center">
      <div
        className={`relative flex h-12 w-10 flex-col items-center justify-end rounded-lg border shadow-xs ${
          isPdf ? "border-[#E9C3C3] bg-[#FFF8F8]" : "border-[#CBE5D6] bg-[#F5FBF7]"
        }`}
      >
        <span
          className={`absolute right-0 top-0 h-3 w-3 rounded-bl-md ${
            isPdf ? "bg-[#F3D4D4]" : "bg-[#D5EEDF]"
          }`}
          aria-hidden
        />
        <span
          className={`mb-2 rounded px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide text-white ${
            isPdf ? "bg-[#D92D20]" : "bg-[#07864B]"
          }`}
        >
          {label}
        </span>
      </div>
      <span
        className={`absolute -bottom-1 -right-2 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white shadow-xs ${
          unlocked ? "bg-[#07864B] text-white" : "bg-[#E4F5EC] text-[#07864B]"
        }`}
      >
        {unlocked ? (
          <LockOpen className="h-2.5 w-2.5" strokeWidth={2.5} />
        ) : (
          <Lock className="h-2.5 w-2.5" strokeWidth={2.5} />
        )}
      </span>
    </div>
  );
}

/** Opening a card runs the same unlock flow the previous "Unlock & View Results" button did. */
function DiagnosticDocumentCard({
  result,
  unlocked,
  busy,
  onOpen,
}: {
  result: PortalResult;
  unlocked: boolean;
  busy: boolean;
  onOpen: () => void;
}) {
  const released = formatPortalDate(resultReleasedAt(result));
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={busy}
      title={result.originalFileName}
      className="group flex flex-col items-center justify-center rounded-xl border border-[#DFE9E4] bg-white px-3 py-4 text-center shadow-[0_2px_8px_rgb(21_61_43_/_0.04)] transition hover:border-[#07864B] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#07864B] disabled:opacity-70"
    >
      <DocumentFileBadgeIcon fileType={result.fileType} unlocked={unlocked} />
      <p className="mt-3 line-clamp-2 text-[13px] font-bold leading-snug text-[#101D3A] group-hover:text-[#075C3B]">
        {diagnosticCardTitle(result.category)}
      </p>
      <p className="mt-1 text-[11px] font-medium text-[#687A93]">{released}</p>
    </button>
  );
}

function PortalDoctorCard({
  doctor,
  onReadDescription,
}: {
  doctor: OurDoctorItem;
  onReadDescription: (doctor: OurDoctorItem) => void;
}) {
  return (
    <article className="flex h-full flex-col items-center rounded-2xl border border-[#DFE9E4] bg-white px-4 py-6 text-center shadow-[0_2px_10px_rgb(21_61_43_/_0.04)]">
      <div className="flex h-24 w-24 items-center justify-center overflow-hidden rounded-full bg-[#E4F5EC] text-xl font-bold text-[#075C3B]">
        {doctor.photoDataUrl ? (
          <img src={doctor.photoDataUrl} alt={doctor.fullName} className="h-full w-full object-cover" />
        ) : (
          doctorInitials(doctor.fullName)
        )}
      </div>
      <h3 className="mt-4 text-[15px] font-bold leading-snug text-[#101D3A]">{doctor.fullName}</h3>
      <span className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-[#E8F5ED] px-3 py-1 text-[12px] font-semibold text-[#075C3B]">
        <Stethoscope className="h-3.5 w-3.5 flex-shrink-0" />
        {doctor.specialty}
      </span>
      {/* Only doctors with a bio get the button, so a card without one keeps its original shape;
          mt-auto pins it to the base so a row of mixed cards stays level. */}
      {doctor.description ? (
        <div className="mt-auto w-full pt-5">
          <button
            type="button"
            onClick={() => onReadDescription(doctor)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#CBE0D4] bg-white px-3 py-2 text-[12px] font-semibold text-[#075C3B] transition hover:border-[#07864B] hover:bg-[#F3FAF6]"
          >
            <BookOpen className="h-3.5 w-3.5" />
            Read Description
          </button>
        </div>
      ) : null}
    </article>
  );
}

function DoctorDescriptionDialog({
  doctor,
  onOpenChange,
}: {
  doctor: OurDoctorItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={Boolean(doctor)} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[85vh] w-[min(94vw,30rem)] overflow-y-auto rounded-2xl border-[#DFE9E4] bg-white">
        {doctor ? (
          <>
            <DialogHeader className="items-center text-center">
              <div className="mx-auto flex h-20 w-20 items-center justify-center overflow-hidden rounded-full bg-[#E4F5EC] text-xl font-bold text-[#075C3B]">
                {doctor.photoDataUrl ? (
                  <img src={doctor.photoDataUrl} alt={doctor.fullName} className="h-full w-full object-cover" />
                ) : (
                  doctorInitials(doctor.fullName)
                )}
              </div>
              <DialogTitle className="text-[17px] font-extrabold text-[#101D3A]">
                {doctor.fullName}
              </DialogTitle>
              <DialogDescription className="text-[#687A93]">
                <span className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-[#E8F5ED] px-3 py-1 text-[12px] font-semibold text-[#075C3B]">
                  <Stethoscope className="h-3.5 w-3.5 flex-shrink-0" />
                  {doctor.specialty}
                </span>
              </DialogDescription>
            </DialogHeader>

            <div className="rounded-2xl border border-[#E3EDE7] bg-[#F6F9F7] px-4 py-4">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#687A93]">
                About {doctor.fullName}
              </p>
              <p className="mt-2 whitespace-pre-line text-left text-[13.5px] leading-relaxed text-[#2A3B52]">
                {doctor.description}
              </p>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AllDoctorsDialog({
  open,
  onOpenChange,
  doctors,
  onReadDescription,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doctors: OurDoctorItem[];
  onReadDescription: (doctor: OurDoctorItem) => void;
}) {
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return doctors;
    return doctors.filter(
      (d) => d.fullName.toLowerCase().includes(q) || d.specialty.toLowerCase().includes(q),
    );
  }, [doctors, search]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[88vh] w-[min(96vw,56rem)] max-w-4xl overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="text-[#101D3A]">Our Doctors ({doctors.length})</DialogTitle>
          <DialogDescription className="text-[#687A93]">
            Meet our accredited doctors and specialists at ACE Medical Center.
          </DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687A93]" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search doctor name or specialty…"
            className="border-[#DFE9E4] pl-9"
          />
        </div>

        {filtered.length === 0 ? (
          <p className="py-10 text-center text-sm text-[#687A93]">No doctors match your search.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
            {filtered.map((doctor) => (
              <PortalDoctorCard key={doctor.id} doctor={doctor} onReadDescription={onReadDescription} />
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PromotionGalleryDialog({
  open,
  onOpenChange,
  promotions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  promotions: PromotionItem[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[88vh] w-[min(96vw,46rem)] max-w-3xl overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="text-[#101D3A]">Promotions and Updates</DialogTitle>
          <DialogDescription className="text-[#687A93]">
            Latest promos, health programs, and announcements from ACE Medical Center Cebu.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {promotions.map((promotion) => (
            <figure key={promotion.id} className="overflow-hidden rounded-2xl border border-[#E3EDE7]">
              <img
                src={promotion.imageDataUrl}
                alt={promotion.title}
                className="w-full object-contain"
              />
              <figcaption className="border-t border-[#E3EDE7] bg-[#F6F9F7] px-4 py-2.5 text-[13px] font-semibold text-[#101D3A]">
                {promotion.title}
              </figcaption>
            </figure>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FaqAnswerDialog({
  faq,
  onOpenChange,
}: {
  faq: FaqItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={faq != null} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[80vh] w-[min(94vw,34rem)] max-w-xl overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="pr-8 text-[#101D3A]">{faq?.question ?? ""}</DialogTitle>
          <DialogDescription className="sr-only">
            Answer to the selected frequently asked question.
          </DialogDescription>
        </DialogHeader>
        {faq ? (
          <div className="rounded-2xl border border-[#E3EDE7] bg-[#F6F9F7] px-4 py-4">
            <p className="whitespace-pre-line text-left text-[13.5px] leading-relaxed text-[#2A3B52]">
              {faq.answer}
            </p>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function FaqAllDialog({
  open,
  onOpenChange,
  faqs,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  faqs: FaqItem[];
}) {
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return faqs;
    return faqs.filter(
      (faq) =>
        faq.question.toLowerCase().includes(q) || faq.answer.toLowerCase().includes(q),
    );
  }, [faqs, search]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[88vh] w-[min(96vw,42rem)] max-w-2xl overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="text-[#101D3A]">FAQs ({faqs.length})</DialogTitle>
          <DialogDescription className="text-[#687A93]">
            Answers about your account, results, appointments, and other hospital services.
          </DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687A93]" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search questions…"
            className="border-[#DFE9E4] pl-9"
          />
        </div>

        {filtered.length === 0 ? (
          <p className="py-10 text-center text-sm text-[#687A93]">No FAQs match your search.</p>
        ) : (
          <ul className="divide-y divide-[#DFE9E4] overflow-hidden rounded-2xl border border-[#E3EDE7]">
            {filtered.map((faq) => (
              <li key={faq.id} className="bg-white px-4 py-3">
                <p className="text-[13.5px] font-bold text-[#101D3A]">{faq.question}</p>
                <p className="mt-1.5 whitespace-pre-line text-[13px] leading-relaxed text-[#2A3B52]">
                  {faq.answer}
                </p>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

