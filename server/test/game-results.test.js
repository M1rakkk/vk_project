import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import { io as createSocketClient } from "socket.io-client"
import { createApp } from "../src/app.js"
import {
  createSession,
  SESSION_COOKIE_NAME,
} from "../src/auth/sessions.js"
import { createDatabase } from "../src/db/index.js"
import { createLobbyNotifier } from "../src/realtime/lobby-notifier.js"
import {
  attachSocketServer,
  closeSocketServer,
} from "../src/socket.js"

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

function temporaryDirectory(prefix = "quizwave-game-results-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function removeDirectory(directory) {
  fs.rmSync(directory, { force: true, recursive: true })
}

function roomCode(number) {
  let value = number
  let code = ""

  for (let index = 0; index < 6; index += 1) {
    code = ROOM_ALPHABET[value & 31] + code
    value = Math.floor(value / 32)
  }

  return code
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
}

function closeHttpServer(server) {
  return new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve()
      return
    }

    server.close((error) => {
      if (error) {
        reject(error)
        return
      }

      resolve()
    })
  })
}

function connectSocket(url, cookie) {
  return new Promise((resolve, reject) => {
    const socket = createSocketClient(url, {
      autoConnect: false,
      extraHeaders: { Cookie: cookie },
      transports: ["websocket"],
    })
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error("Socket connection timed out"))
    }, 1500)

    socket.once("connect", () => {
      clearTimeout(timer)
      resolve(socket)
    })
    socket.once("connect_error", (error) => {
      clearTimeout(timer)
      socket.close()
      reject(error)
    })
    socket.connect()
  })
}

function subscribeToGame(socket, code) {
  return new Promise((resolve, reject) => {
    socket.timeout(1000).emit(
      "game:subscribe",
      { code },
      (timeoutError, result) => {
        if (timeoutError || !result?.ok) {
          reject(timeoutError ?? new Error(result?.error?.code))
          return
        }

        resolve(result)
      },
    )
  })
}

function waitForEvent(socket, eventName) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handler)
      reject(new Error(`Timed out waiting for ${eventName}`))
    }, 1500)

    function handler(payload) {
      clearTimeout(timer)
      resolve(payload)
    }

    socket.once(eventName, handler)
  })
}

test("миграция v11 → v12 сохраняет snapshot, progress, windows и ответы", () => {
  const directory = temporaryDirectory("quizwave-v11-v12-")
  const databasePath = path.join(directory, "migration.db")
  let database = createDatabase(databasePath)

  database.exec(`
    INSERT INTO users (id, name, email, password_hash, role) VALUES
      (1, 'Организатор', 'v12-owner@example.com', 'hash', 'organizer'),
      (2, 'Участник', 'v12-player@example.com', 'hash', 'participant');

    INSERT INTO games (
      id,
      organizer_id,
      code,
      status,
      quiz_title_snapshot,
      answer_time_seconds_snapshot,
      started_at
    ) VALUES (
      1, 1, 'MGR2R2', 'active', 'Snapshot v11', 15,
      '2026-01-01T10:00:00.000Z'
    );

    INSERT INTO game_questions (
      id, game_id, text, answer_type, position
    ) VALUES (
      1, 1, 'Snapshot-вопрос', 'single', 1
    );

    INSERT INTO game_options (
      id, game_question_id, text, is_correct, position
    ) VALUES
      (1, 1, 'Верно', 1, 1),
      (2, 1, 'Неверно', 0, 2);

    INSERT INTO players (
      id, game_id, user_id, display_name
    ) VALUES (
      1, 1, 2, 'Участник'
    );

    INSERT INTO game_question_windows (
      game_question_id, opened_at, deadline_at
    ) VALUES (
      1,
      '2026-01-01T10:00:00.000Z',
      '2026-01-01T10:00:15.000Z'
    );

    UPDATE game_progress
    SET
      current_game_question_id = 1,
      first_question_opened_at = '2026-01-01T10:00:00.000Z',
      progress_version = 1
    WHERE game_id = 1;

    INSERT INTO game_answers (
      id, game_id, player_id, game_question_id, submitted_at
    ) VALUES (
      1, 1, 1, 1, '2026-01-01T10:00:05.000Z'
    );

    INSERT INTO game_answer_selections (
      answer_id, game_question_id, game_option_id
    ) VALUES (1, 1, 1);

    DROP TABLE game_results;
    DROP TABLE game_answer_scores;
    DROP INDEX idx_game_answers_full_identity;
    PRAGMA user_version = 11;
  `)

  database.close()
  database = createDatabase(databasePath)

  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM games").get().count,
    1,
  )
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM game_options").get().count,
    2,
  )
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM game_answers").get().count,
    1,
  )
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM game_answer_selections")
      .get().count,
    1,
  )
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM game_answer_scores")
      .get().count,
    0,
  )
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM game_results").get().count,
    0,
  )
  assert.equal(database.pragma("integrity_check", { simple: true }), "ok")
  assert.equal(database.pragma("foreign_key_check").length, 0)

  database.close()
  database = createDatabase(databasePath)
  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.equal(
    database.prepare("SELECT progress_version FROM game_progress").get()
      .progress_version,
    1,
  )
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM game_question_windows").get()
      .count,
    1,
  )
  database.close()
  removeDirectory(directory)
})

