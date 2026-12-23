import { useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/lib/auth";
import {
  fetchPortalNotifications,
  markAllPortalNotificationsRead,
  markPortalNotificationRead,
  type PortalNotification,
} from "@/lib/comms-api";
import { formatRelativeTime, notificationHref, priorityDotClass } from "@/lib/notification-utils";

/**
 * Patient bell: a dropdown preview of the newest notifications, like the staff, doctor and admin
 * bells, instead of a link that replaces the page. The unread count stays owned by the layout so the
 * dot and this list cannot disagree.
 */
export function PatientNotificationsBell({
  unreadCount,
  onBanner = false,
}: {
  unreadCount: number;
  onBanner?: boolean;
}) {
  const { portalAuth } = useAuth();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const listQuery = useQuery({
    queryKey: ["portal-notifications-preview"],
    queryFn: () => fetchPortalNotifications({ page: 1, limit: 15 }),
    enabled: Boolean(portalAuth.token) && open,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["portal-notifications-unread"] });
    void queryClient.invalidateQueries({ queryKey: ["portal-notifications-preview"] });
    void queryClient.invalidateQueries({ queryKey: ["portal-notifications-page"] });
  }

  const markReadMut = useMutation({ mutationFn: markPortalNotificationRead, onSuccess: refresh });
  const markAllMut = useMutation({ mutationFn: markAllPortalNotificationsRead, onSuccess: refresh });

  const items = listQuery.data?.data ?? [];

  async function openItem(item: PortalNotification) {
    if (!item.isRead) {
      try {
        await markReadMut.mutateAsync(item.id);
      } catch {
        /* still navigate */
      }
    }
    setOpen(false);
    setLocation(notificationHref(item, "patient"));
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Notifications"
          className={`relative flex items-center justify-center rounded-full transition ${
            onBanner
              ? "h-9 w-9 text-white hover:bg-white/20"
              : "h-10 w-10 text-[#26364C] hover:bg-[#E4F5EC]"
          }`}
        >
          <Bell className="h-5 w-5" strokeWidth={1.75} />
          {unreadCount > 0 ? (
            <span
              className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#C41E3A] ring-2 ${
                onBanner ? "ring-[#0A4A33]" : "ring-white"
              }`}
            />
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(22rem,calc(100vw-2rem))] rounded-2xl border-[#DFE9E4] p-0"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#DFE9E4] px-4 py-3">
          <p className="text-[14px] font-bold text-[#101D3A]">Notifications</p>
          {unreadCount > 0 ? (
            <button
              type="button"
              className="text-[12px] font-semibold text-[#07864B] hover:underline"
              onClick={() => markAllMut.mutate()}
            >
              Mark all read
            </button>
          ) : null}
        </div>

        <ul className="max-h-[22rem] overflow-y-auto">
          {listQuery.isLoading ? (
            <li className="px-4 py-8 text-center text-[13px] text-[#687A93]">Loading…</li>
          ) : null}
          {listQuery.isError ? (
            <li className="px-4 py-8 text-center text-[13px] text-[#687A93]">
              Unable to load notifications.
            </li>
          ) : null}
          {!listQuery.isLoading && !listQuery.isError && items.length === 0 ? (
            <li className="px-4 py-10 text-center text-[13px] text-[#687A93]">
              No new notifications.
            </li>
          ) : null}
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => void openItem(item)}
                className={`w-full border-b border-[#EDF3EF] px-4 py-3 text-left last:border-b-0 hover:bg-[#F6F9F7] ${
                  !item.isRead ? "bg-[#EAF7F0]/60" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <span
                      className={`mt-1.5 h-2 w-2 flex-shrink-0 rounded-full ${priorityDotClass(item.priority)}`}
                    />
                    <p
                      className={`line-clamp-1 text-[13px] ${
                        !item.isRead ? "font-bold text-[#101D3A]" : "font-medium text-[#26364C]"
                      }`}
                    >
                      {item.title}
                    </p>
                  </div>
                  <span className="flex-shrink-0 text-[11px] text-[#687A93]">
                    {formatRelativeTime(item.createdAt)}
                  </span>
                </div>
                <p className="mt-0.5 pl-4 text-[12px] leading-snug text-[#687A93] line-clamp-2">
                  {item.body}
                </p>
              </button>
            </li>
          ))}
        </ul>

        <div className="border-t border-[#DFE9E4] px-4 py-2">
          <button
            type="button"
            className="text-[12px] font-semibold text-[#07864B] hover:underline"
            onClick={() => {
              setOpen(false);
              setLocation("/portal/notifications");
            }}
          >
            View all notifications
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
