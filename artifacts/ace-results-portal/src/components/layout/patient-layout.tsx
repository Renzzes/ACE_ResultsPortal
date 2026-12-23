import { Fragment, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  getGetPortalOverviewQueryKey,
  useGetPortalOverview,
} from "@workspace/api-client-react";
import { revokeCurrentTabSession, useAuth } from "@/lib/auth";
import {
  fetchPortalNotificationUnreadCount,
  fetchPortalMessageUnreadCount,
  usePortalMessagesEnabled,
} from "@/lib/comms-api";
import { PatientProfileAvatar } from "@/components/portal/patient-profile-avatar";
import { PatientAccountDialog } from "@/components/portal/patient-account-dialog";
import { PortalPwaInstallDialog } from "@/components/portal/pwa-install-dialog";
import { ContactSupportDialog } from "@/components/portal/contact-support-dialog";
import { publicAsset } from "@/components/layout/auth-split-layout";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { portalFullName, portalPhotoKey } from "@/lib/patient-identity";
import { startPortalResultIdleLock } from "@/lib/portal-results-access";
import {
  runPortalPwaInstall,
  shouldShowPortalPwaMenuInstall,
  subscribePortalPwaPrompt,
} from "@/lib/portal-pwa";
import {
  LayoutDashboard,
  FileText,
  CalendarDays,
  Bell,
  LogOut,
  Menu,
  Search,
  MessageCircle,
  UserRound,
  MonitorDown,
  CircleHelp,
  ChevronDown,
  Clock3,
  Pill,
  Info,
} from "lucide-react";

const NAV = [
  { href: "/portal/dashboard", label: "Dashboard", icon: LayoutDashboard, group: 1 },
  { href: "/portal/results", label: "My Results", icon: FileText, group: 1 },
  { href: "/portal/history", label: "Appointments", icon: CalendarDays, group: 1 },
  { href: "/portal/messages", label: "Messages", icon: MessageCircle, group: 1 },
  { href: "/portal/about", label: "About Our Hospital", icon: Info, group: 2 },
  { href: "__help__", label: "Help & Support", icon: CircleHelp, help: true, group: 2 },
] as const;

function isActive(location: string, href: string) {
  if (href === "__help__") return false;
  return location === href || (href !== "/portal/dashboard" && location.startsWith(href));
}

function NavLinks({
  location,
  onNavigate,
  onSignOut,
  onHelp,
  messageUnreadCount = 0,
  messagesEnabled,
}: {
  location: string;
  onNavigate?: () => void;
  onSignOut: () => void;
  onHelp: () => void;
  messageUnreadCount?: number;
  messagesEnabled: boolean;
}) {
  const visible = NAV.filter((item) => messagesEnabled || item.href !== "/portal/messages");

  return (
    <>
      {visible.map((item, index) => {
        const Icon = item.icon;
        const active = isActive(location, item.href);
        const showBadge = item.href === "/portal/messages" && messageUnreadCount > 0;
        const rule =
          index > 0 && item.group !== visible[index - 1].group ? (
            <span className="mx-5 my-2.5 block h-px bg-white/15" aria-hidden />
          ) : null;
        const className = `relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] font-medium no-underline transition-colors ${
          active
            ? "bg-[#07864B] text-white shadow-sm"
            : "text-white/90 hover:bg-white/10 hover:text-white"
        }`;

        if ("help" in item && item.help) {
          return (
            <Fragment key={item.href}>
              {rule}
              <button
                type="button"
                onClick={() => {
                  onHelp();
                  onNavigate?.();
                }}
                className={`${className} w-full text-left`}
              >
                <Icon className="h-[18px] w-[18px] flex-shrink-0" strokeWidth={1.75} />
                <span className="flex-1">{item.label}</span>
              </button>
            </Fragment>
          );
        }

        return (
          <Fragment key={item.href}>
            {rule}
            <Link
              href={item.href}
              onClick={onNavigate}
              className={className}
            >
              {active ? (
                <span className="absolute bottom-2 left-0 top-2 w-[3px] rounded-r-full bg-[#B8F0C8]" />
              ) : null}
              <Icon className="h-[18px] w-[18px] flex-shrink-0" strokeWidth={1.75} />
              <span className="flex-1">{item.label}</span>
              {showBadge ? (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#C41E3A] px-1 text-[10px] font-bold text-white">
                  {messageUnreadCount > 99 ? "99+" : messageUnreadCount}
                </span>
              ) : null}
            </Link>
          </Fragment>
        );
      })}
      <span className="mx-5 my-2.5 block h-px bg-white/15" aria-hidden />
      <button
        type="button"
        onClick={onSignOut}
        className="relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-white/90 transition-colors hover:bg-white/10 hover:text-white"
      >
        <LogOut className="h-[18px] w-[18px] flex-shrink-0" strokeWidth={1.75} />
        <span className="flex-1">Sign out</span>
      </button>
    </>
  );
}

