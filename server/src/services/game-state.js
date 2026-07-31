import {
  advanceCurrentGameQuestion,
  countGameQuestions,
  findFirstGameQuestion,
  findGamePlayer,
  findGameQuestion,
  findGameQuestionByPosition,
  findGameWithProgressByRoom,
  listGameQuestionOptions,
  setCurrentGameQuestion,
} from "../queries/games.js"
import {
  findGameAnswer,
  listGameAnswerSelections,
} from "../queries/answers.js"
import { isSafeAnswerKey } from "../answers/keys.js"
import { findRoomById } from "../queries/rooms.js"
import { isSafeQuestionImageFilename } from "../storage/question-images.js"
import { MAX_QUESTION_IMAGE_SIZE } from "../validation/question-images.js"

const IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
])
const MINIMUM_DURATION_SECONDS = 5
const MAXIMUM_DURATION_SECONDS = 300

export function clockDate(clock) {
  const value =
    typeof clock === "function"
      ? clock()
      : clock && typeof clock.now === "function"
        ? clock.now()
        : new Date()
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)

  if (Number.isNaN(date.getTime())) {
    throw new Error("Clock returned an invalid date")
  }

  return date
}

export function timestampMilliseconds(value) {
  if (typeof value !== "string" || value.length === 0) {
    return Number.NaN
  }

  const normalized =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
      ? `${value.replace(" ", "T")}Z`
      : value

  return Date.parse(normalized)
}

export function normalizedTimestamp(value) {
  const milliseconds = timestampMilliseconds(value)
  return Number.isFinite(milliseconds)
    ? new Date(milliseconds).toISOString()
    : null
}

function createQuestionWindow(durationSeconds, clock) {
  const opened = clockDate(clock)
  const deadline = new Date(
    opened.getTime() + durationSeconds * 1000,
  )

  return {
    deadlineAt: deadline.toISOString(),
    openedAt: opened.toISOString(),
  }
}

function hasValidDuration(value) {
  return (
    Number.isInteger(value) &&
    value >= MINIMUM_DURATION_SECONDS &&
    value <= MAXIMUM_DURATION_SECONDS
  )
}

function hasValidImageMetadata(question) {
  const values = [
    question.image_filename,
    question.image_mime_type,
    question.image_size_bytes,
  ]
  const empty = values.every((value) => value === null)

  if (empty) {
    return true
  }

  return (
    isSafeQuestionImageFilename(question.image_filename) &&
    IMAGE_MIME_TYPES.has(question.image_mime_type) &&
    Number.isInteger(question.image_size_bytes) &&
    question.image_size_bytes > 0 &&
    question.image_size_bytes <= MAX_QUESTION_IMAGE_SIZE
  )
}

export function validateSnapshotQuestion(
  question,
  options,
  expectedPosition,
) {
  if (
    !question ||
    question.position !== expectedPosition ||
    typeof question.text !== "string" ||
    question.text.trim().length === 0 ||
    !["single", "multiple"].includes(question.answer_type) ||
    !hasValidImageMetadata(question) ||
    options.length < 2 ||
    options.length > 6
  ) {
    return false
  }

  const texts = new Set()
  let correctCount = 0

  for (const [index, option] of options.entries()) {
    const normalizedText =
      typeof option.text === "string"
        ? option.text.trim().toLocaleLowerCase("ru")
        : ""

    if (
      option.position !== index + 1 ||
      normalizedText.length === 0 ||
      texts.has(normalizedText) ||
      ![0, 1].includes(option.is_correct)
    ) {
      return false
    }

    texts.add(normalizedText)
    correctCount += option.is_correct
  }

  return question.answer_type === "single"
    ? correctCount === 1
    : correctCount >= 2
}

function loadQuestion(database, gameId, questionId, expectedPosition) {
  const question = findGameQuestion(database, gameId, questionId)
  const options = question
    ? listGameQuestionOptions(database, question.id)
    : []

  return {
    options,
    question,
    valid: validateSnapshotQuestion(question, options, expectedPosition),
  }
}

function loadQuestionByPosition(database, gameId, position) {
  const question = findGameQuestionByPosition(database, gameId, position)
  const options = question
    ? listGameQuestionOptions(database, question.id)
    : []

  return {
    options,
    question,
    valid: validateSnapshotQuestion(question, options, position),
  }
}

export function resolveGameAccess(database, room, user) {
  if (user.role === "organizer") {
    return room.owner_id === user.id
      ? { allowed: true, role: "organizer" }
      : { allowed: false }
  }

  if (user.role !== "participant") {
    return { allowed: false }
  }

  const game = findGameWithProgressByRoom(database, room.id)

  if (!game || !findGamePlayer(database, game.id, user.id)) {
    return { allowed: false }
  }

  return { allowed: true, game, role: "participant" }
}

export function canViewGame({ database, room, user }) {
  if (room.status !== "in_progress") {
    return false
  }

  return resolveGameAccess(database, room, user).allowed
}

