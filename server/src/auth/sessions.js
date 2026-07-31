import { createHash, randomBytes } from "node:crypto"

export const SESSION_COOKIE_NAME = "quizwave_session"
export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex")
}

function parseCookies(cookieHeader = "") {
  return cookieHeader.split(";").reduce((cookies, part) => {
    const separatorIndex = part.indexOf("=")

    if (separatorIndex === -1) {
      return cookies
    }

    const key = part.slice(0, separatorIndex).trim()
    const value = part.slice(separatorIndex + 1).trim()

    if (!key) {
      return cookies
    }

    try {
      cookies[key] = decodeURIComponent(value)
    } catch {
      cookies[key] = value
    }

    return cookies
  }, {})
}

export function getSessionToken(request) {
  return parseCookies(request.headers.cookie)[SESSION_COOKIE_NAME] || null
}

export function createSession(database, userId) {
  const token = randomBytes(32).toString("base64url")
  const tokenHash = hashToken(token)
  const now = new Date()
  const expiresAt = new Date(now.getTime() + SESSION_DURATION_MS)

  const saveSession = database.transaction(() => {
    database.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now.toISOString())
    database
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, expires_at)
         VALUES (?, ?, ?)`,
      )
      .run(tokenHash, userId, expiresAt.toISOString())
  })

  saveSession()

  return {
    token,
    expiresAt,
  }
}

export function findUserBySession(database, token) {
  if (!token) {
    return null
  }

  const now = new Date().toISOString()

  return (
    database
      .prepare(
        `SELECT u.id, u.name, u.email, u.role
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(hashToken(token), now) || null
  )
}

export function deleteSession(database, token) {
  if (!token) {
    return
  }

  database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token))
}

function cookieOptions(isProduction) {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    path: "/",
  }
}

export function setSessionCookie(response, token, isProduction) {
  response.cookie(SESSION_COOKIE_NAME, token, {
    ...cookieOptions(isProduction),
    maxAge: SESSION_DURATION_MS,
  })
}

export function clearSessionCookie(response, isProduction) {
  response.clearCookie(SESSION_COOKIE_NAME, cookieOptions(isProduction))
}
