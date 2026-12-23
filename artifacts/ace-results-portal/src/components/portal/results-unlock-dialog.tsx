import { useEffect, useState, type FormEvent } from "react";
import { ChevronDown, ChevronUp, Eye, EyeOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const fieldClass =
  "h-12 rounded-md border-gray-200 bg-white text-[15px] placeholder:text-gray-400 focus-visible:ring-[#97ab96]";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function PortalResultsUnlockDialog({
  open,
  busy,
  error,
  requestBusy,
  requestMessage,
  requestSucceeded,
  documentTitle,
  defaultEmail,
  codeExpiresAt,
  codeExpired,
  notice,
  onSubmit,
  onClose,
  onRequestAccessCode,
}: {
  open: boolean;
  busy: boolean;
  error: string | null;
  /** Why the code is being asked for again (grant ended, idle re-lock). */
  notice?: string | null;
  requestBusy?: boolean;
  requestMessage?: string | null;
  /** True when the last request was accepted (message shown in green, not red). */
  requestSucceeded?: boolean;
  /** When set, unlock is scoped to this diagnostic document. */
  documentTitle?: string | null;
  /** Pre-fills the delivery email; the patient may change it. */
  defaultEmail?: string | null;
  /** When this document's code stops working; null/undefined when it never expires. */
  codeExpiresAt?: string | null;
  /** The code has expired: the patient must request a new one. */
  codeExpired?: boolean;
  onSubmit: (accessCode: string) => void;
  onClose: () => void;
  /** Sends a Forgot Access Code request with the email the code should go to. */
  onRequestAccessCode: (email: string) => void;
}) {
  const [accessCode, setAccessCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [deliveryEmail, setDeliveryEmail] = useState(defaultEmail ?? "");
  const [emailTouched, setEmailTouched] = useState(false);

  useEffect(() => {
    if (!open) {
      setAccessCode("");
      setShowCode(false);
      setForgotOpen(false);
      setEmailTouched(false);
    }
  }, [open]);

  useEffect(() => {
    if (!emailTouched) setDeliveryEmail(defaultEmail ?? "");
  }, [defaultEmail, emailTouched]);

  if (!open) return null;

  const emailValid = EMAIL_PATTERN.test(deliveryEmail.trim());
  const expiryDate = codeExpiresAt ? new Date(codeExpiresAt) : null;
  const expiryText =
    expiryDate && !Number.isNaN(expiryDate.getTime())
      ? expiryDate.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })
      : null;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!accessCode.trim()) return;
    onSubmit(accessCode.trim());
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form
        onSubmit={handleSubmit}
        className="relative w-full max-w-md rounded-2xl border border-[#DDE5E0] bg-white p-6 shadow-xl"
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
          aria-label="Close and return to dashboard"
        >
          <X className="h-5 w-5" />
        </button>

        <h2 className="pr-10 text-xl font-bold text-[#17221D]">Enter your access code</h2>
        <p className="mt-2 text-sm text-[#64706A]">
          {documentTitle
            ? `Enter the access code for “${documentTitle}”. Each document has its own code, separate from your sign-in password.`
            : "Your access code is required to view and download this diagnostic document. It is separate from your sign-in password."}
        </p>

        {notice ? (
          <p className="mt-4 rounded-lg border border-[#C9D9CF] bg-[#F6F9F7] px-3 py-2.5 text-sm text-[#153D2B]" role="status">
            {notice}
          </p>
        ) : null}

        {codeExpired ? (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-900" role="alert">
            <p className="font-semibold">This access code has expired</p>
            <p className="mt-1 text-red-900/90">
              {expiryText ? `It stopped working on ${expiryText}. ` : ""}
              Select Forgot Access Code below to request a new one — hospital staff will email it to you.
            </p>
          </div>
        ) : (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
            <p className="font-semibold">Take note of your access code</p>
            <p className="mt-1 text-amber-900/90">
              {expiryText
                ? `This document's access code is valid until ${expiryText}. After that, request a new code with Forgot Access Code.`
                : "Your access code does not expire. Keep it somewhere safe and reuse it whenever you open Results."}{" "}
              Only use Forgot Access Code if you lost it — staff will issue a new code and your old one will stop working.
            </p>
          </div>
        )}

        <div className="mt-5 space-y-1.5">
          <Label htmlFor="resultsAccessCode" className="text-[15px] font-semibold text-gray-900">
            Access Code
          </Label>
          <div className="relative">
            <Input
              id="resultsAccessCode"
              type={showCode ? "text" : "password"}
              placeholder="Enter your access code"
              className={`${fieldClass} pr-11 font-mono tracking-wide`}
              autoComplete="off"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value)}
            />
            <button
              type="button"
              onClick={() => setShowCode((value) => !value)}
              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-gray-400 hover:text-gray-600"
              aria-label={showCode ? "Hide access code" : "Show access code"}
            >
              {showCode ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          </div>
        </div>
        {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
        <Button
          type="submit"
          className="mt-6 h-12 w-full rounded-md border-0 bg-[#97ab96] text-base font-semibold text-white hover:bg-[#879c86]"
          disabled={busy || !accessCode.trim()}
        >
          {busy ? "Verifying…" : "Unlock Results"}
        </Button>

        <div className="mt-4 text-center">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#2f5d38] underline underline-offset-2"
            aria-expanded={forgotOpen}
            aria-controls="forgot-access-code"
            onClick={() => setForgotOpen((value) => !value)}
          >
            Forgot Access Code?
            {forgotOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>

        {forgotOpen && (
          <div id="forgot-access-code" className="mt-4 rounded-xl border border-[#DDE5E0] bg-[#F6F9F7] p-4">
            <p className="text-sm text-[#64706A]">
              Request another access code{documentTitle ? " for this document" : ""}. Hospital staff will be notified
              and will email the new code to the address below.
            </p>
            <div className="mt-3 space-y-1.5">
              <Label htmlFor="accessCodeDeliveryEmail" className="text-sm font-semibold text-gray-900">
                Send the new code to
              </Label>
              <Input
                id="accessCodeDeliveryEmail"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                className="h-11 rounded-md border-gray-200 bg-white text-[15px]"
                value={deliveryEmail}
                onChange={(e) => {
                  setEmailTouched(true);
                  setDeliveryEmail(e.target.value);
                }}
              />
              <p className="text-xs text-[#64706A]">
                You can use any email you can open — it does not have to be your profile email.
              </p>
              {emailTouched && deliveryEmail.trim() && !emailValid ? (
                <p className="text-xs text-red-600">Enter a valid email address.</p>
              ) : null}
            </div>
            {requestMessage && (
              <p className={`mt-3 text-sm font-medium ${requestSucceeded === false ? "text-red-600" : "text-[#2F7D4A]"}`}>
                {requestMessage}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              className="mt-3 h-11 w-full border-[#2F7D4A] text-[#2F7D4A]"
              disabled={requestBusy || !emailValid}
              onClick={() => onRequestAccessCode(deliveryEmail.trim())}
            >
              {requestBusy ? "Sending request…" : "Request another Code"}
            </Button>
          </div>
        )}

        <Button type="button" variant="ghost" className="mt-3 h-10 w-full text-[#64706A]" onClick={onClose}>
          Close and return to dashboard
        </Button>
      </form>
    </div>
  );
}
