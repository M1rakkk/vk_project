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
import { createGame } from "../src/queries/games.js"
import { createGameDeadlineScheduler } from "../src/realtime/game-deadline-scheduler.js"
import { createLobbyNotifier } from "../src/realtime/lobby-notifier.js"
import { openNextQuestion } from "../src/services/game-state.js"
import {
  attachSocketServer,
  closeSocketServer,
} from "../src/socket.js"

const PNG_FIXTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XrVjAAAAAElFTkSuQmCC",
  "base64",
)

function temporaryDirectory(prefix = "quizwave-game-timing-") {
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
  await new Promise((resolve) => setTimeout(resolve, 160))
  socket.off(eventName, handler)
  assert.equal(received, false)
}

test("миграция v9 → v10 сохраняет данные и восстанавливает timing открытого вопроса", () => {
  const directory = temporaryDirectory("quizwave-v9-v10-")
  const databasePath = path.join(directory, "migration.db")
  let database = createDatabase(databasePath)

  database.exec(`
    INSERT INTO users (
      id, name, email, password_hash, role
    ) VALUES
      (1, 'Организатор', 'v10-owner@example.com', 'hash', 'organizer'),
      (2, 'Участник', 'v10-player@example.com', 'hash', 'participant');

    INSERT INTO sessions (
      token_hash, user_id, expires_at
    ) VALUES (
      'v10-session',
      1,
      '2099-01-01T00:00:00.000Z'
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
    ) VALUES
      (
        1,
        1,
        'Квиз миграции',
        'Описание',
        'IT',
        'Правила',
        17,
        'published',
        '2025-01-01T00:00:00.000Z'
      ),
      (
        2,
        1,
        'Второй квиз миграции',
        'Описание',
        'IT',
        'Правила',
        17,
        'published',
        '2025-01-01T00:00:00.000Z'
      );

    INSERT INTO rooms (
      id, quiz_id, code, status
    ) VALUES
      (1, 1, 'MGR9Q2', 'lobby'),
      (2, 2, 'MGR9Q3', 'lobby');

    INSERT INTO room_participants (
      room_id, user_id
    ) VALUES
      (1, 2),
      (2, 2);

    INSERT INTO games (
      id,
      room_id,
      quiz_id,
      organizer_id,
      code,
      status,
      quiz_title_snapshot,
      answer_time_seconds_snapshot,
      started_at
    ) VALUES
      (
        1,
        1,
        1,
        1,
        'MGR9Q2',
        'active',
        'Snapshot ожидания',
        17,
        '2025-01-01T00:00:00.000Z'
      ),
      (
        2,
        2,
        2,
        1,
        'MGR9Q3',
        'active',
        'Snapshot открытого вопроса',
        17,
        '2025-01-01T00:00:00.000Z'
      );

    INSERT INTO game_questions (
      id, game_id, text, answer_type, position
    ) VALUES
      (1, 1, 'Ожидающий вопрос', 'single', 1),
      (2, 2, 'Открытый вопрос', 'single', 1);

    INSERT INTO game_options (
      game_question_id, text, is_correct, position
    ) VALUES
      (1, 'A', 1, 1),
      (1, 'B', 0, 2),
      (2, 'A', 1, 1),
      (2, 'B', 0, 2);

    INSERT INTO players (
      game_id, user_id, display_name
    ) VALUES
      (1, 2, 'Участник'),
      (2, 2, 'Участник');

    UPDATE rooms
    SET
      status = 'in_progress',
      started_at = '2025-01-01T00:00:00.000Z'
    WHERE id IN (1, 2);

    INSERT INTO game_question_windows (
      game_question_id,
      opened_at,
      deadline_at
    ) VALUES (
      2,
      '2025-01-01T00:00:10.000Z',
      '2025-01-01T00:00:27.000Z'
    );

    UPDATE game_progress
    SET
      current_game_question_id = 2,
      first_question_opened_at = '2025-01-01T00:00:10.000Z',
      progress_version = 1
    WHERE game_id = 2;

    DROP TRIGGER validate_game_progress_update;
    DROP TRIGGER validate_game_progress_insert;
    DROP TRIGGER create_game_progress;
    DROP TRIGGER protect_current_game_question;
    DROP TABLE game_question_windows;

    CREATE TABLE game_progress_v9 (
      game_id INTEGER PRIMARY KEY,
      current_game_question_id INTEGER UNIQUE,
      first_question_opened_at TEXT,
      CHECK (
        (
          current_game_question_id IS NULL
          AND first_question_opened_at IS NULL
        )
        OR (
          typeof(current_game_question_id) = 'integer'
          AND typeof(first_question_opened_at) = 'text'
          AND length(first_question_opened_at) > 0
        )
      ),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
      FOREIGN KEY (current_game_question_id)
        REFERENCES game_questions(id) ON DELETE RESTRICT
    );

    INSERT INTO game_progress_v9 (
      game_id,
      current_game_question_id,
      first_question_opened_at
    )
    SELECT
      game_id,
      current_game_question_id,
      first_question_opened_at
    FROM game_progress;

    DROP TABLE game_progress;
    ALTER TABLE game_progress_v9 RENAME TO game_progress;

    CREATE TRIGGER create_game_progress
    AFTER INSERT ON games
    BEGIN
      INSERT INTO game_progress (game_id) VALUES (NEW.id);
    END;

    CREATE TRIGGER protect_current_game_question
    BEFORE UPDATE OF game_id ON game_questions
    WHEN EXISTS (
      SELECT 1
      FROM game_progress
      WHERE game_progress.current_game_question_id = OLD.id
    )
    BEGIN
      SELECT RAISE(ABORT, 'current question cannot leave its game snapshot');
    END;

    PRAGMA user_version = 9;
  `)

  database.close()
  database = createDatabase(databasePath)

  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(
    database
      .prepare(
        `SELECT
           game_id,
           current_game_question_id,
           first_question_opened_at,
           progress_version
         FROM game_progress
         ORDER BY game_id`,
      )
      .all(),
    [
      {
        game_id: 1,
        current_game_question_id: null,
        first_question_opened_at: null,
        progress_version: 0,
      },
      {
        game_id: 2,
        current_game_question_id: 2,
        first_question_opened_at: "2025-01-01T00:00:10.000Z",
        progress_version: 1,
      },
    ],
  )
  assert.deepEqual(
    database
      .prepare(
        `SELECT game_question_id, opened_at, deadline_at
         FROM game_question_windows`,
      )
      .get(),
    {
      game_question_id: 2,
      opened_at: "2025-01-01T00:00:10.000Z",
      deadline_at: "2025-01-01T00:00:27.000Z",
    },
  )
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM players").get().count,
    2,
  )
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM sessions").get().count,
    1,
  )
  assert.throws(() => {
    database
      .prepare(
        `INSERT INTO game_question_windows (
           game_question_id, opened_at, deadline_at
         ) VALUES (2, '2025-01-01T00:00:10.000Z', '2025-01-01T00:00:30.000Z')`,
      )
      .run()
  }, /UNIQUE/)
  assert.throws(() => {
    database
      .prepare(
        `INSERT INTO game_question_windows (
           game_question_id, opened_at, deadline_at
         ) VALUES (999, '2025-01-01T00:00:10.000Z', '2025-01-01T00:00:30.000Z')`,
      )
      .run()
  }, /FOREIGN KEY/)
  assert.throws(() => {
    database
      .prepare(
        `INSERT INTO quizzes (
           owner_id, title, category, answer_time_seconds
         ) VALUES (1, 'Плохой квиз', 'IT', 301)`,
      )
      .run()
  }, /invalid quiz metadata|CHECK/)
  assert.throws(() => {
    database
      .prepare(
        `UPDATE game_progress
         SET progress_version = 2
         WHERE game_id = 2`,
      )
      .run()
  }, /current question must belong/)
  assert.equal(
    database.pragma("integrity_check", { simple: true }),
    "ok",
  )
  assert.equal(database.pragma("foreign_key_check").length, 0)

  database.close()
  database = createDatabase(databasePath)
  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.equal(
    database
      .prepare(
        `SELECT deadline_at
         FROM game_question_windows
         WHERE game_question_id = 2`,
      )
      .get().deadline_at,
    "2025-01-01T00:00:27.000Z",
  )
  database.close()
  removeDirectory(directory)
})

