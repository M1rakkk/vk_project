import { Server } from "socket.io"
import {
  findUserBySession,
  getSessionToken,
} from "./auth/sessions.js"
import { findRoomByCode } from "./queries/rooms.js"
import {
  isValidRoomCode,
  normalizeRoomCode,
} from "./rooms/code.js"
import { canViewLobby } from "./services/rooms.js"
import { canViewGame } from "./services/game-state.js"

const SOCKET_ERRORS = {
  invalidCode: {
    code: "INVALID_ROOM_CODE",
    message: "Введите корректный шестизначный код комнаты.",
  },
  roomNotFound: {
    code: "ROOM_NOT_FOUND",
    message: "Комната не найдена.",
  },
  unauthorized: {
    code: "UNAUTHORIZED",
    message: "Требуется войти в аккаунт.",
  },
}

function acknowledge(acknowledgement, payload) {
  if (typeof acknowledgement === "function") {
    acknowledgement(payload)
  }
}

export function attachSocketServer({
  clientOrigin,
  database,
  httpServer,
  lobbyNotifier,
}) {
  const io = new Server(httpServer, {
    cors: {
      origin: clientOrigin,
      credentials: true,
    },
  })

  lobbyNotifier.attach(io)

  io.use((socket, next) => {
    const token = getSessionToken(socket.request)
    const user = findUserBySession(database, token)

    if (!user) {
      const error = new Error(SOCKET_ERRORS.unauthorized.code)
      error.data = SOCKET_ERRORS.unauthorized
      next(error)
      return
    }

    socket.data.userId = user.id
    socket.data.role = user.role
    next()
  })

  io.on("connection", (socket) => {
    socket.on("lobby:subscribe", (payload, acknowledgement) => {
      const code = normalizeRoomCode(payload?.code)

      if (!isValidRoomCode(code)) {
        acknowledge(acknowledgement, {
          ok: false,
          error: SOCKET_ERRORS.invalidCode,
        })
        return
      }

      const currentUser = findUserBySession(
        database,
        getSessionToken(socket.request),
      )

      if (!currentUser) {
        acknowledge(acknowledgement, {
          ok: false,
          error: SOCKET_ERRORS.unauthorized,
        })
        socket.disconnect(true)
        return
      }

      socket.data.userId = currentUser.id
      socket.data.role = currentUser.role

      const room = findRoomByCode(database, code)
      const user = {
        id: currentUser.id,
        role: currentUser.role,
      }

      if (!room || !canViewLobby({ database, room, user })) {
        acknowledge(acknowledgement, {
          ok: false,
          error: SOCKET_ERRORS.roomNotFound,
        })
        return
      }

      lobbyNotifier.subscribe(socket, room)
      acknowledge(acknowledgement, {
        ok: true,
        code,
      })
    })

    socket.on("lobby:unsubscribe", (_payload, acknowledgement) => {
      lobbyNotifier.unsubscribe(socket)
      acknowledge(acknowledgement, { ok: true })
    })

    socket.on("game:subscribe", (payload, acknowledgement) => {
      const code = normalizeRoomCode(payload?.code)

      if (!isValidRoomCode(code)) {
        acknowledge(acknowledgement, {
          ok: false,
          error: SOCKET_ERRORS.invalidCode,
        })
        return
      }

      const currentUser = findUserBySession(
        database,
        getSessionToken(socket.request),
      )

      if (!currentUser) {
        acknowledge(acknowledgement, {
          ok: false,
          error: SOCKET_ERRORS.unauthorized,
        })
        socket.disconnect(true)
        return
      }

      socket.data.userId = currentUser.id
      socket.data.role = currentUser.role

      const room = findRoomByCode(database, code)
      const user = {
        id: currentUser.id,
        role: currentUser.role,
      }

      if (!room || !canViewGame({ database, room, user })) {
        acknowledge(acknowledgement, {
          ok: false,
          error: SOCKET_ERRORS.roomNotFound,
        })
        return
      }

      lobbyNotifier.subscribeGame(socket, room)
      acknowledge(acknowledgement, {
        ok: true,
        code,
      })
    })

    socket.on("game:unsubscribe", (_payload, acknowledgement) => {
      lobbyNotifier.unsubscribeGame(socket)
      acknowledge(acknowledgement, { ok: true })
    })
  })

  return io
}

export async function closeSocketServer(io, lobbyNotifier) {
  lobbyNotifier.detach()

  await new Promise((resolve) => {
    io.close(resolve)
  })
}