function SidebarBrand({
  location,
  onNavigate,
  onSignOut,
  onHelp,
  messageUnreadCount = 0,
  messagesEnabled,
}: {
  location: string;
  onNavigate?: () => void;
  onSignOut: () => void;
  onHelp: () => void;
  messageUnreadCount?: number;
  messagesEnabled: boolean;
}) {
  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <div className="relative z-10 border-b border-white/20 px-3 pb-4 pt-5">
        <div className="flex items-center justify-center gap-3">
          <img
            src={publicAsset("ACE-MED-CEBU-LOGO.png")}
            alt="ACE Medical Center - Cebu"
            className="h-14 w-auto flex-shrink-0 object-contain"
          />
          <div className="min-w-0 text-left">
            <p className="text-[1.75rem] font-extrabold leading-none tracking-tight text-white">
              ACE
            </p>
            <p className="mt-1.5 text-[9.5px] font-semibold uppercase leading-none tracking-[0.14em] text-white/85">
              Medical Center - Cebu
            </p>
          </div>
        </div>
        <p className="mt-3.5 text-center text-[10px] font-semibold uppercase tracking-[0.22em] text-white/85">
          Patient Portal
        </p>
      </div>

      <nav className="relative z-10 mt-4 min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
        <NavLinks
          location={location}
          onNavigate={onNavigate}
          onSignOut={onSignOut}
          onHelp={onHelp}
          messageUnreadCount={messageUnreadCount}
          messagesEnabled={messagesEnabled}
        />
      </nav>

      <div className="relative z-10 mt-auto">
        <img
          src={publicAsset("NavbarFoot.png")}
          alt=""
          aria-hidden
          className="pointer-events-none block h-auto max-h-[45vh] w-full object-contain object-bottom opacity-[0.95]"
          style={{
            WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 24%, black 100%)",
            maskImage: "linear-gradient(to bottom, transparent 0%, black 24%, black 100%)",
          }}
        />
      </div>
    </div>
  );
}

