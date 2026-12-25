export const PORTAL_MIN_PASSWORD_LEN = 8;
export const PORTAL_MAX_PASSWORD_LEN = 128;

export const PORTAL_PASSWORD_REQUIREMENTS_MSG =
  `Password must be at least ${PORTAL_MIN_PASSWORD_LEN} characters.`;

/**
 * Length only, on every account type: no complexity rules, so a passphrase with spaces and symbols is
 * accepted exactly as typed. Enforced where a password is set (registration, recovery, admin reset,
 * change password), never at sign-in, so accounts created under the earlier rule can still log in.
 */
export function isValidPortalPassword(password: string): boolean {
  return (
    typeof password === "string" &&
    password.length >= PORTAL_MIN_PASSWORD_LEN &&
    password.length <= PORTAL_MAX_PASSWORD_LEN
  );
}
