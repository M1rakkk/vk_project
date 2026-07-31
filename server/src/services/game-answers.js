import { isSafeAnswerKey } from "../answers/keys.js"
import {
  findGameAnswer,
  insertGameAnswer,
  insertGameAnswerSelections,
  listGameAnswerSelections,
} from "../queries/answers.js"
import {
  findGamePlayer,
  findGameQuestion,
  findGameWithProgressByRoom,
  listGameQuestionOptions,
} from "../queries/games.js"
import {
  findRoomByCode,
  findRoomParticipant,
} from "../queries/rooms.js"
import {
  clockDate,
  normalizedTimestamp,
  timestampMilliseconds,
  validateSnapshotQuestion,
} from "./game-state.js"
import {
  isValidRoomCode,
  normalizeRoomCode,
} from "../rooms/code.js"

function sameKeySet(left, right) {
  if (left.length !== right.length) {
    return false
  }

  const expected = new Set(left)
  return right.every((key) => expected.has(key))
}

function validateInput(input) {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "answer_version") ||
    !Object.hasOwn(input, "option_keys") ||
    !Number.isInteger(input.answer_version) ||
    input.answer_version < 1 ||
    !Array.isArray(input.option_keys)
  ) {
    return null
  }

  if (
    input.option_keys.length > 6 ||
    input.option_keys.some((key) => !isSafeAnswerKey(key))
  ) {
    return null
  }

  return {
    answerVersion: input.answer_version,
    optionKeys: input.option_keys,
  }
}

function loadExistingAnswer(database, playerId, gameQuestionId) {
  const answer = findGameAnswer(database, playerId, gameQuestionId)

  if (!answer) {
    return null
  }

  return {
    answer,
    optionKeys: listGameAnswerSelections(database, answer.id).map(
      (selection) => selection.answer_key,
    ),
  }
}

export function submitGameAnswer({
  clock,
  code,
  database,
  input,
  user,
  writeSelections = insertGameAnswerSelections,
}) {
  const normalizedCode = normalizeRoomCode(code)

  if (!isValidRoomCode(normalizedCode)) {
    return { state: "invalid-code" }
  }

  const submit = database.transaction(() => {
    const room = findRoomByCode(database, normalizedCode)

    if (!room) {
      return { state: "not-found" }
    }

    if (user.role === "organizer") {
      return room.owner_id === user.id
        ? { state: "forbidden" }
        : { state: "not-found" }
    }

    if (user.role !== "participant") {
      return { state: "forbidden" }
    }

    if (room.status !== "in_progress") {
      const roomParticipant = findRoomParticipant(
        database,
        room.id,
        user.id,
      )

      return roomParticipant && roomParticipant.left_at === null
        ? { state: "not-in-progress" }
        : { state: "not-found" }
    }

    const game = findGameWithProgressByRoom(database, room.id)

    if (!game) {
      const roomParticipant = findRoomParticipant(
        database,
        room.id,
        user.id,
      )

      return roomParticipant && roomParticipant.left_at === null
        ? { state: "game-not-found" }
        : { state: "not-found" }
    }

    const player = findGamePlayer(database, game.id, user.id)

    if (!player) {
      return { state: "not-found" }
    }

    if (game.status === "finished") {
      return { state: "game-finished" }
    }

    if (game.status !== "active") {
      return { state: "not-in-progress" }
    }

    if (game.progress_game_id === null) {
      return { state: "game-not-found" }
    }

    if (game.current_game_question_id === null) {
      return { state: "question-not-open" }
    }

    const parsed = validateInput(input)

    if (!parsed) {
      return { state: "invalid-input" }
    }

    if (parsed.answerVersion !== game.progress_version) {
      return { state: "stale" }
    }

    const question = findGameQuestion(
      database,
      game.id,
      game.current_game_question_id,
    )
    const options = question
      ? listGameQuestionOptions(database, question.id)
      : []
    const openedAt = normalizedTimestamp(game.question_opened_at)
    const deadlineAt = normalizedTimestamp(game.question_deadline_at)

    if (
      !validateSnapshotQuestion(question, options, game.progress_version) ||
      !openedAt ||
      !deadlineAt ||
      timestampMilliseconds(deadlineAt) <= timestampMilliseconds(openedAt)
    ) {
      return { state: "invalid-snapshot" }
    }

    const uniqueKeys = new Set(parsed.optionKeys)
    const selectedOptions = []
    const optionsByKey = new Map(
      options.map((option) => [option.answer_key, option]),
    )

    if (
      uniqueKeys.size !== parsed.optionKeys.length ||
      parsed.optionKeys.length === 0 ||
      parsed.optionKeys.length > options.length
    ) {
      return { state: "invalid-options" }
    }

    for (const key of parsed.optionKeys) {
      const option = optionsByKey.get(key)

      if (!option || !isSafeAnswerKey(option.answer_key)) {
        return { state: "invalid-options" }
      }

      selectedOptions.push(option)
    }

    if (
      (question.answer_type === "single" &&
        selectedOptions.length !== 1) ||
      (question.answer_type === "multiple" &&
        selectedOptions.length < 1)
    ) {
      return { state: "invalid-options" }
    }

    const existing = loadExistingAnswer(
      database,
      player.id,
      question.id,
    )

    if (existing) {
      return sameKeySet(existing.optionKeys, parsed.optionKeys)
        ? {
            answer: existing.answer,
            created: false,
            state: "accepted",
          }
        : { state: "already-submitted" }
    }

    const now = clockDate(clock)

    if (now.getTime() >= timestampMilliseconds(deadlineAt)) {
      return { state: "window-closed" }
    }

    const submittedAt = now.toISOString()
    const answerId = insertGameAnswer(database, {
      gameId: game.id,
      gameQuestionId: question.id,
      playerId: player.id,
      submittedAt,
    })

    writeSelections(
      database,
      answerId,
      question.id,
      selectedOptions,
    )

    return {
      answer: {
        id: answerId,
        submitted_at: submittedAt,
      },
      created: true,
      state: "accepted",
    }
  })

  return submit.immediate()
}