function safeQuestion(code, question, options, role) {
  return {
    number: question.position,
    type: question.answer_type,
    text: question.text,
    imageUrl: question.image_filename
      ? `/api/rooms/${encodeURIComponent(code)}/game/current-question/image`
      : null,
    options: options.map((option) => ({
      position: option.position,
      text: option.text,
      ...(role === "participant"
        ? { answerKey: option.answer_key }
        : {}),
    })),
  }
}

function participantAnswerState(
  database,
  playerId,
  questionId,
  canSubmit,
) {
  const answer = findGameAnswer(database, playerId, questionId)

  if (!answer) {
    return {
      canSubmit,
      selectedOptionKeys: [],
      submitted: false,
      submittedAt: null,
    }
  }

  return {
    canSubmit: false,
    selectedOptionKeys: listGameAnswerSelections(
      database,
      answer.id,
    ).map((selection) => selection.answer_key),
    submitted: true,
    submittedAt: normalizedTimestamp(answer.submitted_at),
  }
}

export function getGameState({
  clock,
  database,
  room,
  user,
}) {
  const access = resolveGameAccess(database, room, user)

  if (!access.allowed) {
    return { state: "not-found" }
  }

  if (room.status !== "in_progress") {
    return { state: "not-in-progress" }
  }

  const game =
    access.game ?? findGameWithProgressByRoom(database, room.id)

  if (!game || game.progress_game_id === null) {
    return { state: "game-not-found" }
  }

  const totalQuestions = countGameQuestions(database, game.id)

  if (game.status === "finished") {
    const finishedAt = normalizedTimestamp(game.finished_at)

    if (!finishedAt) {
      return { state: "invalid-snapshot" }
    }

    return {
      game,
      image: null,
      payload: {
        code: room.code,
        status: "finished",
        role: access.role,
        phase: "finished",
        totalQuestions,
        currentQuestion: null,
        finishedAt,
      },
      state: "ready",
    }
  }

  if (game.status !== "active") {
    return { state: "not-in-progress" }
  }

  if (game.current_game_question_id === null) {
    if (
      game.first_question_opened_at !== null ||
      game.progress_version !== 0
    ) {
      return { state: "invalid-snapshot" }
    }

    return {
      game,
      image: null,
      payload: {
        code: room.code,
        status: room.status,
        role: access.role,
        phase: "waiting_for_first_question",
        totalQuestions,
        currentQuestion: null,
      },
      state: "ready",
    }
  }

  const currentRecord = findGameQuestion(
    database,
    game.id,
    game.current_game_question_id,
  )
  const currentPosition = currentRecord?.position
  const loaded = loadQuestion(
    database,
    game.id,
    game.current_game_question_id,
    currentPosition,
  )
  const openedAt = normalizedTimestamp(game.question_opened_at)
  const deadlineAt = normalizedTimestamp(game.question_deadline_at)

  if (
    !loaded.valid ||
    !Number.isInteger(game.progress_version) ||
    game.progress_version < 1 ||
    !hasValidDuration(game.answer_time_seconds_snapshot) ||
    !openedAt ||
    !deadlineAt ||
    timestampMilliseconds(deadlineAt) <= timestampMilliseconds(openedAt) ||
    currentPosition < 1 ||
    currentPosition > totalQuestions
  ) {
    return { state: "invalid-snapshot" }
  }

  const currentTime = clockDate(clock)
  const deadlineMilliseconds = timestampMilliseconds(deadlineAt)
  const remainingTimeMs = Math.max(
    0,
    deadlineMilliseconds - currentTime.getTime(),
  )
  let phase = "question_open"

  if (remainingTimeMs === 0) {
    if (currentPosition === totalQuestions) {
      phase = "all_questions_shown"
    } else {
      const next = loadQuestionByPosition(
        database,
        game.id,
        currentPosition + 1,
      )

      if (!next.valid) {
        return { state: "invalid-snapshot" }
      }

      phase = "waiting_next_question"
    }
  }

  const payload = {
    code: room.code,
    status: room.status,
    role: access.role,
    phase,
    totalQuestions,
    currentQuestion: safeQuestion(
      room.code,
      loaded.question,
      loaded.options,
      access.role,
    ),
    serverTime: currentTime.toISOString(),
    openedAt,
    deadlineAt,
    remainingTimeMs,
    questionDurationSeconds: game.answer_time_seconds_snapshot,
  }

  if (access.role === "organizer") {
    payload.progressVersion = game.progress_version
  } else {
    if (
      loaded.options.some(
        (option) => !isSafeAnswerKey(option.answer_key),
      )
    ) {
      return { state: "invalid-snapshot" }
    }

    payload.answerVersion = game.progress_version
    payload.answerState = participantAnswerState(
      database,
      findGamePlayer(database, game.id, user.id).id,
      loaded.question.id,
      phase === "question_open",
    )
  }

  return {
    game,
    image: currentRecord.image_filename
      ? {
          filename: currentRecord.image_filename,
          mimeType: currentRecord.image_mime_type,
          size: currentRecord.image_size_bytes,
        }
      : null,
    payload,
    state: "ready",
  }
}

