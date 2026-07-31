import { findQuizRecordByOwner } from "../queries/quizzes.js"
import {
  cancelRoom as cancelRoomRecord,
  findActiveRoomByQuiz,
  findLobbyByQuiz,
  findRoomById,
  findRoomParticipant,
  insertRoom,
  joinRoomParticipant,
  leaveRoomParticipant,
  listActiveRoomParticipants,
} from "../queries/rooms.js"
import { generateRoomCode, isValidRoomCode } from "../rooms/code.js"
import { checkQuizReadiness } from "./quiz-readiness.js"

const ROOM_CODE_ATTEMPTS = 12

function isConstraintError(error) {
  return (
    error?.code === "SQLITE_CONSTRAINT_UNIQUE" ||
    error?.code === "SQLITE_CONSTRAINT_PRIMARYKEY"
  )
}

export function serializeRoom(database, room, viewer) {
  const participants = listActiveRoomParticipants(database, room.id)

  return {
    room: {
      code: room.code,
      status: room.status,
      quiz: {
        title: room.quiz_title,
      },
      createdAt: room.created_at,
      startedAt: room.started_at,
      cancelledAt: room.cancelled_at,
      participantsCount: participants.length,
      participants: participants.map((participant) => ({
        id: participant.id,
        displayName: participant.display_name,
        joinedAt: participant.joined_at,
        isSelf:
          viewer.role === "participant" &&
          participant.user_id === viewer.userId,
      })),
    },
    viewer: {
      role: viewer.role,
    },
  }
}

export function createLobby({
  database,
  generateCode = generateRoomCode,
  imageStorage,
  ownerId,
  quizId,
}) {
  const create = database.transaction(() => {
    const quiz = findQuizRecordByOwner(database, quizId, ownerId)

    if (!quiz) {
      return { state: "not-found" }
    }

    if (quiz.status !== "published") {
      return { state: "quiz-not-published" }
    }

    const readiness = checkQuizReadiness({
      database,
      ownerId,
      quizId,
      storage: imageStorage,
    })

    if (!readiness?.ready) {
      return { state: "quiz-not-ready", readiness }
    }

    const activeRoom = findActiveRoomByQuiz(database, quizId)

    if (activeRoom?.status === "lobby") {
      return { state: "existing", room: activeRoom }
    }

    if (activeRoom) {
      return { state: "active-room", room: activeRoom }
    }

    for (let attempt = 0; attempt < ROOM_CODE_ATTEMPTS; attempt += 1) {
      const code = generateCode()

      if (!isValidRoomCode(code)) {
        continue
      }

      try {
        return {
          state: "created",
          room: insertRoom(database, quizId, code),
        }
      } catch (error) {
        if (!isConstraintError(error)) {
          throw error
        }

        const concurrentLobby = findLobbyByQuiz(database, quizId)

        if (concurrentLobby) {
          return { state: "existing", room: concurrentLobby }
        }

        if (findActiveRoomByQuiz(database, quizId)) {
          return { state: "active-room" }
        }
      }
    }

    return { state: "code-exhausted" }
  })

  return create.immediate()
}

export function joinLobby({ database, room, userId }) {
  const join = database.transaction(() => {
    const currentRoom = findRoomById(database, room.id)

    if (!currentRoom || currentRoom.status !== "lobby") {
      return { state: "not-joinable" }
    }

    const existingParticipant = findRoomParticipant(
      database,
      currentRoom.id,
      userId,
    )
    const changed =
      !existingParticipant || existingParticipant.left_at !== null

    joinRoomParticipant(database, currentRoom.id, userId)
    return { changed, state: "joined", room: currentRoom }
  })

  return join.immediate()
}

export function canViewLobby({ database, room, user }) {
  if (user.role === "organizer") {
    return room.owner_id === user.id
  }

  if (user.role !== "participant") {
    return false
  }

  const participant = findRoomParticipant(database, room.id, user.id)
  return Boolean(participant && participant.left_at === null)
}

export function getLobbyForViewer({ database, room, user }) {
  if (!canViewLobby({ database, room, user })) {
    return null
  }

  return serializeRoom(database, room, {
    role: user.role,
    userId: user.id,
  })
}

export function leaveLobby({ database, room, userId }) {
  const leave = database.transaction(() => {
    const currentRoom = findRoomById(database, room.id)
    const participant = currentRoom
      ? findRoomParticipant(database, currentRoom.id, userId)
      : null

    if (!participant) {
      return { state: "not-member" }
    }

    if (participant.left_at !== null) {
      return { state: "already-left" }
    }

    if (currentRoom.status !== "lobby") {
      return { state: "not-in-lobby" }
    }

    leaveRoomParticipant(database, currentRoom.id, userId)
    return { room: currentRoom, state: "left" }
  })

  return leave.immediate()
}

export function cancelLobby({ database, room, ownerId }) {
  const cancel = database.transaction(() => {
    const currentRoom = findRoomById(database, room.id)

    if (!currentRoom || currentRoom.owner_id !== ownerId) {
      return { state: "not-found" }
    }

    if (currentRoom.status !== "lobby") {
      return { state: "not-in-lobby" }
    }

    return {
      state: "cancelled",
      room: cancelRoomRecord(database, currentRoom.id),
    }
  })

  return cancel.immediate()
}