describe("серверные окна вопросов и последовательный переход", () => {
  let baseUrl
  let database
  let databasePath
  let directory
  let gameDeadlineScheduler
  let httpServer
  let imageDirectory
  let io
  let lobbyNotifier
  let nowMilliseconds
  let organizer
  let otherOrganizer
  let outsider
  let participant
  let sequence = 0
  const scheduledTimers = []
  const sockets = new Set()

  function clock() {
    return new Date(nowMilliseconds)
  }

  function fakeSetTimer(callback, delay) {
    const timer = {
      callback,
      cleared: false,
      delay,
      fired: false,
      unref() {},
    }
    scheduledTimers.push(timer)
    return timer
  }

  function fakeClearTimer(timer) {
    timer.cleared = true
  }

  function runLatestTimer() {
    const timer = [...scheduledTimers]
      .reverse()
      .find((candidate) => !candidate.cleared && !candidate.fired)

    assert.ok(timer, "ожидался активный deadline-таймер")
    timer.fired = true
    timer.callback()
  }

  function addUser(name, role) {
    sequence += 1
    const result = database
      .prepare(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES (?, ?, 'test-hash', ?)`,
      )
      .run(name, `timing-${sequence}@example.com`, role)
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
    duration = 5,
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
         VALUES (?, ?, 'Описание', 'IT', 'Правила', ?, 'published', ?)`,
      )
      .run(
        owner.id,
        `Квиз ${code}`,
        duration,
        new Date(nowMilliseconds).toISOString(),
      )
    const quizId = Number(quizResult.lastInsertRowid)
    const sourceQuestion = database
      .prepare(
        `INSERT INTO questions (
           quiz_id, text, answer_type, position
         ) VALUES (?, 'Исходный вопрос', 'single', 1)`,
      )
      .run(quizId)
    const sourceQuestionId = Number(sourceQuestion.lastInsertRowid)

    for (const [text, correct, position] of [
      ["Source A", 1, 1],
      ["Source B", 0, 2],
    ]) {
      database
        .prepare(
          `INSERT INTO options (
             question_id, text, is_correct, position
           ) VALUES (?, ?, ?, ?)`,
        )
        .run(sourceQuestionId, text, correct, position)
    }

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

    if (status !== "in_progress") {
      if (status === "cancelled") {
        database
          .prepare(
            `UPDATE rooms
             SET
               status = 'cancelled',
               cancelled_at = ?
             WHERE id = ?`,
          )
          .run(new Date(nowMilliseconds).toISOString(), roomId)
      }

      return { code, quizId, roomId }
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
           answer_time_seconds_snapshot,
           started_at
         )
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        roomId,
        quizId,
        owner.id,
        code,
        `Snapshot ${code}`,
        duration,
        new Date(nowMilliseconds).toISOString(),
      )
    const gameId = Number(gameResult.lastInsertRowid)
    const imageFilename =
      `${String(sequence + gameId).padStart(8, "2")}-2222-4222-8222-222222222222.png`

    fs.writeFileSync(path.join(imageDirectory, imageFilename), PNG_FIXTURE)

    const questions = [
      {
        image: null,
        position: 1,
        text: `Первый snapshot ${code}`,
        type: "single",
        options: [
          ["Первый", 1, 1],
          ["Второй", 0, 2],
        ],
      },
      {
        image: imageFilename,
        position: 2,
        text: `Второй snapshot ${code}`,
        type: "multiple",
        options: [
          ["Третий", 0, 3],
          ["Первый", 1, 1],
          ["Второй", 1, 2],
        ],
      },
      {
        image: null,
        position: 3,
        text: `Третий snapshot ${code}`,
        type: "single",
        options: [
          ["Да", 1, 1],
          ["Нет", 0, 2],
        ],
      },
    ]
    const questionIds = []

    for (const question of questions) {
      const result = database
        .prepare(
          `INSERT INTO game_questions (
             game_id,
             text,
             answer_type,
             position,
             image_filename,
             image_mime_type,
             image_size_bytes
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          gameId,
          question.text,
          question.type,
          question.position,
          question.image,
          question.image ? "image/png" : null,
          question.image ? PNG_FIXTURE.length : null,
        )
      const questionId = Number(result.lastInsertRowid)
      questionIds.push(questionId)

      for (const [text, correct, position] of question.options) {
        database
          .prepare(
            `INSERT INTO game_options (
               game_question_id, text, is_correct, position
             ) VALUES (?, ?, ?, ?)`,
          )
          .run(questionId, text, correct, position)
      }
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
         SET
           status = 'in_progress',
           started_at = ?
         WHERE id = ?`,
      )
      .run(new Date(nowMilliseconds).toISOString(), roomId)

    return {
      code,
      gameId,
      imageFilename,
      questionIds,
      quizId,
      roomId,
      sourceQuestionId,
    }
  }

  function socketClient(user) {
    const socket = createSocketClient(baseUrl, {
      autoConnect: false,
      extraHeaders: { cookie: user.cookie },
      forceNew: true,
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
    databasePath = path.join(directory, "game-timing.db")
    imageDirectory = path.join(directory, "question-images")
    database = createDatabase(databasePath)
    nowMilliseconds = Date.parse("2026-03-01T12:00:00.000Z")
    lobbyNotifier = createLobbyNotifier()
    gameDeadlineScheduler = createGameDeadlineScheduler({
      clearTimer: fakeClearTimer,
      clock,
      database,
      lobbyNotifier,
      setTimer: fakeSetTimer,
    })
    const app = createApp({
      clock,
      database,
      gameDeadlineScheduler,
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
    participant = addUser("Участник", "participant")
    outsider = addUser("Посторонний", "participant")
  })

  after(async () => {
    for (const socket of sockets) {
      socket.removeAllListeners()
      socket.disconnect()
    }

    gameDeadlineScheduler.stop()
    await closeSocketServer(io, lobbyNotifier)
    await closeHttpServer(httpServer)
    database.close()
    removeDirectory(directory)
  })

  it("поддерживает default 30, границы 5/300 и строгую валидацию duration", async () => {
    const baseQuiz = {
      title: "Квиз времени",
      description: "",
      category: "IT",
      rules: "",
    }
    const defaultResult = await request("/api/quizzes", {
      body: baseQuiz,
      cookie: organizer.cookie,
      method: "POST",
    })

    assert.equal(defaultResult.response.status, 201)
    assert.equal(defaultResult.payload.quiz.answerTimeSeconds, 30)

    for (const duration of [5, 300]) {
      const accepted = await request("/api/quizzes", {
        body: {
          ...baseQuiz,
          title: `Квиз ${duration} секунд`,
          answerTimeSeconds: duration,
        },
        cookie: organizer.cookie,
        method: "POST",
      })
      assert.equal(accepted.response.status, 201)
      assert.equal(accepted.payload.quiz.answerTimeSeconds, duration)
    }

    for (const duration of [4, 301, 10.5, "30", true, null]) {
      const denied = await request("/api/quizzes", {
        body: {
          ...baseQuiz,
          title: `Некорректный ${String(duration)}`,
          answerTimeSeconds: duration,
        },
        cookie: organizer.cookie,
        method: "POST",
      })
      assert.equal(denied.response.status, 400)
    }
  })

  it("копирует duration в game snapshot и не читает его из изменённого квиза", () => {
    const quizResult = database
      .prepare(
        `INSERT INTO quizzes (
           owner_id,
           title,
           category,
           answer_time_seconds
         ) VALUES (?, 'Snapshot duration', 'IT', 41)`,
      )
      .run(organizer.id)
    const quizId = Number(quizResult.lastInsertRowid)
    const roomResult = database
      .prepare(
        `INSERT INTO rooms (quiz_id, code)
         VALUES (?, 'DUR4Q2')`,
      )
      .run(quizId)
    const roomId = Number(roomResult.lastInsertRowid)
    const quiz = database
      .prepare("SELECT * FROM quizzes WHERE id = ?")
      .get(quizId)
    const room = database
      .prepare("SELECT * FROM rooms WHERE id = ?")
      .get(roomId)

    createGame(database, {
      organizerId: organizer.id,
      quiz,
      room,
    })
    database
      .prepare(
        "UPDATE quizzes SET answer_time_seconds = 99 WHERE id = ?",
      )
      .run(quizId)

    assert.equal(
      database
        .prepare(
          `SELECT answer_time_seconds_snapshot
           FROM games
           WHERE room_id = ?`,
        )
        .get(roomId).answer_time_seconds_snapshot,
      41,
    )
  })

  it("первое открытие создаёт одно окно, версию 1 и точный deadline", async () => {
    const game = makeGame({ code: "FST5Q2" })
    const opened = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )

    assert.equal(opened.response.status, 200)
    assert.equal(opened.payload.phase, "question_open")
    assert.equal(opened.payload.progressVersion, 1)
    assert.equal(opened.payload.remainingTimeMs, 5000)
    assert.equal(opened.payload.questionDurationSeconds, 5)
    assert.equal(
      opened.payload.openedAt,
      "2026-03-01T12:00:00.000Z",
    )
    assert.equal(
      opened.payload.deadlineAt,
      "2026-03-01T12:00:05.000Z",
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_question_windows
           WHERE game_question_id = ?`,
        )
        .get(game.questionIds[0]).count,
      1,
    )

    const playerView = await request(`/api/rooms/${game.code}/game`, {
      cookie: participant.cookie,
    })
    assert.equal(playerView.payload.progressVersion, undefined)
    assert.equal(playerView.payload.currentQuestion.number, 1)
  })

  it("граница deadline серверная: до неё открыт, на ней время истекло", async () => {
    const game = makeGame({ code: "EDGEQ2" })
    await request(`/api/rooms/${game.code}/game/questions/first`, {
      cookie: organizer.cookie,
      method: "POST",
    })

    nowMilliseconds += 4999
    const before = await request(`/api/rooms/${game.code}/game`, {
      cookie: organizer.cookie,
    })
    assert.equal(before.payload.phase, "question_open")
    assert.equal(before.payload.remainingTimeMs, 1)

    nowMilliseconds += 1
    const atDeadline = await request(`/api/rooms/${game.code}/game`, {
      cookie: organizer.cookie,
    })
    assert.equal(atDeadline.payload.phase, "waiting_next_question")
    assert.equal(atDeadline.payload.remainingTimeMs, 0)
  })

  it("запрещает next до deadline и принимает только progress_version", async () => {
    const game = makeGame({ code: "EARLY2" })
    const opened = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    const early = await request(
      `/api/rooms/${game.code}/game/questions/next`,
      {
        body: { progress_version: opened.payload.progressVersion },
        cookie: organizer.cookie,
        method: "POST",
      },
    )

    assert.equal(early.response.status, 409)
    assert.equal(early.payload.code, "QUESTION_STILL_OPEN")

    for (const body of [
      {},
      { progress_version: 1, position: 2 },
      { progress_version: "1" },
      { progress_version: 1.5 },
      { question_id: 2 },
      { duration: 300 },
      { deadline_at: "later" },
      { snapshot: {} },
    ]) {
      const denied = await request(
        `/api/rooms/${game.code}/game/questions/next`,
        {
          body,
          cookie: organizer.cookie,
          method: "POST",
        },
      )
      assert.equal(denied.response.status, 400)
      assert.equal(denied.payload.code, "INVALID_PROGRESS_VERSION")
    }
  })

  it("открывает только current + 1 из snapshot и безопасно выдаёт его изображение", async () => {
    const game = makeGame({ code: "NEXTQ2" })
    const first = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    database
      .prepare(
        "UPDATE questions SET text = 'Изменённый source' WHERE id = ?",
      )
      .run(game.sourceQuestionId)
    nowMilliseconds += 5000

    const next = await request(
      `/api/rooms/${game.code}/game/questions/next`,
      {
        body: { progress_version: first.payload.progressVersion },
        cookie: organizer.cookie,
        method: "POST",
      },
    )

    assert.equal(next.response.status, 200)
    assert.equal(next.payload.currentQuestion.number, 2)
    assert.equal(next.payload.currentQuestion.type, "multiple")
    assert.deepEqual(
      next.payload.currentQuestion.options.map((option) => option.text),
      ["Первый", "Второй", "Третий"],
    )
    assert.equal(next.payload.progressVersion, 2)
    assert.equal(
      JSON.stringify(next.payload).includes("Изменённый source"),
      false,
    )

    const image = await request(next.payload.currentQuestion.imageUrl, {
      cookie: participant.cookie,
    })
    assert.equal(image.response.status, 200)
    assert.equal(image.response.headers.get("content-type"), "image/png")
    assert.deepEqual(image.payload, PNG_FIXTURE)
    assert.equal(
      next.payload.currentQuestion.imageUrl.includes(game.imageFilename),
      false,
    )

    const denied = await request(next.payload.currentQuestion.imageUrl, {
      cookie: outsider.cookie,
    })
    assert.equal(denied.response.status, 404)
  })

  it("проверяет guest/player/outsider/other organizer и фазы комнаты", async () => {
    const game = makeGame({ code: "RGT5Q2" })
    const first = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    nowMilliseconds += 5000
    const endpoint = `/api/rooms/${game.code}/game/questions/next`

    const guest = await request(endpoint, {
      body: { progress_version: first.payload.progressVersion },
      method: "POST",
    })
    assert.equal(guest.response.status, 401)

    const player = await request(endpoint, {
      body: { progress_version: first.payload.progressVersion },
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(player.response.status, 403)

    const nonPlayer = await request(endpoint, {
      body: { progress_version: first.payload.progressVersion },
      cookie: outsider.cookie,
      method: "POST",
    })
    assert.equal(nonPlayer.response.status, 404)

    const other = await request(endpoint, {
      body: { progress_version: first.payload.progressVersion },
      cookie: otherOrganizer.cookie,
      method: "POST",
    })
    assert.equal(other.response.status, 404)

    for (const room of [
      makeGame({ code: "LBBYQ2", status: "lobby" }),
      makeGame({ code: "CANCQ3", status: "cancelled" }),
    ]) {
      const denied = await request(
        `/api/rooms/${room.code}/game/questions/next`,
        {
          body: { progress_version: 0 },
          cookie: organizer.cookie,
          method: "POST",
        },
      )
      assert.equal(denied.response.status, 409)
      assert.equal(denied.payload.code, "GAME_NOT_IN_PROGRESS")
    }
  })

  it("контролируемо отклоняет отсутствие progress и повреждённый snapshot", async () => {
    const unopened = makeGame({ code: "NPENQ2" })
    const noFirst = await request(
      `/api/rooms/${unopened.code}/game/questions/next`,
      {
        body: { progress_version: 0 },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(noFirst.response.status, 409)
    assert.equal(noFirst.payload.code, "GAME_QUESTION_NOT_OPEN")

    const missingGame = makeGame({ code: "MSSGQ2" })
    database.prepare("DELETE FROM games WHERE id = ?").run(missingGame.gameId)
    const missing = await request(
      `/api/rooms/${missingGame.code}/game/questions/next`,
      {
        body: { progress_version: 0 },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(missing.response.status, 409)
    assert.equal(missing.payload.code, "GAME_NOT_FOUND")

    const broken = makeGame({ code: "BRKNQ2" })
    const opened = await request(
      `/api/rooms/${broken.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    database
      .prepare(
        `DELETE FROM game_options
         WHERE game_question_id = ? AND position = 2`,
      )
      .run(broken.questionIds[1])
    nowMilliseconds += 5000
    const brokenResult = await request(
      `/api/rooms/${broken.code}/game/questions/next`,
      {
        body: { progress_version: opened.payload.progressVersion },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(brokenResult.response.status, 409)
    assert.equal(brokenResult.payload.code, "GAME_SNAPSHOT_INVALID")
    assert.equal(
      database
        .prepare(
          `SELECT progress_version
           FROM game_progress
           WHERE game_id = ?`,
        )
        .get(broken.gameId).progress_version,
      1,
    )

    const gap = makeGame({ code: "GAP7Q2" })
    const gapOpened = await request(
      `/api/rooms/${gap.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    database
      .prepare("DELETE FROM game_questions WHERE id = ?")
      .run(gap.questionIds[1])
    nowMilliseconds += 5000
    const gapResult = await request(
      `/api/rooms/${gap.code}/game/questions/next`,
      {
        body: { progress_version: gapOpened.payload.progressVersion },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(gapResult.response.status, 409)
    assert.equal(gapResult.payload.code, "GAME_SNAPSHOT_INVALID")
  })

  it("параллельные и устаревшие POST не пропускают вопрос и создают одно событие", async () => {
    const game = makeGame({ code: "RACEQ2" })
    const first = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    const socket = socketClient(organizer)
    await connect(socket)
    assert.equal((await subscribeGame(socket, game.code)).ok, true)
    let eventCount = 0
    const handler = () => {
      eventCount += 1
    }
    socket.on("game:question_changed", handler)
    nowMilliseconds += 5000

    const requests = await Promise.all([
      request(`/api/rooms/${game.code}/game/questions/next`, {
        body: { progress_version: first.payload.progressVersion },
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${game.code}/game/questions/next`, {
        body: { progress_version: first.payload.progressVersion },
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])
    await new Promise((resolve) => setTimeout(resolve, 100))

    assert.equal(requests[0].response.status, 200)
    assert.equal(requests[1].response.status, 200)
    assert.equal(requests[0].payload.currentQuestion.number, 2)
    assert.equal(requests[1].payload.currentQuestion.number, 2)
    assert.equal(eventCount, 1)
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_question_windows
           WHERE game_question_id IN (?, ?)`,
        )
        .get(game.questionIds[0], game.questionIds[1]).count,
      2,
    )

    nowMilliseconds += 5000
    const stale = await request(
      `/api/rooms/${game.code}/game/questions/next`,
      {
        body: { progress_version: first.payload.progressVersion },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(stale.response.status, 200)
    assert.equal(stale.payload.currentQuestion.number, 2)

    const future = await request(
      `/api/rooms/${game.code}/game/questions/next`,
      {
        body: { progress_version: 99 },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(future.response.status, 409)
    assert.equal(future.payload.code, "INVALID_PROGRESS_VERSION")
    socket.off("game:question_changed", handler)
  })

  it("rollback не оставляет окно, а notifier после COMMIT не откатывает next", async () => {
    const rollback = makeGame({ code: "RBCKQ2" })
    await request(`/api/rooms/${rollback.code}/game/questions/first`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    nowMilliseconds += 5000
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
      openNextQuestion({
        advanceProgress() {
          throw new Error("injected next write error")
        },
        clock,
        database,
        expectedVersion: 1,
        ownerId: organizer.id,
        room,
      })
    }, /injected next write error/)
    assert.equal(
      database
        .prepare(
          `SELECT progress_version
           FROM game_progress
           WHERE game_id = ?`,
        )
        .get(rollback.gameId).progress_version,
      1,
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_question_windows
           WHERE game_question_id = ?`,
        )
        .get(rollback.questionIds[1]).count,
      0,
    )

    const committed = makeGame({ code: "NTFYQ2" })
    const first = await request(
      `/api/rooms/${committed.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    nowMilliseconds += 5000
    const originalNotify = lobbyNotifier.notifyQuestionChanged
    lobbyNotifier.notifyQuestionChanged = () => {
      throw new Error("injected notifier error")
    }

    try {
      const result = await request(
        `/api/rooms/${committed.code}/game/questions/next`,
        {
          body: { progress_version: first.payload.progressVersion },
          cookie: organizer.cookie,
          method: "POST",
        },
      )
      assert.equal(result.response.status, 200)
      assert.equal(result.payload.currentQuestion.number, 2)
    } finally {
      lobbyNotifier.notifyQuestionChanged = originalNotify
    }
  })

  it("после последнего deadline сохраняет all_questions_shown без завершения игры", async () => {
    const game = makeGame({ code: "LASTQ2" })
    let state = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )

    for (const expectedNumber of [2, 3]) {
      nowMilliseconds += 5000
      state = await request(
        `/api/rooms/${game.code}/game/questions/next`,
        {
          body: { progress_version: state.payload.progressVersion },
          cookie: organizer.cookie,
          method: "POST",
        },
      )
      assert.equal(state.payload.currentQuestion.number, expectedNumber)
    }

    nowMilliseconds += 5000
    const finishedDisplay = await request(
      `/api/rooms/${game.code}/game`,
      { cookie: organizer.cookie },
    )
    assert.equal(
      finishedDisplay.payload.phase,
      "all_questions_shown",
    )
    const version = finishedDisplay.payload.progressVersion
    const repeated = await request(
      `/api/rooms/${game.code}/game/questions/next`,
      {
        body: { progress_version: version },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(repeated.response.status, 200)
    assert.equal(repeated.payload.phase, "all_questions_shown")
    assert.equal(repeated.payload.progressVersion, version)
    assert.equal(
      database.prepare("SELECT status FROM rooms WHERE id = ?").get(game.roomId)
        .status,
      "in_progress",
    )
    assert.equal(
      database.prepare("SELECT status FROM games WHERE id = ?").get(game.gameId)
        .status,
      "active",
    )
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM answers").get().count,
      0,
    )
  })

  it("безопасный REST не раскрывает correct, внутренние id и storage key", async () => {
    const game = makeGame({ code: "SAFEQ2" })
    const opened = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    const serialized = JSON.stringify(opened.payload)

    for (const forbidden of [
      "is_correct",
      "isCorrect",
      "game_id",
      "question_id",
      "option_id",
      "filename",
      "storage",
      game.imageFilename,
    ]) {
      assert.equal(serialized.includes(forbidden), false)
    }
  })

  it("game:question_expired приходит своей игре после наступления SQLite deadline", async () => {
    const game = makeGame({ code: "XPR7Q2" })
    const otherGame = makeGame({
      code: "XPR7Q3",
      owner: otherOrganizer,
      players: [outsider],
    })
    const ownerSocket = socketClient(organizer)
    const playerSocket = socketClient(participant)
    const otherSocket = socketClient(otherOrganizer)
    await Promise.all([
      connect(ownerSocket),
      connect(playerSocket),
      connect(otherSocket),
    ])
    assert.equal((await subscribeGame(ownerSocket, game.code)).ok, true)
    assert.equal((await subscribeGame(playerSocket, game.code)).ok, true)
    assert.equal(
      (await subscribeGame(otherSocket, otherGame.code)).ok,
      true,
    )

    await request(`/api/rooms/${game.code}/game/questions/first`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    const ownerEvent = waitForEvent(
      ownerSocket,
      "game:question_expired",
    )
    const playerEvent = waitForEvent(
      playerSocket,
      "game:question_expired",
    )
    nowMilliseconds += 5000

    await expectNoEvent(
      otherSocket,
      "game:question_expired",
      async () => {
        runLatestTimer()
        assert.deepEqual(await ownerEvent, { code: game.code })
        assert.deepEqual(await playerEvent, { code: game.code })
      },
    )

    const state = await request(`/api/rooms/${game.code}/game`, {
      cookie: participant.cookie,
    })
    assert.equal(state.payload.phase, "waiting_next_question")
  })

  it("restore планировщика восстанавливает будущий deadline и не рассылает исторический", async () => {
    const game = makeGame({ code: "RSTRQ2" })
    await request(`/api/rooms/${game.code}/game/questions/first`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    const restoredTimers = []
    const restored = createGameDeadlineScheduler({
      clearTimer(timer) {
        timer.cleared = true
      },
      clock,
      database,
      lobbyNotifier,
      setTimer(callback, delay) {
        const timer = {
          callback,
          cleared: false,
          delay,
          unref() {},
        }
        restoredTimers.push(timer)
        return timer
      },
    })
    const socket = socketClient(organizer)
    await connect(socket)
    assert.equal((await subscribeGame(socket, game.code)).ok, true)
    restored.restore()
    assert.equal(restoredTimers.length >= 1, true)
    const event = waitForEvent(socket, "game:question_expired")
    nowMilliseconds += 5000
    restoredTimers.at(-1).callback()
    assert.deepEqual(await event, { code: game.code })
    restored.stop()

    const historicalTimers = []
    const historical = createGameDeadlineScheduler({
      clock,
      database,
      lobbyNotifier,
      setTimer(callback, delay) {
        historicalTimers.push({ callback, delay, unref() {} })
      },
    })
    historical.restore()
    assert.equal(
      historicalTimers.some((timer) => timer.delay <= 0),
      false,
    )
    historical.stop()
  })

  it("deadline и progress сохраняются после повторного открытия файла базы", () => {
    const isolatedDirectory = temporaryDirectory("quizwave-reopen-v10-")
    const isolatedPath = path.join(isolatedDirectory, "reopen.db")
    let isolated = createDatabase(isolatedPath)

    isolated.exec(`
      INSERT INTO users (
        id, name, email, password_hash, role
      ) VALUES (
        1, 'Owner', 'reopen@example.com', 'hash', 'organizer'
      );
      INSERT INTO quizzes (
        id, owner_id, title, category, answer_time_seconds
      ) VALUES (
        1, 1, 'Reopen quiz', 'IT', 30
      );
      INSERT INTO rooms (
        id, quiz_id, code
      ) VALUES (
        1, 1, 'RPENQ2'
      );
      INSERT INTO games (
        id,
        room_id,
        quiz_id,
        organizer_id,
        code,
        status,
        quiz_title_snapshot,
        answer_time_seconds_snapshot
      ) VALUES (
        1, 1, 1, 1, 'RPENQ2', 'active', 'Snapshot', 30
      );
      INSERT INTO game_questions (
        id, game_id, text, answer_type, position
      ) VALUES (
        1, 1, 'Question', 'single', 1
      );
      INSERT INTO game_options (
        game_question_id, text, is_correct, position
      ) VALUES
        (1, 'A', 1, 1),
        (1, 'B', 0, 2);
      INSERT INTO game_question_windows (
        game_question_id, opened_at, deadline_at
      ) VALUES (
        1,
        '2026-03-01T12:00:00.000Z',
        '2026-03-01T12:00:30.000Z'
      );
      UPDATE game_progress
      SET
        current_game_question_id = 1,
        first_question_opened_at = '2026-03-01T12:00:00.000Z',
        progress_version = 1
      WHERE game_id = 1;
    `)
    isolated.close()
    isolated = createDatabase(isolatedPath)

    assert.deepEqual(
      isolated
        .prepare(
          `SELECT
             game_progress.progress_version,
             game_question_windows.deadline_at
           FROM game_progress
           INNER JOIN game_question_windows
             ON game_question_windows.game_question_id =
               game_progress.current_game_question_id`,
        )
        .get(),
      {
        progress_version: 1,
        deadline_at: "2026-03-01T12:00:30.000Z",
      },
    )
    assert.equal(isolated.pragma("foreign_key_check").length, 0)
    isolated.prepare("DELETE FROM games WHERE id = 1").run()
    assert.equal(
      isolated
        .prepare("SELECT COUNT(*) AS count FROM game_question_windows")
        .get().count,
      0,
    )
    assert.equal(
      isolated.prepare("SELECT COUNT(*) AS count FROM game_progress").get()
        .count,
      0,
    )
    isolated.close()
    removeDirectory(isolatedDirectory)
  })
})
