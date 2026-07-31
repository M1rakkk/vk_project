import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import { io as createSocketClient } from "socket.io-client"
import { createApp } from "../src/app.js"
import { createSession, SESSION_COOKIE_NAME } from "../src/auth/sessions.js"
import { createDatabase } from "../src/db/index.js"
import { createLobbyNotifier } from "../src/realtime/lobby-notifier.js"
import { openFirstQuestion } from "../src/services/game-state.js"
import {
  attachSocketServer,
  closeSocketServer,
} from "../src/socket.js"

const PNG_FIXTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XrVjAAAAAElFTkSuQmCC",
  "base64",
)

function temporaryDirectory(prefix = "quizwave-game-question-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function removeDirectory(directory) {
  fs.rmSync(directory, { force: true, recursive: true })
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

function waitForEvent(socket, eventName, timeout = 1500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handleEvent)
      reject(new Error(`Timed out waiting for ${eventName}`))
    }, timeout)

    function handleEvent(payload) {
      clearTimeout(timer)
      resolve(payload)
    }

    socket.once(eventName, handleEvent)
  })
}

async function expectNoEvent(socket, eventName, action) {
  let received = false
  const handler = () => {
    received = true
  }

  socket.on(eventName, handler)
  await action()
  await new Promise((resolve) => setTimeout(resolve, 180))
  socket.off(eventName, handler)
  assert.equal(received, false)
}

test("миграция v8 → v9 сохраняет игру и создаёт пустое game progress", () => {
  const directory = temporaryDirectory("quizwave-v8-v9-")
  const databasePath = path.join(directory, "migration.db")
  let database = createDatabase(databasePath)

  database.exec(`
    INSERT INTO users (
      id, name, email, password_hash, role
    ) VALUES (
      1, 'Организатор', 'migration-owner@example.com', 'hash', 'organizer'
    );
    INSERT INTO users (
      id, name, email, password_hash, role
    ) VALUES (
      2, 'Участник', 'migration-player@example.com', 'hash', 'participant'
    );
    INSERT INTO quizzes (
      id,
      owner_id,
      title,
      description,
      category,
      rules,
      answer_time_seconds,
      status,
      published_at
    ) VALUES (
      1,
      1,
      'Миграционный квиз',
      'Описание',
      'IT',
      'Правила',
      30,
      'published',
      CURRENT_TIMESTAMP
    );
    INSERT INTO rooms (
      id, quiz_id, code, status, started_at
    ) VALUES (
      1, 1, 'MGR8QZ', 'lobby', NULL
    );
    INSERT INTO room_participants (
      id, room_id, user_id
    ) VALUES (
      1, 1, 2
    );
    INSERT INTO games (
      id,
      room_id,
      quiz_id,
      organizer_id,
      code,
      status,
      quiz_title_snapshot,
      answer_time_seconds_snapshot,
      current_question_index,
      started_at
    ) VALUES (
      1,
      1,
      1,
      1,
      'MGR8QZ',
      'active',
      'Миграционный квиз',
      30,
      0,
      CURRENT_TIMESTAMP
    );
    INSERT INTO game_questions (
      id, game_id, text, answer_type, position
    ) VALUES (
      1, 1, 'Snapshot-вопрос', 'single', 1
    );
    INSERT INTO game_options (
      id, game_question_id, text, is_correct, position
    ) VALUES
      (1, 1, 'Первый', 1, 1),
      (2, 1, 'Второй', 0, 2);
    INSERT INTO players (
      id, game_id, user_id, display_name
    ) VALUES (
      1, 1, 2, 'Участник'
    );
    UPDATE rooms
    SET status = 'in_progress', started_at = CURRENT_TIMESTAMP
    WHERE id = 1;

    DROP TRIGGER protect_current_game_question;
    DROP TRIGGER validate_game_progress_update;
    DROP TRIGGER validate_game_progress_insert;
    DROP TRIGGER create_game_progress;
    DROP TABLE game_progress;
    PRAGMA user_version = 8;
  `)
  database.close()

  database = createDatabase(databasePath)

  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(
    database
      .prepare(
        `SELECT current_game_question_id, first_question_opened_at
         FROM game_progress
         WHERE game_id = 1`,
      )
      .get(),
    {
      current_game_question_id: null,
      first_question_opened_at: null,
    },
  )
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM players").get().count,
    1,
  )
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM game_questions")
      .get().count,
    1,
  )
  assert.throws(() => {
    database
      .prepare(
        `UPDATE game_progress
         SET
           current_game_question_id = 999,
           first_question_opened_at = CURRENT_TIMESTAMP
         WHERE game_id = 1`,
      )
      .run()
  }, /current question must belong|FOREIGN KEY/)
  assert.throws(() => {
    database
      .prepare(
        `UPDATE game_progress
         SET first_question_opened_at = CURRENT_TIMESTAMP
         WHERE game_id = 1`,
      )
      .run()
  }, /CHECK/)
  assert.equal(database.pragma("foreign_key_check").length, 0)

  database.exec(`
    INSERT INTO game_question_windows (
      game_question_id,
      opened_at,
      deadline_at
    ) VALUES (
      1,
      CURRENT_TIMESTAMP,
      datetime(CURRENT_TIMESTAMP, '+30 seconds')
    );
    UPDATE game_progress
    SET
      current_game_question_id = 1,
      first_question_opened_at = CURRENT_TIMESTAMP,
      progress_version = 1
    WHERE game_id = 1;
  `)
  const openedAt = database
    .prepare(
      `SELECT first_question_opened_at
       FROM game_progress
       WHERE game_id = 1`,
    )
    .get().first_question_opened_at
  assert.throws(() => {
    database.prepare("DELETE FROM game_questions WHERE id = 1").run()
  }, /FOREIGN KEY/)

  database.close()
  database = createDatabase(databasePath)
  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(
    database
      .prepare(
        `SELECT current_game_question_id, first_question_opened_at
         FROM game_progress`,
      )
      .get(),
    {
      current_game_question_id: 1,
      first_question_opened_at: openedAt,
    },
  )
  database.close()
  removeDirectory(directory)
})

