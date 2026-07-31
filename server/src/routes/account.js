import { Router } from "express"
import { requireUser } from "../middleware/auth.js"
import {
  listOrganizedGameHistory,
  listParticipatedGameHistory,
} from "../queries/account.js"

function serializeOrganizedGame(row) {
  return {
    roomCode: row.room_code,
    quizTitle: row.quiz_title,
    finishedAt: row.finished_at,
    totalQuestions: row.total_questions,
    playerCount: row.player_count,
    topScore: row.top_score,
  }
}

function serializeParticipatedGame(row) {
  return {
    roomCode: row.room_code,
    quizTitle: row.quiz_title,
    finishedAt: row.finished_at,
    score: row.score,
    totalQuestions: row.total_questions,
    place: row.place,
    isWinner: row.place === 1,
  }
}

export function createAccountRouter({ database }) {
  const router = Router()

  router.use(requireUser)

  router.get("/history", (request, response) => {
    if (Object.keys(request.query).length > 0) {
      response.status(400).json({
        error: "Этот запрос не принимает дополнительные параметры.",
        code: "UNEXPECTED_QUERY_PARAMETERS",
      })
      return
    }

    response.json({
      organizedGames: listOrganizedGameHistory(
        database,
        request.user.id,
      ).map(serializeOrganizedGame),
      participatedGames: listParticipatedGameHistory(
        database,
        request.user.id,
      ).map(serializeParticipatedGame),
    })
  })

  return router
}
