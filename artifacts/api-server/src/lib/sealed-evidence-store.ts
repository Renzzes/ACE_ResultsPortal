import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findRepoRoot, getStorageRoot, loadRootEnv } from "@workspace/db";
import { openSealedBytes, sealBytes, type SealPurpose } from "./sealed-bytes";

/**
 * Encrypted evidence files (identity captures, ID documents). Each store has its own root,
 * which must not be, or sit inside, the medical-results root. Files are named by random hex
 * only; the uploaded name is never kept. Nothing here is served statically.
 */

export class EvidenceStoreUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceStoreUnavailableError";
  }
}

export interface StoredEvidence {
  fileKey: string;
  sha256: string;
  sizeBytes: number;
}

function sameOrInside(child: string, parent: string): boolean {
  const norm = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

export function createSealedEvidenceStore(options: {
  purpose: SealPurpose;
  rootEnvKey: string;
  defaultRelativeRoot: string;
  prefix: string;
}) {
  const keyPattern = new RegExp(`^${options.prefix}/\\d{4}/\\d{2}/[0-9a-f]{32}\\.sealed$`);

  function root(): string {
    loadRootEnv();
    const configured = process.env[options.rootEnvKey]?.trim();
    const resolved = configured
      ? path.resolve(findRepoRoot(), configured)
      : path.resolve(findRepoRoot(), options.defaultRelativeRoot);
    const resultsRoot = getStorageRoot();
    if (sameOrInside(resolved, resultsRoot) || sameOrInside(resultsRoot, resolved)) {
      throw new EvidenceStoreUnavailableError(
        `${options.rootEnvKey} must be outside RESULT_STORAGE_ROOT and must not contain it.`,
      );
    }
    return resolved;
  }

  function pathFor(fileKey: string): string {
    if (!keyPattern.test(fileKey)) throw new EvidenceStoreUnavailableError("Invalid evidence file key.");
    return path.join(root(), ...fileKey.split("/"));
  }

  function store(plaintext: Buffer, now = new Date()): StoredEvidence {
    const month = String(now.getUTCMonth() + 1).padStart(2, "0");
    const fileKey = `${options.prefix}/${now.getUTCFullYear()}/${month}/${randomBytes(16).toString("hex")}.sealed`;
    const target = pathFor(fileKey);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, sealBytes(options.purpose, plaintext), { flag: "wx" });
    return {
      fileKey,
      sha256: createHash("sha256").update(plaintext).digest("hex"),
      sizeBytes: plaintext.length,
    };
  }

  function read(fileKey: string): Buffer | null {
    const target = pathFor(fileKey);
    if (!fs.existsSync(target)) return null;
    return openSealedBytes(options.purpose, fs.readFileSync(target));
  }

  function remove(fileKey: string): void {
    const target = pathFor(fileKey);
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }

  return { root, pathFor, store, read, remove };
}

export type SealedEvidenceStore = ReturnType<typeof createSealedEvidenceStore>;

/** JPEG or PNG by magic bytes; anything else is rejected regardless of what the client said. */
export function imageTypeFromMagic(bytes: Buffer): "jpeg" | "png" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "png";
  }
  return null;
}

/** Headers for an evidence image shown only inside a reviewer's <img>. */
export const EVIDENCE_IMAGE_HEADERS: Record<string, string> = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Content-Disposition": "inline",
  "Cross-Origin-Resource-Policy": "same-origin",
};