describe("первый вопрос запущенной игры", () => {
  let database
  let directory
  let imageDirectory
  let httpServer
  let io
  let lobbyNotifier
  let baseUrl
  let organizer
  let otherOrganizer
  let participant
  let outsider
  let departed
  const sockets = new Set()
  let sequence = 0

  function addUser(name, role) {
    sequence += 1
    const result = database
      .prepare(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES (?, ?, 'test-hash', ?)`,
      )
      .run(name, `game-question-${sequence}@example.com`, role)
    const user = {
      id: Number(result.lastInsertRowid),
      name,
      role,
    }
    const session = createSession(database, user.id)
    user.cookie = `${SESSION_COOKIE_NAME}=${session.token}`
    return user
  }

  async function request(
    url,
    { body, cookie, method = "GET" } = {},
  ) {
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
    const contentType = response.headers.get("content-type") || ""
    const payload = contentType.startsWith("application/json")
      ? await response.json()
      : Buffer.from(await response.arrayBuffer())

    return { payload, response }
  }

  function makeGame({
    code,
    firstType = "single",
    image = false,
    owner = organizer,
    players = [participant],
    status = "in_progress",
  }) {
    const quizResult = database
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
         )
         VALUES (?, ?, 'Исходное описание', 'IT', 'Правила', 25, 'published', CURRENT_TIMESTAMP)`,
      )
      .run(owner.id, `Квиз ${code}`)
    const quizId = Number(quizResult.lastInsertRowid)
    const sourceQuestion = database
      .prepare(
        `INSERT INTO questions (
           quiz_id, text, answer_type, position
         ) VALUES (?, 'Исходный вопрос', 'single', 1)`,
      )
      .run(quizId)
    database
      .prepare(
        `INSERT INTO options (
           question_id, text, is_correct, position
         ) VALUES (?, ?, ?, ?)`,
      )
      .run(Number(sourceQuestion.lastInsertRowid), "Source A", 1, 1)
    database
      .prepare(
        `INSERT INTO options (
           question_id, text, is_correct, position
         ) VALUES (?, ?, ?, ?)`,
      )
      .run(Number(sourceQuestion.lastInsertRowid), "Source B", 0, 2)

    const roomResult = database
      .prepare(
        `INSERT INTO rooms (quiz_id, code, status)
         VALUES (?, ?, 'lobby')`,
      )
      .run(quizId, code)
    const roomId = Number(roomResult.lastInsertRowid)

    for (const player of players) {
      database
        .prepare(
          `INSERT INTO room_participants (room_id, user_id)
           VALUES (?, ?)`,
        )
        .run(roomId, player.id)
    }

    database
      .prepare(
        `INSERT INTO room_participants (
           room_id, user_id, left_at
         ) VALUES (?, ?, CURRENT_TIMESTAMP)`,
      )
      .run(roomId, departed.id)

    if (status !== "in_progress") {
      if (status === "cancelled") {
        database
          .prepare(
            `UPDATE rooms
             SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
          )
          .run(roomId)
      }

      return { code, quizId, roomId, sourceQuestionId: Number(sourceQuestion.lastInsertRowid) }
    }

    const gameResult = database
      .prepare(
        `INSERT INTO games (
           room_id,
           quiz_id,
           organizer_id,
           code,
           status,
           quiz_title_snapshot,
           quiz_description_snapshot,
           quiz_category_snapshot,
           rules_snapshot,
           answer_time_seconds_snapshot,
           started_at
         )
         VALUES (?, ?, ?, ?, 'active', ?, 'Snapshot-описание', 'IT', 'Snapshot-правила', 25, CURRENT_TIMESTAMP)`,
      )
      .run(roomId, quizId, owner.id, code, `Snapshot ${code}`)
    const gameId = Number(gameResult.lastInsertRowid)
    const filename = image
      ? `${String(sequence + gameId).padStart(8, "1")}-1111-4111-8111-111111111111.png`
      : null

    if (filename) {
      fs.writeFileSync(path.join(imageDirectory, filename), PNG_FIXTURE)
    }

    const firstQuestionResult = database
      .prepare(
        `INSERT INTO game_questions (
           game_id,
           text,
           answer_type,
           position,
           image_filename,
           image_mime_type,
           image_size_bytes
         ) VALUES (?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        gameId,
        `Первый snapshot-вопрос ${code}`,
        firstType,
        filename,
        filename ? "image/png" : null,
        filename ? PNG_FIXTURE.length : null,
      )
    const firstQuestionId = Number(firstQuestionResult.lastInsertRowid)
    const firstOptions =
      firstType === "multiple"
        ? [
            ["Третий вариант", 1, 3],
            ["Первый вариант", 1, 1],
            ["Второй вариант", 0, 2],
          ]
        : [
            ["Второй вариант", 0, 2],
            ["Первый вариант", 1, 1],
          ]

    for (const [text, isCorrect, position] of firstOptions) {
      database
        .prepare(
          `INSERT INTO game_options (
             game_question_id, text, is_correct, position
           ) VALUES (?, ?, ?, ?)`,
        )
        .run(firstQuestionId, text, isCorrect, position)
    }

    const secondQuestionResult = database
      .prepare(
        `INSERT INTO game_questions (
           game_id, text, answer_type, position
         ) VALUES (?, 'Второй snapshot-вопрос', 'multiple', 2)`,
      )
      .run(gameId)
    const secondQuestionId = Number(secondQuestionResult.lastInsertRowid)

    for (const [text, isCorrect, position] of [
      ["A", 1, 1],
      ["B", 1, 2],
      ["C", 0, 3],
    ]) {
      database
        .prepare(
          `INSERT INTO game_options (
             game_question_id, text, is_correct, position
           ) VALUES (?, ?, ?, ?)`,
        )
        .run(secondQuestionId, text, isCorrect, position)
    }

    for (const player of players) {
      database
        .prepare(
          `INSERT INTO players (
             game_id, user_id, display_name
           ) VALUES (?, ?, ?)`,
        )
        .run(gameId, player.id, player.name)
    }

    database
      .prepare(
        `UPDATE rooms
         SET status = 'in_progress', started_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
      )
      .run(roomId)

    return {
      code,
      filename,
      firstQuestionId,
      gameId,
      quizId,
      roomId,
      sourceQuestionId: Number(sourceQuestion.lastInsertRowid),
    }
  }

  function socketClient(user, spoof = {}) {
    const socket = createSocketClient(baseUrl, {
      auth: spoof,
      autoConnect: false,
      extraHeaders: { cookie: user.cookie },
      forceNew: true,
      query: spoof,
      reconnection: false,
      transports: ["websocket"],
      withCredentials: true,
    })
    sockets.add(socket)
    return socket
  }

  function connect(socket) {
    return new Promise((resolve, reject) => {
      socket.once("connect", () => resolve(socket))
      socket.once("connect_error", reject)
      socket.connect()
    })
  }

  function subscribeGame(socket, code) {
    return new Promise((resolve, reject) => {
      socket.timeout(1500).emit(
        "game:subscribe",
        { code },
        (timeoutError, acknowledgement) => {
          if (timeoutError) {
            reject(timeoutError)
            return
          }

          resolve(acknowledgement)
        },
      )
    })
  }

  before(async () => {
    directory = temporaryDirectory()
    imageDirectory = path.join(directory, "question-images")
    database = createDatabase(path.join(directory, "game-question.db"))
    lobbyNotifier = createLobbyNotifier()
    const app = createApp({
      database,
      clientOrigin: "http://localhost:5173",
      isProduction: false,
      lobbyNotifier,
      questionImageDirectory: imageDirectory,
    })
    httpServer = createServer(app)
    io = attachSocketServer({
      clientOrigin: "http://localhost:5173",
      database,
      httpServer,
      lobbyNotifier,
    })
    await listen(httpServer)
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`

    organizer = addUser("Организатор", "organizer")
    otherOrganizer = addUser("Другой организатор", "organizer")
    participant = addUser("Анна Участник", "participant")
    outsider = addUser("Посторонний участник", "participant")
    departed = addUser("Вышедший участник", "participant")
  })

  after(async () => {
    for (const socket of sockets) {
      socket.removeAllListeners()
      socket.disconnect()
    }

    await closeSocketServer(io, lobbyNotifier)
    await closeHttpServer(httpServer)
    database.close()
    removeDirectory(directory)
  })

  it("возвращает ожидание только owner и постоянному player", async () => {
    const game = makeGame({ code: "WATTQ2" })

    const guest = await request(`/api/rooms/${game.code}/game`)
    assert.equal(guest.response.status, 401)

    const owner = await request(`/api/rooms/${game.code}/game`, {
      cookie: organizer.cookie,
    })
    assert.equal(owner.response.status, 200)
    assert.deepEqual(owner.payload, {
      code: game.code,
      currentQuestion: null,
      phase: "waiting_for_first_question",
      role: "organizer",
      status: "in_progress",
      totalQuestions: 2,
    })

    const player = await request(`/api/rooms/${game.code}/game`, {
      cookie: participant.cookie,
    })
    assert.equal(player.response.status, 200)
    assert.equal(player.payload.role, "participant")

    database
      .prepare(
        `INSERT INTO room_participants (room_id, user_id)
         VALUES (?, ?)`,
      )
      .run(game.roomId, outsider.id)

    for (const user of [outsider, departed, otherOrganizer]) {
      const denied = await request(`/api/rooms/${game.code}/game`, {
        cookie: user.cookie,
      })
      assert.equal(denied.response.status, 404)
      assert.equal(denied.payload.code, "ROOM_NOT_FOUND")
    }
  })

  it("владелец открывает первый snapshot-вопрос без правильных ответов и id", async () => {
    const game = makeGame({ code: "QPENQ2" })
    database
      .prepare("UPDATE questions SET text = 'Изменённый source' WHERE id = ?")
      .run(game.sourceQuestionId)

    const opened = await request(
      `/api/rooms/%20${game.code.toLowerCase()}%20/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )

    assert.equal(opened.response.status, 200)
    assert.equal(opened.payload.phase, "question_open")
    assert.equal(opened.payload.currentQuestion.number, 1)
    assert.equal(opened.payload.currentQuestion.type, "single")
    assert.equal(
      opened.payload.currentQuestion.text,
      `Первый snapshot-вопрос ${game.code}`,
    )
    assert.deepEqual(
      opened.payload.currentQuestion.options,
      [
        { position: 1, text: "Первый вариант" },
        { position: 2, text: "Второй вариант" },
      ],
    )

    const serialized = JSON.stringify(opened.payload)
    for (const forbidden of [
      "is_correct",
      "isCorrect",
      "game_id",
      "question_id",
      "option_id",
      "storage",
      "filename",
      "Изменённый source",
    ]) {
      assert.equal(serialized.includes(forbidden), false)
    }

    const organizerView = await request(`/api/rooms/${game.code}/game`, {
      cookie: organizer.cookie,
    })
    assert.equal(JSON.stringify(organizerView.payload).includes("correct"), false)
  })

  it("сохраняет multiple и сортирует варианты по snapshot position", async () => {
    const game = makeGame({ code: "MULTQ2", firstType: "multiple" })
    const opened = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )

    assert.equal(opened.response.status, 200)
    assert.equal(opened.payload.currentQuestion.type, "multiple")
    assert.deepEqual(
      opened.payload.currentQuestion.options.map((option) => option.position),
      [1, 2, 3],
    )
    assert.deepEqual(
      opened.payload.currentQuestion.options.map((option) => option.text),
      ["Первый вариант", "Второй вариант", "Третий вариант"],
    )
  })

  it("проверяет POST-права, фазу комнаты, игру и запрещённые поля", async () => {
    const game = makeGame({ code: "R7GHT2" })
    const lobby = makeGame({ code: "L9BBQ2", status: "lobby" })
    const cancelled = makeGame({ code: "CANCQ2", status: "cancelled" })

    const guest = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      { method: "POST" },
    )
    assert.equal(guest.response.status, 401)

    const participantDenied = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      { cookie: participant.cookie, method: "POST" },
    )
    assert.equal(participantDenied.response.status, 403)

    const otherDenied = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      { cookie: otherOrganizer.cookie, method: "POST" },
    )
    assert.equal(otherDenied.response.status, 404)

    for (const room of [lobby, cancelled]) {
      const denied = await request(
        `/api/rooms/${room.code}/game/questions/first`,
        { cookie: organizer.cookie, method: "POST" },
      )
      assert.equal(denied.response.status, 409)
      assert.equal(denied.payload.code, "GAME_NOT_IN_PROGRESS")
    }

    for (const body of [
      { question_id: 1 },
      { position: 1 },
      { status: "question_open" },
      { opened_at: "now" },
      { snapshot: {} },
    ]) {
      const denied = await request(
        `/api/rooms/${game.code}/game/questions/first`,
        {
          body,
          cookie: organizer.cookie,
          method: "POST",
        },
      )
      assert.equal(denied.response.status, 400)
      assert.equal(denied.payload.code, "UNEXPECTED_FIELDS")
    }

    const missingGame = makeGame({ code: "M7SSQ2" })
    database.prepare("DELETE FROM games WHERE id = ?").run(missingGame.gameId)
    const missing = await request(
      `/api/rooms/${missingGame.code}/game/questions/first`,
      { cookie: organizer.cookie, method: "POST" },
    )
    assert.equal(missing.response.status, 409)
    assert.equal(missing.payload.code, "GAME_NOT_FOUND")
  })

  it("отклоняет пустой и повреждённый snapshot без перехода", async () => {
    const empty = makeGame({ code: "EMPTY2" })
    database
      .prepare("DELETE FROM game_questions WHERE game_id = ?")
      .run(empty.gameId)
    const emptyResult = await request(
      `/api/rooms/${empty.code}/game/questions/first`,
      { cookie: organizer.cookie, method: "POST" },
    )
    assert.equal(emptyResult.response.status, 409)
    assert.equal(emptyResult.payload.code, "GAME_SNAPSHOT_INVALID")

    const broken = makeGame({ code: "BR9KQ2" })
    database
      .prepare(
        `DELETE FROM game_options
         WHERE game_question_id = ? AND position = 2`,
      )
      .run(broken.firstQuestionId)
    const socket = socketClient(organizer)
    await connect(socket)
    assert.equal((await subscribeGame(socket, broken.code)).ok, true)
    await expectNoEvent(
      socket,
      "game:question_changed",
      async () => {
        const brokenResult = await request(
          `/api/rooms/${broken.code}/game/questions/first`,
          { cookie: organizer.cookie, method: "POST" },
        )
        assert.equal(brokenResult.response.status, 409)
      },
    )
    assert.deepEqual(
      database
        .prepare(
          `SELECT current_game_question_id, first_question_opened_at
           FROM game_progress WHERE game_id = ?`,
        )
        .get(broken.gameId),
      {
        current_game_question_id: null,
        first_question_opened_at: null,
      },
    )
  })

  it("повторный и параллельный POST идемпотентны и сохраняют время", async () => {
    const game = makeGame({ code: "7DEMQ2" })
    const [first, second] = await Promise.all([
      request(`/api/rooms/${game.code}/game/questions/first`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${game.code}/game/questions/first`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])
    assert.equal(first.response.status, 200)
    assert.equal(second.response.status, 200)
    assert.deepEqual(first.payload.currentQuestion, second.payload.currentQuestion)

    const progress = database
      .prepare(
        `SELECT current_game_question_id, first_question_opened_at
         FROM game_progress WHERE game_id = ?`,
      )
      .get(game.gameId)
    const repeated = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      { cookie: organizer.cookie, method: "POST" },
    )
    const after = database
      .prepare(
        `SELECT current_game_question_id, first_question_opened_at
         FROM game_progress WHERE game_id = ?`,
      )
      .get(game.gameId)

    assert.equal(repeated.response.status, 200)
    assert.deepEqual(after, progress)
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM games WHERE room_id = ?")
        .get(game.roomId).count,
      1,
    )
  })

  it("ошибка записи откатывает транзакцию, а ошибка notifier не откатывает COMMIT", async () => {
    const rollback = makeGame({ code: "R9LLQ2" })
    const room = database
      .prepare(
        `SELECT
           rooms.*,
           quizzes.owner_id,
           quizzes.title AS quiz_title
         FROM rooms
         INNER JOIN quizzes ON quizzes.id = rooms.quiz_id
         WHERE rooms.id = ?`,
      )
      .get(rollback.roomId)

    assert.throws(() => {
      openFirstQuestion({
        database,
        ownerId: organizer.id,
        room,
        writeProgress() {
          throw new Error("injected write error")
        },
      })
    }, /injected write error/)
    assert.deepEqual(
      database
        .prepare(
          `SELECT current_game_question_id, first_question_opened_at
           FROM game_progress WHERE game_id = ?`,
        )
        .get(rollback.gameId),
      {
        current_game_question_id: null,
        first_question_opened_at: null,
      },
    )

    const committed = makeGame({ code: "N9T7Q2" })
    const originalNotify = lobbyNotifier.notifyQuestionChanged
    lobbyNotifier.notifyQuestionChanged = () => {
      throw new Error("injected notifier error")
    }

    try {
      const result = await request(
        `/api/rooms/${committed.code}/game/questions/first`,
        { cookie: organizer.cookie, method: "POST" },
      )
      assert.equal(result.response.status, 200)
    } finally {
      lobbyNotifier.notifyQuestionChanged = originalNotify
    }

    assert.notEqual(
      database
        .prepare(
          `SELECT current_game_question_id
           FROM game_progress WHERE game_id = ?`,
        )
        .get(committed.gameId).current_game_question_id,
      null,
    )
  })

  it("защищённо выдаёт snapshot-изображение только owner и player", async () => {
    const game = makeGame({ code: "7M4GQ2", image: true })
    const opened = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      { cookie: organizer.cookie, method: "POST" },
    )
    const imageUrl = opened.payload.currentQuestion.imageUrl

    assert.equal(
      imageUrl,
      `/api/rooms/${game.code}/game/current-question/image`,
    )
    assert.equal(imageUrl.includes(game.filename), false)
    assert.equal(imageUrl.includes(".."), false)

    for (const user of [organizer, participant]) {
      const image = await request(imageUrl, { cookie: user.cookie })
      assert.equal(image.response.status, 200)
      assert.equal(image.response.headers.get("content-type"), "image/png")
      assert.equal(
        image.response.headers.get("x-content-type-options"),
        "nosniff",
      )
      assert.deepEqual(image.payload, PNG_FIXTURE)
    }

    const denied = await request(imageUrl, { cookie: outsider.cookie })
    assert.equal(denied.response.status, 404)
    assert.equal(denied.payload.code, "ROOM_NOT_FOUND")

    fs.unlinkSync(path.join(imageDirectory, game.filename))
    const missing = await request(imageUrl, { cookie: organizer.cookie })
    assert.equal(missing.response.status, 404)
    assert.equal(missing.payload.code, "GAME_IMAGE_NOT_FOUND")
  })

  it("game subscription проверяет players, изолирует комнаты и не доверяет spoofing", async () => {
    const main = makeGame({ code: "S9CKQ2" })
    const other = makeGame({
      code: "9THRQ2",
      owner: otherOrganizer,
      players: [outsider],
    })
    const ownerSocket = socketClient(organizer)
    const playerSocket = socketClient(participant)
    const outsiderSocket = socketClient(outsider, {
      role: "organizer",
      user_id: organizer.id,
    })
    const otherSocket = socketClient(otherOrganizer)
    await Promise.all([
      connect(ownerSocket),
      connect(playerSocket),
      connect(outsiderSocket),
      connect(otherSocket),
    ])

    assert.equal((await subscribeGame(ownerSocket, main.code)).ok, true)
    assert.equal((await subscribeGame(ownerSocket, main.code)).ok, true)
    assert.equal((await subscribeGame(playerSocket, main.code)).ok, true)
    assert.equal((await subscribeGame(outsiderSocket, main.code)).ok, false)
    assert.equal((await subscribeGame(otherSocket, main.code)).ok, false)
    assert.equal((await subscribeGame(otherSocket, other.code)).ok, true)

    let otherReceived = false
    otherSocket.on("game:question_changed", () => {
      otherReceived = true
    })
    const eventPromise = waitForEvent(
      playerSocket,
      "game:question_changed",
    )
    const opened = await request(
      `/api/rooms/${main.code}/game/questions/first`,
      { cookie: organizer.cookie, method: "POST" },
    )
    const event = await eventPromise
    const stateAtEvent = await request(`/api/rooms/${main.code}/game`, {
      cookie: participant.cookie,
    })

    assert.equal(opened.response.status, 200)
    assert.deepEqual(event, { code: main.code })
    assert.equal(Object.keys(event).length, 1)
    assert.equal(stateAtEvent.payload.phase, "question_open")
    assert.equal(otherReceived, false)
  })

  it("параллельные POST создают один realtime-переход", async () => {
    const game = makeGame({ code: "PARAQ2" })
    const socket = socketClient(participant)
    await connect(socket)
    assert.equal((await subscribeGame(socket, game.code)).ok, true)

    let events = 0
    socket.on("game:question_changed", () => {
      events += 1
    })
    const firstEvent = waitForEvent(socket, "game:question_changed")
    const results = await Promise.all([
      request(`/api/rooms/${game.code}/game/questions/first`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${game.code}/game/questions/first`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])
    await firstEvent
    await new Promise((resolve) => setTimeout(resolve, 180))

    assert.deepEqual(
      results.map((result) => result.response.status),
      [200, 200],
    )
    assert.equal(events, 1)
  })

  it("не отправляет повторное событие и поддерживает reconnect/unsubscribe", async () => {
    const game = makeGame({ code: "REC9Q2" })
    let socket = socketClient(participant)
    await connect(socket)
    assert.equal((await subscribeGame(socket, game.code)).ok, true)
    socket.disconnect()

    socket = socketClient(participant)
    await connect(socket)
    assert.equal((await subscribeGame(socket, game.code)).ok, true)
    await new Promise((resolve, reject) => {
      socket.timeout(1500).emit(
        "game:unsubscribe",
        { code: game.code },
        (timeoutError, result) => {
          if (timeoutError) {
            reject(timeoutError)
            return
          }

          assert.equal(result.ok, true)
          resolve()
        },
      )
    })

    await expectNoEvent(socket, "game:question_changed", async () => {
      const opened = await request(
        `/api/rooms/${game.code}/game/questions/first`,
        { cookie: organizer.cookie, method: "POST" },
      )
      assert.equal(opened.response.status, 200)
    })

    const subscribed = socketClient(participant)
    await connect(subscribed)
    assert.equal((await subscribeGame(subscribed, game.code)).ok, true)
    await expectNoEvent(
      subscribed,
      "game:question_changed",
      async () => {
        const repeated = await request(
          `/api/rooms/${game.code}/game/questions/first`,
          { cookie: organizer.cookie, method: "POST" },
        )
        assert.equal(repeated.response.status, 200)
      },
    )
  })
})
