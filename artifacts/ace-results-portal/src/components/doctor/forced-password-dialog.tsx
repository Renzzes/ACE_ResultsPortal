import { useState, type FormEvent } from "react";
import { readSessionPublicId } from "@/lib/workflow-stability";
import { useAuth } from "@/lib/auth";
import { useChangePassword } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * A doctor who signed in with an emailed temporary password must set a new one
 * before the portal becomes usable. The server clears the flag on
 * /auth/change-password, so this dialog only reflects what the session reports.
 */
export function ForcedPasswordChangeDialog() {
  const { auth, setAuth } = useAuth();
  const changePassword = useChangePassword();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const required = auth.user?.mustChangePassword === true && Boolean(auth.token);
  if (!required) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New passwords do not match.");
      return;
    }
    changePassword.mutate(
      { data: { currentPassword, newPassword } },
      {
        onSuccess: () => {
          const sessionPublicId = readSessionPublicId(window.sessionStorage);
          if (auth.token && sessionPublicId) {
            setAuth({ ...auth.user, mustChangePassword: false }, auth.token, sessionPublicId);
          }
          setCurrentPassword("");
          setNewPassword("");
          setConfirmPassword("");
        },
        onError: (err: unknown) => {
          const message =
            err && typeof err === "object" && "message" in err
              ? String((err as { message?: string }).message)
              : "Could not change the password. Try again.";
          setError(message);
        },
      },
    );
  }

  const fieldClass = "bg-[hsl(var(--doc-card))] border-[hsl(var(--doc-border))]";

  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent
        className="doctor-shell max-w-md bg-[hsl(var(--doc-card))] text-[hsl(var(--doc-text))] border-[hsl(var(--doc-border))] sm:rounded-2xl [&>button]:hidden"
      >
        <DialogHeader>
          <DialogTitle className="text-[hsl(var(--doc-text))]">Set a new password</DialogTitle>
          <DialogDescription className="doc-muted">
            You signed in with a temporary password. Choose a new one to continue — minimum 8
            characters.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-[hsl(var(--doc-text))]" htmlFor="temp-password">
              Temporary password
            </label>
            <PasswordInput
              id="temp-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
              autoFocus
              className={fieldClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-[hsl(var(--doc-text))]" htmlFor="new-password">
              New password
            </label>
            <PasswordInput
              id="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
              minLength={8}
              className={fieldClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-[hsl(var(--doc-text))]" htmlFor="confirm-password">
              Confirm new password
            </label>
            <PasswordInput
              id="confirm-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              className={fieldClass}
            />
          </div>
          {error ? <p className="text-sm text-[hsl(var(--doc-maroon))]">{error}</p> : null}
          <Button
            type="submit"
            disabled={changePassword.isPending}
            className="w-full bg-[hsl(var(--doc-green))] hover:bg-[hsl(var(--doc-green-bright))] text-white"
          >
            {changePassword.isPending ? "Saving…" : "Change password"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
