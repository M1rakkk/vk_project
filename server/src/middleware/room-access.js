import {
  isValidRoomCode,
  normalizeRoomCode,
} from "../rooms/code.js"
import { findRoomByCode } from "../queries/rooms.js"

export function roomNotFound(response) {
  response.status(404).json({
    error: "Комната не найдена.",
    code: "ROOM_NOT_FOUND",
  })
}

export function createRoomCodeMiddleware({ database }) {
  return (request, response, next) => {
    const code = normalizeRoomCode(request.params.code)

    if (!isValidRoomCode(code)) {
      response.status(400).json({
        error: "Введите корректный шестизначный код комнаты.",
        code: "INVALID_ROOM_CODE",
      })
      return
    }

    const room = findRoomByCode(database, code)

    if (!room) {
      roomNotFound(response)
      return
    }

    request.room = room
    request.roomCode = code
    next()
  }
}
