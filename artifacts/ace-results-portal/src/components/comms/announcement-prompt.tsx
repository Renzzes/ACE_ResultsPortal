/**
 * The announcement prompt every role sees after signing in.
 * Pending items are the user's own unread announcement notifications, so an
 * announcement is only ever offered to the audience it was published to, and
 * closing it marks that notification read so it never returns.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth";
import {
  fetchPendingAnnouncements,
  markNotificationRead,
  markPortalNotificationRead,
  type PendingAnnouncement,
} from "@/lib/comms-api";
import { formatRelativeTime } from "@/lib/notification-utils";

const PRIORITY_TONES: Record<PendingAnnouncement["priority"], string> = {
  normal: "bg-slate-100 text-slate-700",
  important: "bg-amber-100 text-amber-900",
  urgent: "bg-red-100 text-red-900",
};

/** Refresh the bell and every notification list once an item is dismissed. */
const NOTIFICATION_ROOTS = [
  "notifications",
  "portal-notifications",
  "admin-notifications",
  "announcement-prompt",
];

export function AnnouncementPrompt() {
  const { auth, portalAuth, sessionReady } = useAuth();
  const queryClient = useQueryClient();
  const portal = Boolean(portalAuth.token);
  const signedIn = sessionReady && Boolean(auth.token || portalAuth.token);

  const pendingQuery = useQuery({
    queryKey: ["announcement-prompt", portal ? "portal" : "staff", auth.user?.id ?? portalAuth.patient?.id ?? "anon"],
    queryFn: () => fetchPendingAnnouncements(portal),
    enabled: signedIn,
    refetchOnWindowFocus: true,
    retry: 0,
  });

  const dismissMut = useMutation({
    mutationFn: (item: PendingAnnouncement) =>
      portal
        ? markPortalNotificationRead(item.notificationId)
        : markNotificationRead(item.notificationId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        predicate: (query) => NOTIFICATION_ROOTS.includes(String(query.queryKey[0])),
      });
    },
  });

  const current = signedIn ? (pendingQuery.data?.announcements[0] ?? null) : null;
  if (!current) return null;

  const dismiss = () => {
    if (!dismissMut.isPending) void dismissMut.mutate(current);
  };

  const published = current.publishedAt ? formatRelativeTime(current.publishedAt) : "";

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="sm:max-w-lg sm:rounded-2xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${PRIORITY_TONES[current.priority] ?? PRIORITY_TONES.normal}`}
            >
              {current.priority}
            </span>
            {published ? <span className="text-[11px] text-muted-foreground">{published}</span> : null}
          </div>
          <DialogTitle>{current.title}</DialogTitle>
          <DialogDescription className="sr-only">
            Announcement from the hospital. Close it once you have read it.
          </DialogDescription>
        </DialogHeader>

        <p className="max-h-[50vh] overflow-y-auto whitespace-pre-line text-sm leading-relaxed">
          {current.body}
        </p>

        <div className="flex justify-end">
          <Button type="button" onClick={dismiss} disabled={dismissMut.isPending}>
            {dismissMut.isPending ? "Closing…" : "Close"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
