import { findUserBySession } from "../auth/sessions.js"
import {
  countGameQuestions,
  findGameQuestion,
  findGameWithProgressByRoom,
} from "../queries/games.js"
import {
  countGameQuestionWindows,
  countStoredAnswerScores,
  insertGameAnswerScore,
  insertGameResult,
  listGameAnswersForScoring,
  listGamePlayersForResults,
  listGameSnapshotForScoring,
  listStoredGameResults,
  markGameFinished,
} from "../queries/results.js"
import { findRoomByCode } from "../queries/rooms.js"
import {
  clockDate,
  normalizedTimestamp,
  resolveGameAccess,
  timestampMilliseconds,
  validateSnapshotQuestion,
} from "./game-state.js"
import {
  isValidRoomCode,
  normalizeRoomCode,
} from "../rooms/code.js"

function sameNumberSet(left, right) {
  if (left.size !== right.size) {
    return false
  }

  return [...left].every((value) => right.has(value))
}

function scoreAnswer(answer, question) {
  const optionIds = new Set(answer.optionIds)
  const availableIds = new Set(question.options.map((option) => option.id))
  const correctIds = new Set(
    question.options
      .filter((option) => option.is_correct === 1)
      .map((option) => option.id),
  )

  if (
    optionIds.size !== answer.optionIds.length ||
    answer.optionIds.some((optionId) => !availableIds.has(optionId)) ||
    (question.answer_type === "single" && optionIds.size !== 1) ||
    (question.answer_type === "multiple" && optionIds.size < 1)
  ) {
    return null
  }

  return sameNumberSet(optionIds, correctIds) ? 1 : 0
}

function placeForScore(scores, score) {
  return 1 + scores.filter((otherScore) => otherScore > score).length
}

function serializeResults({ database, game, role, userId }) {
  const players = listGamePlayersForResults(database, game.id)
  const rows = listStoredGameResults(database, game.id)
  const answers = listGameAnswersForScoring(database, game.id)
  const scoredAnswers = countStoredAnswerScores(database, game.id)
  const finishedAt = normalizedTimestamp(game.finished_at)

  if (
    !finishedAt ||
    rows.length !== players.length ||
    scoredAnswers !== answers.length
  ) {
    return { state: "invalid-results" }
  }

  const scores = rows.map((row) => row.score)

  if (
    rows.some(
      (row) =>
        !Number.isInteger(row.score) ||
        row.score < 0 ||
        !Number.isInteger(row.place) ||
        row.place !== placeForScore(scores, row.score),
    )
  ) {
    return { state: "invalid-results" }
  }

  const leaderboard = rows.map((row) => ({
    place: row.place,
    playerName: row.display_name,
    score: row.score,
    isWinner: row.place === 1,
    ...(role === "participant"
      ? { isSelf: row.user_id === userId }
      : {}),
  }))
  const currentPlayerResult =
    role === "participant"
      ? leaderboard.find((row) => row.isSelf) ?? null
      : null

  if (role === "participant" && !currentPlayerResult) {
    return { state: "invalid-results" }
  }

  return {
    payload: {
      status: "finished",
      finishedAt,
      totalQuestions: countGameQuestions(database, game.id),
      leaderboard,
      currentPlayerResult,
    },
    state: "ready",
  }
}

export function getGameResults({ database, room, user }) {
  const access = resolveGameAccess(database, room, user)

  if (!access.allowed || room.status !== "in_progress") {
    return { state: "not-found" }
  }

  const game =
    access.game ?? findGameWithProgressByRoom(database, room.id)

  if (!game || game.progress_game_id === null) {
    return { state: "game-not-found" }
  }

  if (game.status !== "finished") {
    return { state: "not-ready" }
  }

  return serializeResults({
    database,
    game,
    role: access.role,
    userId: user.id,
  })
}

