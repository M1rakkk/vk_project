import { randomBytes } from "node:crypto"

export const ANSWER_KEY_BYTES = 24
export const ANSWER_KEY_LENGTH = 32
export const ANSWER_KEY_PATTERN = /^[A-Za-z0-9_-]{32}$/

export function generateAnswerKey(byteSource = randomBytes) {
  const bytes = byteSource(ANSWER_KEY_BYTES)

  if (!Buffer.isBuffer(bytes) || bytes.length !== ANSWER_KEY_BYTES) {
    throw new Error("Answer key byte source returned an invalid value")
  }

  return bytes.toString("base64url")
}

export function isSafeAnswerKey(value) {
  return typeof value === "string" && ANSWER_KEY_PATTERN.test(value)
}
