import { Router } from "express"
import { getSessionToken } from "../auth/sessions.js"
import {
  requireOrganizer,
  requireParticipant,
  requireUser,
} from "../middleware/auth.js"
import {
  createRoomCodeMiddleware,
  roomNotFound,
} from "../middleware/room-access.js"
import { parseQuizId, quizNotFound } from "../middleware/quiz-access.js"
import {
  cancelLobby,
  createLobby,
  getLobbyForViewer,
  joinLobby,
  leaveLobby,
  serializeRoom,
} from "../services/rooms.js"
import { startLobby } from "../services/game-start.js"
import { submitGameAnswer } from "../services/game-answers.js"
import {
  finishGame,
  getGameResults,
} from "../services/game-results.js"
import {
  canViewGame,
  getGameState,
  openFirstQuestion,
  openNextQuestion,
} from "../services/game-state.js"
import { inspectQuestionImage } from "../validation/question-images.js"

function hasOnlyFields(body, allowedFields) {
  return (
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Object.keys(body).every((field) => allowedFields.includes(field))
  )
}

function requireEmptyBody(request, response) {
  if (
    request.body !== undefined &&
    !hasOnlyFields(request.body, [])
  ) {
    response.status(400).json({
      error: "Этот запрос не принимает дополнительные данные.",
      code: "UNEXPECTED_FIELDS",
    })
    return false
  }

  return true
}

function sendGameStateError(response, state) {
  if (state === "not-found") {
    roomNotFound(response)
    return true
  }

  if (state === "not-in-progress") {
    response.status(409).json({
      error: "Игра ещё не запущена.",
      code: "GAME_NOT_IN_PROGRESS",
    })
    return true
  }

  if (state === "game-not-found") {
    response.status(409).json({
      error: "Состояние запущенной игры недоступно.",
      code: "GAME_NOT_FOUND",
    })
    return true
  }

  if (state === "invalid-snapshot") {
    response.status(409).json({
      error: "Сохранённое состояние квиза повреждено.",
      code: "GAME_SNAPSHOT_INVALID",
    })
    return true
  }

  if (state === "already-advanced") {
    response.status(409).json({
      error: "Игра уже перешла к другому вопросу.",
      code: "GAME_ALREADY_ADVANCED",
    })
    return true
  }

  if (state === "question-not-open") {
    response.status(409).json({
      error: "Сначала откройте первый вопрос.",
      code: "GAME_QUESTION_NOT_OPEN",
    })
    return true
  }

  if (state === "question-still-open") {
    response.status(409).json({
      error: "Следующий вопрос можно открыть только после окончания времени.",
      code: "QUESTION_STILL_OPEN",
    })
    return true
  }

  if (state === "version-ahead") {
    response.status(409).json({
      error: "Версия состояния игры некорректна.",
      code: "INVALID_PROGRESS_VERSION",
    })
    return true
  }

  if (state === "game-finished") {
    response.status(409).json({
      error: "Игра уже завершена.",
      code: "GAME_FINISHED",
    })
    return true
  }

  return false
}

