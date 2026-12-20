import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

function getKey(): Buffer {
  const base64Key = process.env.CONNECTION_TOKEN_KEY;
  if (!base64Key) throw new Error("Missing required env var: CONNECTION_TOKEN_KEY");
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) {
    throw new Error("CONNECTION_TOKEN_KEY must decode to 32 bytes (base64 of an AES-256 key)");
  }
  return key;
}

// Encrypts a connector token before storage (CLAUDE.md: encrypt connector tokens
// before storing them; never return them from the API or log them).
export function encryptToken(plaintext: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
}

export function decryptToken(encoded: string): string {
  const raw = Buffer.from(encoded, "base64");
  const iv = raw.subarray(0, IV_LENGTH);
  const authTag = raw.subarray(IV_LENGTH, IV_LENGTH + 16);
  const ciphertext = raw.subarray(IV_LENGTH + 16);
  const decipher = createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
