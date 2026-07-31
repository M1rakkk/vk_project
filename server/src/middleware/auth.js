import {
  clearSessionCookie,
  findUserBySession,
  getSessionToken,
} from "../auth/sessions.js"

export function createAuthMiddleware({ database, isProduction }) {
  return (request, response, next) => {
    const token = getSessionToken(request)
    const user = findUserBySession(database, token)

    request.user = user
    request.sessionToken = token

    if (token && !user) {
      clearSessionCookie(response, isProduction)
    }

    next()
  }
}

export function requireUser(request, response, next) {
  if (!request.user) {
    response.status(401).json({ error: "Требуется войти в аккаунт." })
    return
  }

  next()
}

export function requireOrganizer(request, response, next) {
  if (request.user?.role !== "organizer") {
    response.status(403).json({ error: "Только организатор может управлять квизами." })
    return
  }

  next()
}

export function requireParticipant(request, response, next) {
  if (request.user?.role !== "participant") {
    response.status(403).json({
      error: "Только участник может подключаться к комнате.",
    })
    return
  }

  next()
}