export function PatientLayout({
  children,
  title,
  fill = false,
  chromeless = false,
}: {
  children: ReactNode;
  title: string;
  fill?: boolean;
  /** Dashboard only: no white top bar, the account controls float over the page's own banner. */
  chromeless?: boolean;
}) {
  const { toast } = useToast();
  const [location, setLocation] = useLocation();
  const searchStr = useSearch();
  const { portalAuth, portalLogout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [showInstallMenu, setShowInstallMenu] = useState(() => shouldShowPortalPwaMenuInstall());
  const currentQuery = new URLSearchParams(searchStr).get("q") ?? "";
  const [searchQuery, setSearchQuery] = useState(currentQuery);

  const overviewQuery = useGetPortalOverview({
    query: {
      queryKey: getGetPortalOverviewQueryKey(),
      enabled: Boolean(portalAuth.token),
    },
  });

  const unreadQuery = useQuery({
    queryKey: ["portal-notifications-unread"],
    queryFn: fetchPortalNotificationUnreadCount,
    enabled: Boolean(portalAuth.token),
    refetchInterval: 45_000,
    refetchOnWindowFocus: true,
  });
  const unreadCount = unreadQuery.data?.count ?? 0;

  const messages = usePortalMessagesEnabled(Boolean(portalAuth.token));
  const messageUnreadQuery = useQuery({
    queryKey: ["portal-messages-unread"],
    queryFn: fetchPortalMessageUnreadCount,
    enabled: Boolean(portalAuth.token) && messages.enabled,
    refetchInterval: 45_000,
    refetchOnWindowFocus: true,
  });
  const messageUnreadCount = messageUnreadQuery.data?.count ?? 0;

  const sessionPatient = portalAuth.patient;
  const patient = overviewQuery.data?.patient ?? sessionPatient;
  const fullName = portalFullName(patient);
  const photoKey = portalPhotoKey(patient?.patientHisId, patient?.id);

  useEffect(() => {
    setSearchQuery(currentQuery);
  }, [currentQuery]);

  useEffect(() => {
    setShowInstallMenu(shouldShowPortalPwaMenuInstall());
    return subscribePortalPwaPrompt(() => {
      setShowInstallMenu(shouldShowPortalPwaMenuInstall());
    });
  }, []);

  useEffect(() => startPortalResultIdleLock(), []);

  if (!portalAuth.patient || !portalAuth.token) {
    return <Redirect to="/login" />;
  }

  function signOut() {
    void revokeCurrentTabSession().finally(() => {
      portalLogout();
      setLocation("/login");
    });
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const trimmed = searchQuery.trim();
    const qs = trimmed ? `?q=${encodeURIComponent(trimmed)}` : "";
    setLocation(`/portal/results${qs}`);
  }

  async function installFromMenu() {
    const result = await runPortalPwaInstall();
    if (result.kind === "accepted") {
      setShowInstallMenu(false);
      toast({
        title: "App installed",
        description: "You can open ACE Results Portal from your home screen.",
      });
      return;
    }
    if (result.kind === "manual") {
      toast({
        title: "Install ACE Results Portal",
        description: "Open your browser menu and choose Add to Home Screen or Install app.",
      });
      return;
    }
    if (result.kind === "error") {
      toast({
        title: "Could not open install prompt",
        description: result.message,
        variant: "destructive",
      });
    }
  }

  function accountControls(onBanner: boolean) {
    return (
      <>
        {onBanner ? (
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            className="flex h-9 w-9 items-center justify-center rounded-full text-white transition hover:bg-white/20 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
        ) : null}
        <Link
          href="/portal/notifications"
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
        </Link>
        {onBanner ? null : <span className="hidden h-6 w-px bg-[#DFE9E4] sm:block" aria-hidden />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-1.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#07864B] focus-visible:ring-offset-2"
              aria-label="Open account menu"
            >
              <PatientProfileAvatar
                patientId={photoKey}
                firstName={patient?.firstName}
                lastName={patient?.lastName}
                fullName={fullName}
                size="sm"
              />
              <ChevronDown
                className={onBanner ? "h-4 w-4 text-white" : "hidden h-4 w-4 text-[#687A93] sm:block"}
              />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem
              className="cursor-pointer gap-2"
              onSelect={() => setAccountOpen(true)}
            >
              <UserRound className="h-4 w-4 text-[#07864B]" />
              Account / Edit Profile
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer gap-2"
              onSelect={() => setLocation("/portal/history")}
            >
              <Clock3 className="h-4 w-4 text-[#07864B]" />
              Care History
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer gap-2"
              onSelect={() => setLocation("/portal/medications")}
            >
              <Pill className="h-4 w-4 text-[#07864B]" />
              Medications
            </DropdownMenuItem>
            {showInstallMenu ? (
              <DropdownMenuItem
                className="cursor-pointer gap-2"
                onSelect={() => {
                  void installFromMenu();
                }}
              >
                <MonitorDown className="h-4 w-4 text-[#07864B]" />
                Install app
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    );
  }

  return (
    <div className="patient-shell flex h-screen overflow-hidden bg-[#F6F9F7]">
      <aside className="hidden w-[228px] flex-shrink-0 flex-col bg-[#063D2B] text-white lg:flex">
        <SidebarBrand
          location={location}
          onSignOut={signOut}
          onHelp={() => setHelpOpen(true)}
          messageUnreadCount={messageUnreadCount}
          messagesEnabled={messages.enabled}
        />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <main
          className={
            chromeless
              ? "pt-scroll relative flex-1 overflow-y-auto px-3 py-5 sm:px-6"
              : fill
                ? "min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5 lg:overflow-hidden lg:px-6 lg:py-4"
                : "pt-scroll flex-1 overflow-y-auto px-3 py-5 sm:px-6"
          }
        >
          {chromeless ? (
            <header className="pointer-events-none absolute inset-x-0 top-0 z-30 flex h-[4.5rem] items-center justify-end px-4 sm:px-6">
              <div className="pointer-events-auto flex items-center gap-1 rounded-full bg-[#0A4A33]/45 p-1 backdrop-blur-sm">
                {accountControls(true)}
              </div>
            </header>
          ) : (
            <header className="flex h-[3.75rem] flex-shrink-0 items-center justify-between gap-3 border-b border-[#DFE9E4] bg-white px-4 shadow-[0_1px_0_rgb(15_40_30_/_0.03)] sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="lg:hidden"
                  onClick={() => setMobileOpen(true)}
                  aria-label="Open menu"
                >
                  <Menu className="h-5 w-5" />
                </Button>
                <h1 className="truncate text-[15px] font-bold uppercase tracking-[0.16em] text-[#101D3A] sm:text-[17px]">
                  {title}
                </h1>
              </div>
              <div className="flex items-center gap-2 sm:gap-3">
                <form onSubmit={submitSearch} className="hidden md:block">
                  <label className="relative block">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687A93]" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Search results, appointments..."
                      className="h-10 w-[260px] rounded-full border border-[#DFE9E4] bg-[#F3F6F4] pl-10 pr-4 text-sm text-[#26364C] outline-none placeholder:text-[#687A93] focus:border-[#07864B] lg:w-[320px]"
                    />
                  </label>
                </form>
                {accountControls(false)}
              </div>
            </header>
          )}
          {children}
        </main>
      </div>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-[min(20rem,90vw)] border-0 bg-[#063D2B] p-0 text-white">
          <SheetTitle className="sr-only">Navigation menu</SheetTitle>
          <SheetDescription className="sr-only">Patient portal pages and account options.</SheetDescription>
          <SidebarBrand
            location={location}
            onNavigate={() => setMobileOpen(false)}
            onSignOut={signOut}
            onHelp={() => setHelpOpen(true)}
            messageUnreadCount={messageUnreadCount}
            messagesEnabled={messages.enabled}
          />
        </SheetContent>
      </Sheet>
      <PatientAccountDialog open={accountOpen} onOpenChange={setAccountOpen} />
      <ContactSupportDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <PortalPwaInstallDialog />
    </div>
  );
}