describe("финализация игры и безопасный итоговый лидерборд", () => {
  let baseUrl
  let database
  let databasePath
  let directory
  let httpServer
  let io
  let lobbyNotifier
  let nowMilliseconds
  let organizer
  let otherOrganizer
  let participant
  let secondParticipant
  let outsider
  let sequence = 300

  function clock() {
    return new Date(nowMilliseconds)
  }

  function addUser(name, role) {
    sequence += 1
    const result = database
      .prepare(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES (?, ?, 'test-hash', ?)`,
      )
      .run(name, `results-${sequence}@example.com`, role)
    const user = {
      id: Number(result.lastInsertRowid),
      name,
      role,
    }
    const session = createSession(database, user.id)
    user.cookie = `${SESSION_COOKIE_NAME}=${session.token}`
    return user
  }

  async function request(url, { body, cookie, method = "GET" } = {}) {
    const response = await fetch(`${baseUrl}${url}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        ...(body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      method,
    })
    const payload = await response.json()
    return { payload, response }
  }

  function makeGame({ allShown = true, players } = {}) {
    sequence += 1
    const code = roomCode(sequence)
    const selectedPlayers = players ?? [participant, secondParticipant]
    const quiz = database
      .prepare(
        `INSERT INTO quizzes (
           owner_id,
           title,
           description,
           category,
           rules,
           answer_time_seconds,
           status,
           published_at
         ) VALUES (?, ?, '', 'IT', '', 5, 'published', ?)`,
      )
      .run(
        organizer.id,
        `Исходный квиз ${code}`,
        new Date(nowMilliseconds).toISOString(),
      )
    const quizId = Number(quiz.lastInsertRowid)
    const sourceQuestion = database
      .prepare(
        `INSERT INTO questions (
           quiz_id, text, answer_type, position
         ) VALUES (?, 'Исходный вопрос', 'single', 1)`,
      )
      .run(quizId)
    const sourceQuestionId = Number(sourceQuestion.lastInsertRowid)

    database
      .prepare(
        `INSERT INTO options (
           question_id, text, is_correct, position
         ) VALUES (?, 'Исходный ответ', 1, 1), (?, 'Другой', 0, 2)`,
      )
      .run(sourceQuestionId, sourceQuestionId)

    const room = database
      .prepare(
        `INSERT INTO rooms (quiz_id, code, status)
         VALUES (?, ?, 'lobby')`,
      )
      .run(quizId, code)
    const roomId = Number(room.lastInsertRowid)

    for (const user of selectedPlayers) {
      database
        .prepare(
          `INSERT INTO room_participants (room_id, user_id)
           VALUES (?, ?)`,
        )
        .run(roomId, user.id)
    }

    const game = database
      .prepare(
        `INSERT INTO games (
           room_id,
           quiz_id,
           organizer_id,
           code,
           status,
           quiz_title_snapshot,
           answer_time_seconds_snapshot,
           started_at
         ) VALUES (?, ?, ?, ?, 'active', ?, 5, ?)`,
      )
      .run(
        roomId,
        quizId,
        organizer.id,
        code,
        `Snapshot ${code}`,
        new Date(nowMilliseconds - 60_000).toISOString(),
      )
    const gameId = Number(game.lastInsertRowid)
    const specifications = [
      {
        options: [
          ["Single верно", 1],
          ["Single неверно", 0],
        ],
        text: "Snapshot single",
        type: "single",
      },
      {
        options: [
          ["Multiple A", 1],
          ["Multiple B", 1],
          ["Multiple C", 0],
        ],
        text: "Snapshot multiple",
        type: "multiple",
      },
      {
        options: [
          ["Финал верно", 1],
          ["Финал неверно", 0],
        ],
        text: "Snapshot без ответа",
        type: "single",
      },
    ]
    const questionIds = []
    const optionIds = []

    for (const [questionIndex, specification] of specifications.entries()) {
      const question = database
        .prepare(
          `INSERT INTO game_questions (
             game_id, text, answer_type, position
           ) VALUES (?, ?, ?, ?)`,
        )
        .run(
          gameId,
          specification.text,
          specification.type,
          questionIndex + 1,
        )
      const questionId = Number(question.lastInsertRowid)
      questionIds.push(questionId)
      const currentOptionIds = []

      for (const [optionIndex, [text, correct]] of specification.options.entries()) {
        const option = database
          .prepare(
            `INSERT INTO game_options (
               game_question_id, text, is_correct, position
             ) VALUES (?, ?, ?, ?)`,
          )
          .run(questionId, text, correct, optionIndex + 1)
        currentOptionIds.push(Number(option.lastInsertRowid))
      }

      optionIds.push(currentOptionIds)
    }

    const playerIds = new Map()

    for (const user of selectedPlayers) {
      const player = database
        .prepare(
          `INSERT INTO players (
             game_id, user_id, display_name, joined_at
           ) VALUES (?, ?, ?, ?)`,
        )
        .run(
          gameId,
          user.id,
          user.name,
          new Date(nowMilliseconds - 60_000).toISOString(),
        )
      playerIds.set(user.id, Number(player.lastInsertRowid))
    }

    database
      .prepare(
        `UPDATE rooms
         SET status = 'in_progress', started_at = ?
         WHERE id = ?`,
      )
      .run(new Date(nowMilliseconds - 60_000).toISOString(), roomId)

    const openedBase = nowMilliseconds - 45_000
    const openedCount = allShown ? questionIds.length : 1

    for (let index = 0; index < openedCount; index += 1) {
      const openedAt = new Date(openedBase + index * 10_000)
      database
        .prepare(
          `INSERT INTO game_question_windows (
             game_question_id, opened_at, deadline_at
           ) VALUES (?, ?, ?)`,
        )
        .run(
          questionIds[index],
          openedAt.toISOString(),
          new Date(openedAt.getTime() + 5000).toISOString(),
        )
    }

    database
      .prepare(
        `UPDATE game_progress
         SET
           current_game_question_id = ?,
           first_question_opened_at = ?,
           progress_version = ?
         WHERE game_id = ?`,
      )
      .run(
        questionIds[openedCount - 1],
        new Date(openedBase).toISOString(),
        openedCount,
        gameId,
      )

    return {
      code,
      gameId,
      optionIds,
      playerIds,
      questionIds,
      quizId,
      roomId,
      sourceQuestionId,
    }
  }

  function addAnswer(game, user, questionIndex, selectedPositions) {
    const answer = database
      .prepare(
        `INSERT INTO game_answers (
           game_id, player_id, game_question_id, submitted_at
         ) VALUES (?, ?, ?, ?)`,
      )
      .run(
        game.gameId,
        game.playerIds.get(user.id),
        game.questionIds[questionIndex],
        new Date(nowMilliseconds - 20_000).toISOString(),
      )
    const answerId = Number(answer.lastInsertRowid)

    for (const position of selectedPositions) {
      database
        .prepare(
          `INSERT INTO game_answer_selections (
             answer_id, game_question_id, game_option_id
           ) VALUES (?, ?, ?)`,
        )
        .run(
          answerId,
          game.questionIds[questionIndex],
          game.optionIds[questionIndex][position - 1],
        )
    }
  }

  function addMixedAnswers(game) {
    addAnswer(game, participant, 0, [1])
    addAnswer(game, participant, 1, [1, 2])
    addAnswer(game, secondParticipant, 0, [2])
    addAnswer(game, secondParticipant, 1, [1])
  }

  function finishRequest(game, user = organizer) {
    return request(`/api/rooms/${game.code}/game/finish`, {
      body: { progress_version: 3 },
      cookie: user.cookie,
      method: "POST",
    })
  }

  before(async () => {
    directory = temporaryDirectory()
    databasePath = path.join(directory, "results.db")
    nowMilliseconds = Date.parse("2026-03-01T12:00:00.000Z")
    database = createDatabase(databasePath)
    organizer = addUser("Организатор", "organizer")
    otherOrganizer = addUser("Другой организатор", "organizer")
    participant = addUser("Анна", "participant")
    secondParticipant = addUser("Борис", "participant")
    outsider = addUser("Посторонний", "participant")
    lobbyNotifier = createLobbyNotifier()
    const app = createApp({
      clock,
      database,
      isProduction: false,
      lobbyNotifier,
      questionImageDirectory: path.join(directory, "images"),
    })
    httpServer = createServer(app)
    io = attachSocketServer({
      clientOrigin: "http://localhost:5173",
      database,
      httpServer,
      lobbyNotifier,
    })
    await listen(httpServer)
    const address = httpServer.address()
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  after(async () => {
    await closeSocketServer(io, lobbyNotifier)
    await closeHttpServer(httpServer)
    database.close()
    removeDirectory(directory)
  })

  it("считает snapshot single/multiple, нулевой пропуск и безопасный leaderboard", async () => {
    const game = makeGame()
    addMixedAnswers(game)

    database
      .prepare("UPDATE options SET is_correct = 0 WHERE question_id = ?")
      .run(game.sourceQuestionId)

    const finished = await finishRequest(game)
    assert.equal(finished.response.status, 200)
    assert.equal(finished.payload.status, "finished")
    assert.deepEqual(
      finished.payload.leaderboard.map((row) => ({
        place: row.place,
        playerName: row.playerName,
        score: row.score,
      })),
      [
        { place: 1, playerName: "Анна", score: 2 },
        { place: 2, playerName: "Борис", score: 0 },
      ],
    )
    assert.equal(finished.payload.currentPlayerResult, null)
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM game_answer_scores")
        .get().count,
      4,
    )
    assert.deepEqual(
      database
        .prepare(
          `SELECT points
           FROM game_answer_scores
           WHERE game_id = ?
           ORDER BY answer_id`,
        )
        .all(game.gameId)
        .map((row) => row.points),
      [1, 1, 0, 0],
    )

    const participantResult = await request(
      `/api/rooms/${game.code}/game/results`,
      { cookie: participant.cookie },
    )
    assert.equal(participantResult.response.status, 200)
    assert.equal(participantResult.payload.currentPlayerResult.playerName, "Анна")
    assert.equal(
      participantResult.payload.leaderboard.find((row) => row.isSelf)
        .playerName,
      "Анна",
    )

    const secondResult = await request(
      `/api/rooms/${game.code}/game/results`,
      { cookie: secondParticipant.cookie },
    )
    assert.equal(secondResult.payload.currentPlayerResult.playerName, "Борис")
    assert.equal(
      secondResult.payload.leaderboard.find((row) => row.isSelf).playerName,
      "Борис",
    )

    for (const user of [outsider, otherOrganizer]) {
      const hidden = await request(
        `/api/rooms/${game.code}/game/results`,
        { cookie: user.cookie },
      )
      assert.equal(hidden.response.status, 404)
    }

    const serialized = JSON.stringify(participantResult.payload)
    assert.doesNotMatch(
      serialized,
      /is_correct|answerKey|selected|gameId|playerId|questionId|optionId|storage/i,
    )
  })

  it("не отдаёт результаты и не завершает игру до all_questions_shown", async () => {
    const game = makeGame({ allShown: false })
    const before = await request(`/api/rooms/${game.code}/game/results`, {
      cookie: organizer.cookie,
    })
    assert.equal(before.response.status, 409)
    assert.equal(before.payload.code, "RESULTS_NOT_READY")

    const finish = await request(`/api/rooms/${game.code}/game/finish`, {
      body: { progress_version: 1 },
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(finish.response.status, 409)
    assert.equal(finish.payload.code, "RESULTS_NOT_READY")
  })

  it("проверяет guest, participant, outsider и другого organizer", async () => {
    const game = makeGame()
    const guest = await request(`/api/rooms/${game.code}/game/finish`, {
      body: { progress_version: 3 },
      method: "POST",
    })
    const participantAttempt = await finishRequest(game, participant)
    const outsiderAttempt = await finishRequest(game, outsider)
    const otherOrganizerAttempt = await finishRequest(game, otherOrganizer)

    assert.equal(guest.response.status, 401)
    assert.equal(participantAttempt.response.status, 403)
    assert.equal(outsiderAttempt.response.status, 404)
    assert.equal(otherOrganizerAttempt.response.status, 404)

    const forbiddenBody = await request(
      `/api/rooms/${game.code}/game/finish?game_id=1`,
      {
        body: { progress_version: 3, score: 99 },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(forbiddenBody.response.status, 400)
  })

  it("делает повторный и конкурентный finish идемпотентными", async () => {
    const game = makeGame()
    addMixedAnswers(game)
    const [first, second] = await Promise.all([
      finishRequest(game),
      finishRequest(game),
    ])

    assert.equal(first.response.status, 200)
    assert.equal(second.response.status, 200)
    assert.deepEqual(first.payload, second.payload)
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM game_results WHERE game_id = ?")
        .get(game.gameId).count,
      2,
    )
    assert.equal(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM game_answer_scores WHERE game_id = ?",
        )
        .get(game.gameId).count,
      4,
    )
    assert.equal((await finishRequest(game)).response.status, 200)
  })

  it("откатывает повреждённый snapshot без частичных результатов", async () => {
    const game = makeGame()
    addMixedAnswers(game)
    database
      .prepare(
        `UPDATE game_options
         SET is_correct = 0
         WHERE game_question_id = ?`,
      )
      .run(game.questionIds[0])

    const finish = await finishRequest(game)
    assert.equal(finish.response.status, 409)
    assert.equal(finish.payload.code, "GAME_SNAPSHOT_INVALID")
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM game_answer_scores WHERE game_id = ?")
        .get(game.gameId).count,
      0,
    )
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM game_results WHERE game_id = ?")
        .get(game.gameId).count,
      0,
    )
    assert.deepEqual(
      database
        .prepare("SELECT status, finished_at FROM games WHERE id = ?")
        .get(game.gameId),
      { status: "active", finished_at: null },
    )
  })

  it("присваивает одинаковое первое место всем игрокам с максимальным score", async () => {
    const game = makeGame({
      players: [participant, secondParticipant, outsider],
    })
    addAnswer(game, participant, 0, [1])
    addAnswer(game, secondParticipant, 0, [1])
    const finish = await finishRequest(game)

    assert.deepEqual(
      finish.payload.leaderboard.map((row) => [
        row.playerName,
        row.score,
        row.place,
        row.isWinner,
      ]),
      [
        ["Анна", 1, 1, true],
        ["Борис", 1, 1, true],
        ["Посторонний", 0, 3, false],
      ],
    )
  })

  it("сохраняет results после повторного открытия и блокирует answer/next", async () => {
    const game = makeGame()
    addMixedAnswers(game)
    await finishRequest(game)

    const reopened = createDatabase(databasePath)
    assert.deepEqual(
      reopened
        .prepare(
          `SELECT score, place
           FROM game_results
           WHERE game_id = ?
           ORDER BY place, player_id`,
        )
        .all(game.gameId),
      [
        { score: 2, place: 1 },
        { score: 0, place: 2 },
      ],
    )
    reopened.close()

    const answerKey = database
      .prepare(
        `SELECT answer_key
         FROM game_option_answer_keys
         WHERE game_option_id = ?`,
      )
      .get(game.optionIds[2][0]).answer_key
    const answer = await request(`/api/rooms/${game.code}/game/answers`, {
      body: { answer_version: 3, option_keys: [answerKey] },
      cookie: participant.cookie,
      method: "POST",
    })
    const next = await request(
      `/api/rooms/${game.code}/game/questions/next`,
      {
        body: { progress_version: 3 },
        cookie: organizer.cookie,
        method: "POST",
      },
    )

    assert.equal(answer.response.status, 409)
    assert.equal(answer.payload.code, "GAME_FINISHED")
    assert.equal(next.response.status, 409)
    assert.equal(next.payload.code, "GAME_FINISHED")

    const gameState = await request(`/api/rooms/${game.code}/game`, {
      cookie: participant.cookie,
    })
    assert.deepEqual(Object.keys(gameState.payload).sort(), [
      "code",
      "currentQuestion",
      "finishedAt",
      "phase",
      "role",
      "status",
      "totalQuestions",
    ])
    assert.equal(gameState.payload.phase, "finished")
  })

  it("отправляет game:finished только после COMMIT и только своей игре", async () => {
    const game = makeGame()
    const otherGame = makeGame()
    const socket = await connectSocket(baseUrl, participant.cookie)
    const otherSocket = await connectSocket(baseUrl, participant.cookie)

    try {
      await subscribeToGame(socket, game.code)
      await subscribeToGame(otherSocket, otherGame.code)
      const ownEvent = waitForEvent(socket, "game:finished")
      let otherReceived = false
      otherSocket.once("game:finished", () => {
        otherReceived = true
      })

      const finished = await finishRequest(game)
      assert.equal(finished.response.status, 200)
      assert.deepEqual(await ownEvent, { code: game.code })

      const stateAtEvent = await request(
        `/api/rooms/${game.code}/game/results`,
        { cookie: participant.cookie },
      )
      assert.equal(stateAtEvent.response.status, 200)
      assert.equal(stateAtEvent.payload.status, "finished")

      await new Promise((resolve) => setTimeout(resolve, 120))
      assert.equal(otherReceived, false)

      let repeatReceived = false
      socket.once("game:finished", () => {
        repeatReceived = true
      })
      assert.equal((await finishRequest(game)).response.status, 200)
      await new Promise((resolve) => setTimeout(resolve, 120))
      assert.equal(repeatReceived, false)
    } finally {
      socket.close()
      otherSocket.close()
    }
  })
})