function sendGameAnswerError(response, state) {
  if (state === "not-found") {
    roomNotFound(response)
    return true
  }

  if (state === "forbidden") {
    response.status(403).json({
      error: "Отправлять ответы может только участник игры.",
      code: "FORBIDDEN",
    })
    return true
  }

  if (state === "not-in-progress") {
    response.status(409).json({
      error: "Ответы доступны только во время запущенной игры.",
      code: "GAME_NOT_IN_PROGRESS",
    })
    return true
  }

  if (state === "game-not-found") {
    response.status(409).json({
      error: "Состояние запущенной игры недоступно.",
      code: "GAME_NOT_FOUND",
    })
    return true
  }

  if (state === "question-not-open") {
    response.status(409).json({
      error: "Текущий вопрос ещё не открыт.",
      code: "GAME_QUESTION_NOT_OPEN",
    })
    return true
  }

  if (state === "invalid-input") {
    response.status(400).json({
      error: "Передайте версию ответа и выбранные варианты.",
      code: "INVALID_ANSWER_INPUT",
    })
    return true
  }

  if (state === "invalid-options") {
    response.status(400).json({
      error: "Выбранные варианты ответа некорректны.",
      code: "INVALID_ANSWER_OPTIONS",
    })
    return true
  }

  if (state === "stale") {
    response.status(409).json({
      error: "Состояние вопроса изменилось. Обновите страницу.",
      code: "STALE_GAME_STATE",
    })
    return true
  }

  if (state === "window-closed") {
    response.status(409).json({
      error: "Время для ответа закончилось.",
      code: "ANSWER_WINDOW_CLOSED",
    })
    return true
  }

  if (state === "already-submitted") {
    response.status(409).json({
      error: "Ответ уже отправлен и не может быть изменён.",
      code: "ANSWER_ALREADY_SUBMITTED",
    })
    return true
  }

  if (state === "invalid-snapshot") {
    response.status(409).json({
      error: "Сохранённое состояние квиза повреждено.",
      code: "GAME_SNAPSHOT_INVALID",
    })
    return true
  }

  if (state === "game-finished") {
    response.status(409).json({
      error: "Игра уже завершена, новые ответы не принимаются.",
      code: "GAME_FINISHED",
    })
    return true
  }

  return false
}

function sendGameResultError(response, state) {
  if (state === "not-found") {
    roomNotFound(response)
    return true
  }

  if (state === "unauthorized") {
    response.status(401).json({
      error: "Требуется войти в аккаунт.",
      code: "UNAUTHORIZED",
    })
    return true
  }

  if (state === "forbidden") {
    response.status(403).json({
      error: "Завершить игру может только организатор.",
      code: "FORBIDDEN",
    })
    return true
  }

  if (state === "not-in-progress") {
    response.status(409).json({
      error: "Игра ещё не запущена.",
      code: "GAME_NOT_IN_PROGRESS",
    })
    return true
  }

  if (state === "game-not-found") {
    response.status(409).json({
      error: "Состояние запущенной игры недоступно.",
      code: "GAME_NOT_FOUND",
    })
    return true
  }

  if (state === "not-ready") {
    response.status(409).json({
      error: "Результаты будут доступны после показа всех вопросов.",
      code: "RESULTS_NOT_READY",
    })
    return true
  }

  if (state === "stale") {
    response.status(409).json({
      error: "Состояние игры изменилось. Обновите страницу.",
      code: "STALE_GAME_STATE",
    })
    return true
  }

  if (state === "version-ahead") {
    response.status(409).json({
      error: "Версия состояния игры некорректна.",
      code: "INVALID_PROGRESS_VERSION",
    })
    return true
  }

  if (state === "invalid-snapshot" || state === "invalid-results") {
    response.status(409).json({
      error: "Сохранённое состояние игры повреждено.",
      code: "GAME_SNAPSHOT_INVALID",
    })
    return true
  }

  return false
}

