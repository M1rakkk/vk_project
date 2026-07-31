import { randomBytes } from "node:crypto"

export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
export const ROOM_CODE_LENGTH = 6
export const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/

export function normalizeRoomCode(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : ""
}

export function isValidRoomCode(value) {
  return ROOM_CODE_PATTERN.test(value)
}

export function generateRoomCode(byteSource = randomBytes) {
  const bytes = byteSource(ROOM_CODE_LENGTH)

  if (!bytes || bytes.length < ROOM_CODE_LENGTH) {
    throw new Error("Room code byte source returned too few bytes")
  }

  let code = ""

  for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
    code += ROOM_CODE_ALPHABET[bytes[index] & 31]
  }

  return code
}
