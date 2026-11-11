import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getJwtSecret } from "./auth";

/**
 * AES-256-GCM at rest. Layout: 12-byte IV, 16-byte tag, ciphertext.
 * Each purpose derives its own key from JWT_SECRET, so a key for one kind of data never
 * opens another. Rotating JWT_SECRET makes everything sealed before the rotation unreadable.
 */
export type SealPurpose = "result-access-code" | "identity-capture" | "identity-document";

const IV_BYTES = 12;
const TAG_BYTES = 16;

function keyFor(purpose: SealPurpose): Buffer {
  return createHash("sha256").update(`${purpose}:${getJwtSecret()}`, "utf8").digest();
}

export function sealBytes(purpose: SealPurpose, plaintext: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyFor(purpose), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export function openSealedBytes(purpose: SealPurpose, sealed: Buffer): Buffer | null {
  if (sealed.length < IV_BYTES + TAG_BYTES + 1) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyFor(purpose), sealed.subarray(0, IV_BYTES));
    decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}