export function createRoomRouter({
  clock,
  database,
  gameDeadlineScheduler,
  imageStorage,
  lobbyNotifier,
}) {
  const router = Router()
  const loadRoom = createRoomCodeMiddleware({ database })

  router.use(requireUser)

  router.post("/", requireOrganizer, (request, response) => {
    if (
      !hasOnlyFields(request.body, ["quiz_id"]) ||
      Object.keys(request.body).length !== 1
    ) {
      response.status(400).json({
        error: "Передайте только идентификатор квиза.",
        code: "INVALID_ROOM_INPUT",
      })
      return
    }

    const quizId = parseQuizId(String(request.body.quiz_id))

    if (!quizId) {
      response.status(400).json({
        error: "Укажите корректный идентификатор квиза.",
        code: "INVALID_ROOM_INPUT",
      })
      return
    }

    const result = createLobby({
      database,
      imageStorage,
      ownerId: request.user.id,
      quizId,
    })

    if (result.state === "not-found") {
      quizNotFound(response)
      return
    }

    if (result.state === "quiz-not-published") {
      response.status(409).json({
        error: "Комнату можно создать только для опубликованного квиза.",
        code: "QUIZ_NOT_PUBLISHED",
      })
      return
    }

    if (result.state === "quiz-not-ready") {
      response.status(409).json({
        error: "Опубликованный квиз больше не соответствует условиям готовности.",
        code: "QUIZ_NOT_READY",
        ...result.readiness,
      })
      return
    }

    if (result.state === "code-exhausted") {
      response.status(503).json({
        error: "Не удалось создать код комнаты. Попробуйте ещё раз.",
        code: "ROOM_CODE_UNAVAILABLE",
      })
      return
    }

    if (result.state === "active-room") {
      response.status(409).json({
        error: "Для этого квиза уже запущена активная комната.",
        code: "QUIZ_HAS_ACTIVE_ROOM",
      })
      return
    }

    const payload = serializeRoom(database, result.room, {
      role: "organizer",
      userId: request.user.id,
    })

    response.status(result.state === "created" ? 201 : 200).json(payload)
  })

  router.post("/:code/join", requireParticipant, loadRoom, (request, response) => {
    if (!requireEmptyBody(request, response)) {
      return
    }

    const result = joinLobby({
      database,
      room: request.room,
      userId: request.user.id,
    })

    if (result.state === "not-joinable") {
      response.status(409).json({
        error: "Эта комната больше не принимает участников.",
        code: "ROOM_NOT_JOINABLE",
      })
      return
    }

    if (result.changed) {
      try {
        lobbyNotifier.notifyChanged({
          code: result.room.code,
          reason: "participant_joined",
          roomId: result.room.id,
        })
      } catch {
        // REST-операция уже зафиксирована и не зависит от realtime-канала.
      }
    }

    response.json(
      serializeRoom(database, result.room, {
        role: "participant",
        userId: request.user.id,
      }),
    )
  })

  router.get("/:code", loadRoom, (request, response) => {
    const lobby = getLobbyForViewer({
      database,
      room: request.room,
      user: request.user,
    })

    if (!lobby) {
      roomNotFound(response)
      return
    }

    response.json(lobby)
  })

  router.get("/:code/game", loadRoom, (request, response) => {
    const result = getGameState({
      clock,
      database,
      room: request.room,
      user: request.user,
    })

    if (sendGameStateError(response, result.state)) {
      return
    }

    response.json(result.payload)
  })

  router.get("/:code/game/results", loadRoom, (request, response) => {
    const result = getGameResults({
      database,
      room: request.room,
      user: request.user,
    })

    if (sendGameResultError(response, result.state)) {
      return
    }

    response.json(result.payload)
  })

  router.post("/:code/game/finish", loadRoom, (request, response) => {
    if (
      Object.keys(request.query).length > 0 ||
      !hasOnlyFields(request.body, ["progress_version"]) ||
      Object.keys(request.body).length !== 1 ||
      !Number.isInteger(request.body.progress_version) ||
      request.body.progress_version < 1
    ) {
      response.status(400).json({
        error: "Передайте только актуальную целую версию состояния игры.",
        code: "INVALID_PROGRESS_VERSION",
      })
      return
    }

    const result = finishGame({
      clock,
      code: request.roomCode,
      database,
      expectedVersion: request.body.progress_version,
      sessionToken: getSessionToken(request),
    })

    if (sendGameResultError(response, result.state)) {
      return
    }

    if (result.changed) {
      try {
        lobbyNotifier.notifyGameFinished({
          code: result.room.code,
          roomId: result.room.id,
        })
      } catch {
        // Результаты уже зафиксированы и не зависят от realtime-канала.
      }
    }

    response.json(result.payload)
  })

  router.post(
    "/:code/game/answers",
    loadRoom,
    (request, response) => {
      if (Object.keys(request.query).length > 0) {
        response.status(400).json({
          error: "Параметры ответа передаются только в теле запроса.",
          code: "INVALID_ANSWER_INPUT",
        })
        return
      }

      const result = submitGameAnswer({
        clock,
        code: request.roomCode,
        database,
        input: request.body,
        user: request.user,
      })

      if (sendGameAnswerError(response, result.state)) {
        return
      }

      response.status(result.created ? 201 : 200).json({
        message: "Ответ принят",
      })
    },
  )

  router.get(
    "/:code/game/current-question/image",
    loadRoom,
    (request, response) => {
      const result = getGameState({
        clock,
        database,
        room: request.room,
        user: request.user,
      })

      if (sendGameStateError(response, result.state)) {
        return
      }

      if (!result.image) {
        response.status(404).json({
          error: "Изображение текущего вопроса не найдено.",
          code: "GAME_IMAGE_NOT_FOUND",
        })
        return
      }

      const buffer = imageStorage.read(result.image.filename)
      const inspection = buffer ? inspectQuestionImage(buffer) : null

      if (
        !buffer ||
        inspection?.error ||
        inspection.format.mimeType !== result.image.mimeType ||
        buffer.length !== result.image.size
      ) {
        response.status(404).json({
          error: "Изображение текущего вопроса не найдено.",
          code: "GAME_IMAGE_NOT_FOUND",
        })
        return
      }

      response.set({
        "Cache-Control": "private, no-store",
        "Content-Disposition": "inline",
        "Content-Type": inspection.format.mimeType,
        "X-Content-Type-Options": "nosniff",
      })
      response.send(buffer)
    },
  )

  router.post(
    "/:code/game/questions/first",
    requireOrganizer,
    loadRoom,
    (request, response) => {
      if (!requireEmptyBody(request, response)) {
        return
      }

      const result = openFirstQuestion({
        clock,
        database,
        ownerId: request.user.id,
        room: request.room,
      })

      if (sendGameStateError(response, result.state)) {
        return
      }

      const state = getGameState({
        clock,
        database,
        room: result.room,
        user: request.user,
      })

      if (sendGameStateError(response, state.state)) {
        return
      }

      if (result.changed) {
        try {
          lobbyNotifier.notifyQuestionChanged({
            code: result.room.code,
            roomId: result.room.id,
          })
        } catch {
          // REST-операция уже зафиксирована и не зависит от realtime-канала.
        }

        try {
          gameDeadlineScheduler.schedule(result.deadline)
        } catch {
          // REST определит deadline даже при недоступном ускоряющем таймере.
        }
      }

      response.json(state.payload)
    },
  )

  router.post(
    "/:code/game/questions/next",
    loadRoom,
    (request, response) => {
      if (request.user.role === "participant") {
        if (
          !canViewGame({
            database,
            room: request.room,
            user: request.user,
          })
        ) {
          roomNotFound(response)
          return
        }

        response.status(403).json({
          error: "Это действие доступно только организатору.",
          code: "FORBIDDEN",
        })
        return
      }

      if (request.user.role !== "organizer") {
        response.status(403).json({
          error: "Это действие доступно только организатору.",
          code: "FORBIDDEN",
        })
        return
      }

      if (
        !hasOnlyFields(request.body, ["progress_version"]) ||
        Object.keys(request.body).length !== 1 ||
        !Number.isInteger(request.body.progress_version) ||
        request.body.progress_version < 0
      ) {
        response.status(400).json({
          error: "Передайте актуальную целую версию состояния игры.",
          code: "INVALID_PROGRESS_VERSION",
        })
        return
      }

      const result = openNextQuestion({
        clock,
        database,
        expectedVersion: request.body.progress_version,
        ownerId: request.user.id,
        room: request.room,
      })

      if (sendGameStateError(response, result.state)) {
        return
      }

      const state = getGameState({
        clock,
        database,
        room: result.room,
        user: request.user,
      })

      if (sendGameStateError(response, state.state)) {
        return
      }

      if (result.changed) {
        try {
          lobbyNotifier.notifyQuestionChanged({
            code: result.room.code,
            roomId: result.room.id,
          })
        } catch {
          // REST-операция уже зафиксирована и не зависит от realtime-канала.
        }

        try {
          gameDeadlineScheduler.schedule(result.deadline)
        } catch {
          // REST определит deadline даже при недоступном ускоряющем таймере.
        }
      }

      response.json(state.payload)
    },
  )

  router.post("/:code/start", requireOrganizer, loadRoom, (request, response) => {
    if (!requireEmptyBody(request, response)) {
      return
    }

    const result = startLobby({
      database,
      imageStorage,
      ownerId: request.user.id,
      room: request.room,
    })

    if (result.state === "not-found") {
      roomNotFound(response)
      return
    }

    if (result.state === "not-startable") {
      response.status(409).json({
        error: "Эту комнату больше нельзя запустить.",
        code: "ROOM_NOT_STARTABLE",
      })
      return
    }

    if (result.state === "no-participants") {
      response.status(409).json({
        error: "Для запуска нужен хотя бы один участник.",
        code: "ROOM_HAS_NO_PARTICIPANTS",
      })
      return
    }

    if (result.state === "quiz-not-published") {
      response.status(409).json({
        error: "Связанный квиз больше не опубликован.",
        code: "QUIZ_NOT_PUBLISHED",
      })
      return
    }

    if (result.state === "quiz-not-ready") {
      response.status(409).json({
        error: "Опубликованный квиз больше не соответствует условиям готовности.",
        code: "QUIZ_NOT_READY",
        ...result.readiness,
      })
      return
    }

    if (result.changed) {
      try {
        lobbyNotifier.notifyStarted({
          code: result.room.code,
          roomId: result.room.id,
        })
      } catch {
        // REST-операция уже зафиксирована и не зависит от realtime-канала.
      }
    }

    response.json(
      serializeRoom(database, result.room, {
        role: "organizer",
        userId: request.user.id,
      }),
    )
  })

  router.post("/:code/leave", requireParticipant, loadRoom, (request, response) => {
    if (!requireEmptyBody(request, response)) {
      return
    }

    const result = leaveLobby({
      database,
      room: request.room,
      userId: request.user.id,
    })

    if (result.state === "not-member") {
      roomNotFound(response)
      return
    }

    if (result.state === "already-left") {
      response.status(409).json({
        error: "Вы уже вышли из этой комнаты.",
        code: "ROOM_ALREADY_LEFT",
      })
      return
    }

    if (result.state === "not-in-lobby") {
      response.status(409).json({
        error: "Комната больше не находится в режиме ожидания.",
        code: "ROOM_NOT_IN_LOBBY",
      })
      return
    }

    try {
      lobbyNotifier.removeParticipantAccess({
        code: result.room.code,
        roomId: result.room.id,
        userId: request.user.id,
      })
      lobbyNotifier.notifyChanged({
        code: result.room.code,
        reason: "participant_left",
        roomId: result.room.id,
      })
    } catch {
      // REST-операция уже зафиксирована и не зависит от realtime-канала.
    }

    response.json({ ok: true })
  })

  router.post("/:code/cancel", requireOrganizer, loadRoom, (request, response) => {
    if (!requireEmptyBody(request, response)) {
      return
    }

    const result = cancelLobby({
      database,
      room: request.room,
      ownerId: request.user.id,
    })

    if (result.state === "not-found") {
      roomNotFound(response)
      return
    }

    if (result.state === "not-in-lobby") {
      response.status(409).json({
        error: "Комната уже не находится в режиме ожидания.",
        code: "ROOM_NOT_IN_LOBBY",
      })
      return
    }

    try {
      lobbyNotifier.notifyCancelled({
        code: result.room.code,
        roomId: result.room.id,
      })
    } catch {
      // REST-операция уже зафиксирована и не зависит от realtime-канала.
    }

    response.json(
      serializeRoom(database, result.room, {
        role: "organizer",
        userId: request.user.id,
      }),
    )
  })

  return router
}