export function openFirstQuestion({
  clock,
  database,
  ownerId,
  room,
  writeProgress = setCurrentGameQuestion,
}) {
  const open = database.transaction(() => {
    const currentRoom = findRoomById(database, room.id)

    if (!currentRoom || currentRoom.owner_id !== ownerId) {
      return { state: "not-found" }
    }

    if (currentRoom.status !== "in_progress") {
      return { state: "not-in-progress" }
    }

    const game = findGameWithProgressByRoom(database, currentRoom.id)

    if (!game || game.progress_game_id === null) {
      return { state: "game-not-found" }
    }

    if (game.status === "finished") {
      return { state: "game-finished" }
    }

    if (game.status !== "active") {
      return { state: "not-in-progress" }
    }

    if (game.current_game_question_id !== null) {
      const current = findGameQuestion(
        database,
        game.id,
        game.current_game_question_id,
      )

      return current?.position === 1
        ? {
            changed: false,
            game,
            room: currentRoom,
            state: "opened",
          }
        : { state: "already-advanced" }
    }

    if (!hasValidDuration(game.answer_time_seconds_snapshot)) {
      return { state: "invalid-snapshot" }
    }

    const firstQuestion = findFirstGameQuestion(database, game.id)
    const options = firstQuestion
      ? listGameQuestionOptions(database, firstQuestion.id)
      : []

    if (!validateSnapshotQuestion(firstQuestion, options, 1)) {
      return { state: "invalid-snapshot" }
    }

    const window = createQuestionWindow(
      game.answer_time_seconds_snapshot,
      clock,
    )

    if (
      !writeProgress(
        database,
        game.id,
        firstQuestion.id,
        window.openedAt,
        window.deadlineAt,
      )
    ) {
      throw new Error("First question transition failed")
    }

    return {
      changed: true,
      deadline: {
        code: currentRoom.code,
        deadlineAt: window.deadlineAt,
        gameId: game.id,
        gameQuestionId: firstQuestion.id,
        roomId: currentRoom.id,
      },
      room: currentRoom,
      state: "opened",
    }
  })

  return open.immediate()
}

export function openNextQuestion({
  advanceProgress = advanceCurrentGameQuestion,
  clock,
  database,
  expectedVersion,
  ownerId,
  room,
}) {
  const advance = database.transaction(() => {
    const currentRoom = findRoomById(database, room.id)

    if (!currentRoom || currentRoom.owner_id !== ownerId) {
      return { state: "not-found" }
    }

    if (currentRoom.status !== "in_progress") {
      return { state: "not-in-progress" }
    }

    const game = findGameWithProgressByRoom(database, currentRoom.id)

    if (!game || game.progress_game_id === null) {
      return { state: "game-not-found" }
    }

    if (game.status === "finished") {
      return { state: "game-finished" }
    }

    if (game.status !== "active") {
      return { state: "not-in-progress" }
    }

    if (game.current_game_question_id === null) {
      return { state: "question-not-open" }
    }

    if (expectedVersion > game.progress_version) {
      return { state: "version-ahead" }
    }

    if (expectedVersion < game.progress_version) {
      return {
        changed: false,
        room: currentRoom,
        state: "stale",
      }
    }

    if (
      !hasValidDuration(game.answer_time_seconds_snapshot) ||
      !normalizedTimestamp(game.question_opened_at) ||
      !normalizedTimestamp(game.question_deadline_at)
    ) {
      return { state: "invalid-snapshot" }
    }

    const now = clockDate(clock)
    const deadlineMilliseconds = timestampMilliseconds(
      game.question_deadline_at,
    )

    if (now.getTime() < deadlineMilliseconds) {
      return { state: "question-still-open" }
    }

    const current = findGameQuestion(
      database,
      game.id,
      game.current_game_question_id,
    )
    const currentOptions = current
      ? listGameQuestionOptions(database, current.id)
      : []
    const totalQuestions = countGameQuestions(database, game.id)

    if (
      !validateSnapshotQuestion(
        current,
        currentOptions,
        current?.position,
      ) ||
      current.position < 1 ||
      current.position > totalQuestions
    ) {
      return { state: "invalid-snapshot" }
    }

    if (current.position === totalQuestions) {
      return {
        changed: false,
        room: currentRoom,
        state: "all-shown",
      }
    }

    const next = loadQuestionByPosition(
      database,
      game.id,
      current.position + 1,
    )

    if (!next.valid) {
      return { state: "invalid-snapshot" }
    }

    const window = createQuestionWindow(
      game.answer_time_seconds_snapshot,
      clock,
    )
    const changed = advanceProgress(database, {
      currentQuestionId: current.id,
      deadlineAt: window.deadlineAt,
      expectedVersion,
      gameId: game.id,
      nextQuestionId: next.question.id,
      openedAt: window.openedAt,
    })

    if (!changed) {
      throw new Error("Next question transition failed")
    }

    return {
      changed: true,
      deadline: {
        code: currentRoom.code,
        deadlineAt: window.deadlineAt,
        gameId: game.id,
        gameQuestionId: next.question.id,
        roomId: currentRoom.id,
      },
      room: currentRoom,
      state: "opened",
    }
  })

  return advance.immediate()
}
