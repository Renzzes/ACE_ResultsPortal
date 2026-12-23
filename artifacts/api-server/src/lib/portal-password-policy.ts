export const PORTAL_PASSWORD_REQUIREMENTS_MSG = "Password is required.";

export function isValidPortalPassword(password: string): boolean {
  return typeof password === "string" && password.length >= 1 && password.length <= 128;
}
