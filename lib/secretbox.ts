/**
 * Encryption at rest for third-party credentials we must be able to use
 * again (unlike Prelaunch keys, which are only ever compared and so are
 * stored as hashes). First user: the Vercel integration's per-installation
 * access token and its protection bypass secrets (lib/vercel/store.ts).
 *
 * AES-256-GCM with a random 12-byte IV per value. The key comes from
 * PRELAUNCH_SECRETS_KEY: 32 bytes, as 64 hex characters or base64. Format:
 * "v1.<iv b64url>.<tag b64url>.<ciphertext b64url>".
 *
 * Fails closed: with no valid key, sealing throws, so a token is never
 * written in plaintext, and opening throws, so callers treat it as missing.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function key(env: Record<string, string | undefined> = process.env): Buffer | null {
  const raw = env.PRELAUNCH_SECRETS_KEY?.trim();
  if (!raw) return null;
  const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  return buf.length === 32 ? buf : null;
}

export function secretsKeyConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return key(env) !== null;
}

export function seal(plaintext: string): string {
  const k = key();
  if (!k) throw new Error("PRELAUNCH_SECRETS_KEY is not set (32 bytes, hex or base64)");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function open(sealed: string): string {
  const k = key();
  if (!k) throw new Error("PRELAUNCH_SECRETS_KEY is not set (32 bytes, hex or base64)");
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("unrecognised sealed value");
  const [, iv, tag, ct] = parts;
  const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
