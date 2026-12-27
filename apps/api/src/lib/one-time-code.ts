import { createHash, randomInt, timingSafeEqual } from "node:crypto";

const CODE_LENGTH = 6;
// No 0/O/1/I: easy to misread when a user copies it into a chat message.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_TTL_MS = 15 * 60 * 1000;

export function generateOneTimeCode(): { code: string; expiresAt: string } {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return { code, expiresAt: new Date(Date.now() + CODE_TTL_MS).toISOString() };
}

// Codes are stored hashed, never in plaintext, since the webhook handler only
// needs to check equality against a message's text.
export function hashOneTimeCode(code: string): string {
  return createHash("sha256").update(code.trim().toUpperCase()).digest("hex");
}

// A user may send the code with other words around it ("mã: ABC234", or a
// tag the connector couldn't strip, like a WhatsApp linked-id mention). Look
// at only the first few code-shaped words, so one message can't try many codes.
const MAX_CODE_CANDIDATES = 3;

export function codeCandidates(text: string): string[] {
  return text
    .split(/\s+/)
    .map((word) => word.replace(/^[^0-9A-Za-z]+|[^0-9A-Za-z]+$/g, ""))
    .filter((word) => word.length === CODE_LENGTH && /^[0-9A-Za-z]+$/.test(word))
    .slice(0, MAX_CODE_CANDIDATES);
}

export function matchesOneTimeCode(hash: string | null, expiresAt: string | null, text: string): boolean {
  if (!hash || isCodeExpired(expiresAt)) return false;
  return codeCandidates(text).some((word) => safeEqual(hash, hashOneTimeCode(word)));
}

export function isCodeExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return true;
  return new Date(expiresAt).getTime() < Date.now();
}

// Constant-time string equality, for comparing secrets/hashes where either
// side is attacker-controlled input.
export function safeEqual(a: string | null, b: string): boolean {
  if (a === null) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
