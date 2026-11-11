import { readSessionPublicId } from "./workflow-stability";

const INSTALLED_KEY = "ace_portal_pwa_installed";
/** Holds the session public id of the sign-in whose install popup was answered with Later. */
const DISMISSED_FOR_KEY = "ace_portal_pwa_prompt_dismissed_for";

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** Call once at app startup so beforeinstallprompt is not missed. */
export function initPortalPwaCapture(): void {
  if (typeof window === "undefined") return;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    // Browsers only offer installation when the app is not installed, so an old flag is stale.
    try {
      localStorage.removeItem(INSTALLED_KEY);
    } catch {
      /* ignore */
    }
    notify();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    markPortalPwaInstalled();
    notify();
  });

  if (isPortalPwaStandalone()) {
    markPortalPwaInstalled();
  }
}

export function subscribePortalPwaPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDeferredInstallPrompt(): BeforeInstallPromptEvent | null {
  return deferredPrompt;
}

export function clearDeferredInstallPrompt(): void {
  deferredPrompt = null;
  notify();
}

export function isPortalPwaStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const media = window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone =
    "standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return media || iosStandalone;
}

export function isPortalPwaInstalled(): boolean {
  if (isPortalPwaStandalone()) return true;
  try {
    return localStorage.getItem(INSTALLED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markPortalPwaInstalled(): void {
  try {
    localStorage.setItem(INSTALLED_KEY, "1");
  } catch {
    /* ignore */
  }
  notify();
}

/** Every login creates a new server session, so its public id identifies "this sign-in". */
export function currentPortalSignInId(): string | null {
  try {
    return readSessionPublicId(window.sessionStorage);
  } catch {
    return null;
  }
}

function dismissedForSignIn(): string | null {
  try {
    return sessionStorage.getItem(DISMISSED_FOR_KEY);
  } catch {
    return null;
  }
}

/** Later hides the popup for the rest of this sign-in only; the next login asks again. */
export function deferPortalPwaInstall(signInId: string | null = currentPortalSignInId()): void {
  if (!signInId) return;
  try {
    sessionStorage.setItem(DISMISSED_FOR_KEY, signInId);
  } catch {
    /* ignore */
  }
  notify();
}

export function shouldOfferPortalPwaInstall(signInId: string | null = currentPortalSignInId()): boolean {
  if (!signInId) return false;
  if (isPortalPwaInstalled()) return false;
  return dismissedForSignIn() !== signInId;
}

/** Profile menu: show Install anytime until the app is installed. */
export function shouldShowPortalPwaMenuInstall(): boolean {
  return !isPortalPwaInstalled();
}

export type PortalPwaInstallResult =
  | { kind: "accepted" }
  | { kind: "dismissed" }
  | { kind: "manual" }
  | { kind: "error"; message: string };

export async function runPortalPwaInstall(): Promise<PortalPwaInstallResult> {
  const promptEvent = getDeferredInstallPrompt();
  if (!promptEvent) {
    return { kind: "manual" };
  }
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    clearDeferredInstallPrompt();
    if (choice.outcome === "accepted") {
      markPortalPwaInstalled();
      return { kind: "accepted" };
    }
    deferPortalPwaInstall();
    return { kind: "dismissed" };
  } catch {
    return {
      kind: "error",
      message: "Use your browser menu → Add to Home Screen or Install app.",
    };
  }
}
