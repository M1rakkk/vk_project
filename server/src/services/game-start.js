import {
  createGame,
  createGamePlayers,
  createGameSnapshot,
  findGameByRoom,
} from "../queries/games.js"
import { listQuestionRecordsForReadiness } from "../queries/questions.js"
import { findQuizRecordByOwner } from "../queries/quizzes.js"
import {
  findRoomById,
  listActiveRoomParticipants,
  markRoomStarted,
} from "../queries/rooms.js"
import { checkQuizReadiness } from "./quiz-readiness.js"

export function startLobby({
  database,
  imageStorage,
  ownerId,
  room,
  writeSnapshot = createGameSnapshot,
}) {
  const start = database.transaction(() => {
    const currentRoom = findRoomById(database, room.id)

    if (!currentRoom || currentRoom.owner_id !== ownerId) {
      return { state: "not-found" }
    }

    if (currentRoom.status === "in_progress") {
      const game = findGameByRoom(database, currentRoom.id)

      if (!game) {
        throw new Error("Started room has no game")
      }

      return {
        changed: false,
        game,
        room: currentRoom,
        state: "started",
      }
    }

    if (currentRoom.status !== "lobby") {
      return { state: "not-startable" }
    }

    const quiz = findQuizRecordByOwner(
      database,
      currentRoom.quiz_id,
      ownerId,
    )

    if (!quiz) {
      return { state: "not-found" }
    }

    if (quiz.status !== "published") {
      return { state: "quiz-not-published" }
    }

    const readiness = checkQuizReadiness({
      database,
      ownerId,
      quizId: quiz.id,
      storage: imageStorage,
    })

    if (!readiness?.ready) {
      return { readiness, state: "quiz-not-ready" }
    }

    const participants = listActiveRoomParticipants(
      database,
      currentRoom.id,
    )

    if (participants.length === 0) {
      return { state: "no-participants" }
    }

    if (findGameByRoom(database, currentRoom.id)) {
      throw new Error("Lobby already has a game")
    }

    const game = createGame(database, {
      organizerId: ownerId,
      quiz,
      room: currentRoom,
    })
    const questions = listQuestionRecordsForReadiness(database, quiz.id)

    writeSnapshot(database, game.id, questions)
    createGamePlayers(database, game.id, participants)

    const startedRoom = markRoomStarted(database, currentRoom.id)

    if (!startedRoom) {
      throw new Error("Room start transition failed")
    }

    return {
      changed: true,
      game,
      room: startedRoom,
      state: "started",
    }
  })

  return start.immediate()
}