export function finishGame({
  clock,
  code,
  database,
  expectedVersion,
  sessionToken,
  writeAnswerScore = insertGameAnswerScore,
  writeResult = insertGameResult,
}) {
  const normalizedCode = normalizeRoomCode(code)

  if (!isValidRoomCode(normalizedCode)) {
    return { state: "invalid-code" }
  }

  const finish = database.transaction(() => {
    const user = findUserBySession(database, sessionToken)

    if (!user) {
      return { state: "unauthorized" }
    }

    const room = findRoomByCode(database, normalizedCode)

    if (!room) {
      return { state: "not-found" }
    }

    const access = resolveGameAccess(database, room, user)

    if (!access.allowed) {
      return { state: "not-found" }
    }

    if (access.role !== "organizer") {
      return { state: "forbidden" }
    }

    if (room.status !== "in_progress") {
      return { state: "not-in-progress" }
    }

    const game =
      access.game ?? findGameWithProgressByRoom(database, room.id)

    if (!game || game.progress_game_id === null) {
      return { state: "game-not-found" }
    }

    if (expectedVersion !== game.progress_version) {
      return expectedVersion > game.progress_version
        ? { state: "version-ahead" }
        : { state: "stale" }
    }

    if (game.status === "finished") {
      const stored = serializeResults({
        database,
        game,
        role: "organizer",
        userId: user.id,
      })

      return stored.state === "ready"
        ? {
            changed: false,
            payload: stored.payload,
            room,
            state: "finished",
          }
        : stored
    }

    if (game.status !== "active") {
      return { state: "not-in-progress" }
    }

    const totalQuestions = countGameQuestions(database, game.id)
    const currentQuestion =
      game.current_game_question_id === null
        ? null
        : findGameQuestion(
            database,
            game.id,
            game.current_game_question_id,
          )
    const deadlineAt = normalizedTimestamp(game.question_deadline_at)
    const now = clockDate(clock)

    if (
      totalQuestions < 1 ||
      !currentQuestion ||
      currentQuestion.position !== totalQuestions ||
      game.progress_version !== totalQuestions ||
      !deadlineAt ||
      now.getTime() < timestampMilliseconds(deadlineAt)
    ) {
      return { state: "not-ready" }
    }

    const questions = listGameSnapshotForScoring(database, game.id)

    if (
      questions.length !== totalQuestions ||
      countGameQuestionWindows(database, game.id) !== totalQuestions ||
      questions.some(
        (question, index) =>
          !validateSnapshotQuestion(
            question,
            question.options,
            index + 1,
          ),
      )
    ) {
      return { state: "invalid-snapshot" }
    }

    const players = listGamePlayersForResults(database, game.id)
    const answers = listGameAnswersForScoring(database, game.id)
    const playersById = new Map(players.map((player) => [player.id, player]))
    const questionsById = new Map(
      questions.map((question) => [question.id, question]),
    )
    const playerScores = new Map(players.map((player) => [player.id, 0]))

    if (
      countStoredAnswerScores(database, game.id) !== 0 ||
      listStoredGameResults(database, game.id).length !== 0
    ) {
      return { state: "invalid-results" }
    }

    for (const answer of answers) {
      const question = questionsById.get(answer.game_question_id)

      if (!playersById.has(answer.player_id) || !question) {
        return { state: "invalid-snapshot" }
      }

      const points = scoreAnswer(answer, question)

      if (points === null) {
        return { state: "invalid-snapshot" }
      }

      writeAnswerScore(database, {
        answerId: answer.id,
        gameId: game.id,
        gameQuestionId: answer.game_question_id,
        playerId: answer.player_id,
        points,
      })
      playerScores.set(
        answer.player_id,
        playerScores.get(answer.player_id) + points,
      )
    }

    const scores = [...playerScores.values()]

    for (const player of players) {
      const score = playerScores.get(player.id)

      writeResult(database, {
        gameId: game.id,
        place: placeForScore(scores, score),
        playerId: player.id,
        score,
      })
    }

    const finishedAt = now.toISOString()

    if (!markGameFinished(database, game.id, finishedAt)) {
      throw new Error("Game finish transition failed")
    }

    const finishedGame = {
      ...game,
      finished_at: finishedAt,
      status: "finished",
    }
    const stored = serializeResults({
      database,
      game: finishedGame,
      role: "organizer",
      userId: user.id,
    })

    if (stored.state !== "ready") {
      throw new Error("Finished game results are inconsistent")
    }

    return {
      changed: true,
      payload: stored.payload,
      room,
      state: "finished",
    }
  })

  return finish.immediate()
}
