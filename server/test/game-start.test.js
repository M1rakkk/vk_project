import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import Database from "better-sqlite3"
import { io as createSocketClient } from "socket.io-client"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"
import { findRoomByCode } from "../src/queries/rooms.js"
import { createLobbyNotifier } from "../src/realtime/lobby-notifier.js"
import { startLobby } from "../src/services/game-start.js"
import {
  attachSocketServer,
  closeSocketServer,
} from "../src/socket.js"
import { createQuestionImageStorage } from "../src/storage/question-images.js"

const PNG_FIXTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XrVjAAAAAElFTkSuQmCC",
  "base64",
)

function temporaryDirectory(prefix = "quizwave-game-start-") {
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

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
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
  await delay(180)
  socket.off(eventName, handler)
  assert.equal(received, false)
}

test("миграция v7 → актуальную схему сохраняет данные и game-модель", () => {
  const directory = temporaryDirectory("quizwave-v7-v8-")
  const databasePath = path.join(directory, "legacy-v7.db")
  const imageDirectory = path.join(directory, "question-images")
  const filename = "11111111-1111-4111-8111-111111111111.png"
  fs.mkdirSync(imageDirectory)
  fs.writeFileSync(path.join(imageDirectory, filename), PNG_FIXTURE)
  const legacy = new Database(databasePath)

  legacy.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE quizzes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Общее',
      rules TEXT NOT NULL DEFAULT '',
      answer_time_seconds INTEGER NOT NULL DEFAULT 20,
      status TEXT NOT NULL DEFAULT 'draft',
      published_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      image_url TEXT,
      image_mime_type TEXT,
      image_size_bytes INTEGER,
      answer_type TEXT NOT NULL,
      position INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
      UNIQUE (quiz_id, position)
    );
    CREATE TABLE options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      is_correct INTEGER NOT NULL,
      position INTEGER NOT NULL,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
      UNIQUE (question_id, position)
    );
    CREATE TABLE rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('lobby', 'cancelled')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      cancelled_at TEXT,
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
    );
    CREATE TABLE room_participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      left_at TEXT,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE (room_id, user_id)
    );
    CREATE TABLE games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER,
      organizer_id INTEGER NOT NULL,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      quiz_title_snapshot TEXT NOT NULL,
      rules_snapshot TEXT NOT NULL DEFAULT '',
      answer_time_seconds_snapshot INTEGER NOT NULL,
      current_question_index INTEGER NOT NULL DEFAULT -1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      started_at TEXT,
      finished_at TEXT,
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE SET NULL,
      FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE players (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL,
      user_id INTEGER,
      display_name TEXT NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      UNIQUE (game_id, user_id)
    );
    CREATE TABLE answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL,
      player_id INTEGER NOT NULL,
      question_id INTEGER NOT NULL,
      selected_option_ids TEXT NOT NULL DEFAULT '[]',
      is_correct INTEGER NOT NULL DEFAULT 0,
      points INTEGER NOT NULL DEFAULT 0,
      response_time_ms INTEGER,
      answered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
      FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
      UNIQUE (player_id, question_id)
    );
    CREATE UNIQUE INDEX idx_rooms_one_lobby_per_quiz
      ON rooms(quiz_id) WHERE status = 'lobby';

    INSERT INTO users (name, email, password_hash, role)
    VALUES
      ('Legacy organizer', 'legacy-owner@example.com', 'hash', 'organizer'),
      ('Legacy participant', 'legacy-player@example.com', 'hash', 'participant');
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES ('legacy-session', 1, '2099-01-01 00:00:00');
    INSERT INTO quizzes (
      owner_id, title, description, category, rules,
      answer_time_seconds, status, published_at
    )
    VALUES (
      1, 'Legacy quiz', 'Описание', 'IT', 'Правила',
      30, 'published', '2026-07-30 10:00:00'
    );
    INSERT INTO questions (
      quiz_id, text, image_url, image_mime_type, image_size_bytes,
      answer_type, position
    )
    VALUES (
      1, 'Legacy question', '${filename}', 'image/png',
      ${PNG_FIXTURE.length}, 'single', 1
    );
    INSERT INTO options (question_id, text, is_correct, position)
    VALUES (1, 'Да', 1, 1), (1, 'Нет', 0, 2);
    INSERT INTO rooms (quiz_id, code, status)
    VALUES (1, 'ABCDEF', 'lobby');
    INSERT INTO room_participants (room_id, user_id)
    VALUES (1, 2);
    INSERT INTO games (
      quiz_id, organizer_id, code, status, quiz_title_snapshot,
      rules_snapshot, answer_time_seconds_snapshot, started_at
    )
    VALUES (
      1, 1, 'GHJKLM', 'finished', 'Old game', 'Old rules',
      20, '2026-07-29 10:00:00'
    );
    INSERT INTO players (game_id, user_id, display_name, score)
    VALUES (1, 2, 'Legacy participant', 7);
    INSERT INTO answers (
      game_id, player_id, question_id, selected_option_ids,
      is_correct, points
    )
    VALUES (1, 1, 1, '[1]', 1, 7);
    PRAGMA user_version = 7;
  `)
  legacy.close()

  const migrated = createDatabase(databasePath)

  assert.equal(migrated.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(migrated.pragma("foreign_key_check"), [])
  assert.deepEqual(migrated.pragma("integrity_check"), [
    { integrity_check: "ok" },
  ])
  assert.deepEqual(
    migrated
      .prepare(
        `SELECT status, published_at FROM quizzes WHERE id = 1`,
      )
      .get(),
    {
      published_at: "2026-07-30 10:00:00",
      status: "published",
    },
  )
  assert.deepEqual(
    migrated
      .prepare(
        `SELECT image_url, image_mime_type, image_size_bytes
         FROM questions WHERE id = 1`,
      )
      .get(),
    {
      image_mime_type: "image/png",
      image_size_bytes: PNG_FIXTURE.length,
      image_url: filename,
    },
  )
  assert.deepEqual(
    migrated
      .prepare(
        `SELECT status, started_at, cancelled_at FROM rooms WHERE id = 1`,
      )
      .get(),
    { cancelled_at: null, started_at: null, status: "lobby" },
  )
  assert.equal(
    migrated.prepare("SELECT COUNT(*) AS count FROM room_participants").get()
      .count,
    1,
  )
  assert.deepEqual(
    migrated
      .prepare(
        `SELECT room_id, quiz_title_snapshot, status FROM games WHERE id = 1`,
      )
      .get(),
    {
      quiz_title_snapshot: "Old game",
      room_id: null,
      status: "finished",
    },
  )
  assert.equal(migrated.prepare("SELECT score FROM players").get().score, 7)
  assert.equal(migrated.prepare("SELECT points FROM answers").get().points, 7)

  const tables = migrated
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name IN ('game_questions', 'game_options')
       ORDER BY name`,
    )
    .all()
    .map(({ name }) => name)
  assert.deepEqual(tables, ["game_options", "game_questions"])

  const indexes = migrated
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'index' AND name IN (
         'idx_rooms_one_active_per_quiz',
         'idx_games_room_unique',
         'idx_game_questions_game',
         'idx_game_options_question'
       )
       ORDER BY name`,
    )
    .all()
    .map(({ name }) => name)
  assert.deepEqual(indexes, [
    "idx_game_options_question",
    "idx_game_questions_game",
    "idx_games_room_unique",
    "idx_rooms_one_active_per_quiz",
  ])

  assert.throws(
    () =>
      migrated
        .prepare(
          `UPDATE rooms
           SET status = 'in_progress', started_at = CURRENT_TIMESTAMP
           WHERE id = 1`,
        )
        .run(),
    /started room requires active game/,
  )

  migrated
    .prepare(
      `UPDATE games
       SET room_id = 1, status = 'active'
       WHERE id = 1`,
    )
    .run()
  assert.throws(
    () =>
      migrated
        .prepare(
          `INSERT INTO games (
             room_id, quiz_id, organizer_id, code, status,
             quiz_title_snapshot, rules_snapshot,
             answer_time_seconds_snapshot
           )
           VALUES (
             1, 1, 1, 'MNPQRS', 'active',
             'Duplicate game', '', 20
           )`,
        )
        .run(),
    /UNIQUE constraint failed/,
  )

  migrated
    .prepare(
      `UPDATE rooms
       SET status = 'in_progress', started_at = CURRENT_TIMESTAMP
       WHERE id = 1`,
    )
    .run()
  assert.throws(
    () =>
      migrated
        .prepare(
          `INSERT INTO rooms (quiz_id, code, status)
           VALUES (1, 'JKLMNP', 'lobby')`,
        )
        .run(),
    /UNIQUE constraint failed/,
  )
  assert.throws(
    () =>
      migrated
        .prepare(
          `UPDATE rooms
           SET status = 'cancelled', started_at = NULL, cancelled_at = NULL
           WHERE id = 1`,
        )
        .run(),
    /CHECK constraint failed/,
  )

  migrated.close()
  const reopened = createDatabase(databasePath)
  assert.equal(reopened.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(reopened.pragma("foreign_key_check"), [])
  reopened.close()
  assert.equal(
    fs.readFileSync(path.join(imageDirectory, filename)).equals(PNG_FIXTURE),
    true,
  )
  removeDirectory(directory)
})

describe("атомарный запуск игры", { concurrency: false }, () => {
  let baseUrl
  let database
  let databasePath
  let directory
  let httpServer
  let imageDirectory
  let io
  let lobbyNotifier
  let organizer
  let otherOrganizer
  let participant
  let secondParticipant
  let outsider
  const sockets = new Set()

  async function request(
    pathname,
    { body, cookie, form, method = "GET" } = {},
  ) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    })
    const contentType = response.headers.get("content-type") ?? ""
    const payload = contentType.includes("application/json")
      ? await response.json()
      : await response.arrayBuffer()

    return { payload, response }
  }

  async function register(email, name, role) {
    const result = await request("/api/auth/register", {
      body: {
        email,
        name,
        password: "wavepass",
        role,
      },
      method: "POST",
    })
    assert.equal(result.response.status, 201)
    return {
      cookie: result.response.headers.get("set-cookie").split(";")[0],
      user: result.payload.user,
    }
  }

  async function createQuiz(owner, title) {
    const created = await request("/api/quizzes", {
      body: {
        answerTimeSeconds: 35,
        category: "IT",
        description: `Описание ${title}`,
        rules: `Правила ${title}`,
        title,
      },
      cookie: owner.cookie,
      method: "POST",
    })
    assert.equal(created.response.status, 201)
    return created.payload.quiz
  }

  async function addQuestion(
    owner,
    quizId,
    {
      multiple = false,
      text = "Какой вариант правильный?",
    } = {},
  ) {
    const created = await request(`/api/quizzes/${quizId}/questions`, {
      body: {
        options: multiple
          ? [
              { isCorrect: true, text: "Первый" },
              { isCorrect: true, text: "Второй" },
              { isCorrect: false, text: "Третий" },
            ]
          : [
              { isCorrect: true, text: "Правильный" },
              { isCorrect: false, text: "Неправильный" },
            ],
        text,
        type: multiple ? "multiple_choice" : "single_choice",
      },
      cookie: owner.cookie,
      method: "POST",
    })
    assert.equal(created.response.status, 201)
    return created.payload.question
  }

  async function makePublished(owner, title, { withImage = false } = {}) {
    const quiz = await createQuiz(owner, title)
    const first = await addQuestion(owner, quiz.id, {
      text: `${title}: single`,
    })
    await addQuestion(owner, quiz.id, {
      multiple: true,
      text: `${title}: multiple`,
    })

    if (withImage) {
      const form = new FormData()
      form.append(
        "image",
        new Blob([PNG_FIXTURE], { type: "image/png" }),
        "snapshot.png",
      )
      const upload = await request(
        `/api/quizzes/${quiz.id}/questions/${first.id}/image`,
        {
          cookie: owner.cookie,
          form,
          method: "POST",
        },
      )
      assert.equal(upload.response.status, 200)
    }

    const published = await request(`/api/quizzes/${quiz.id}/publish`, {
      cookie: owner.cookie,
      method: "POST",
    })
    assert.equal(published.response.status, 200)
    return published.payload.quiz
  }

  async function makeLobby(
    owner,
    title,
    {
      members = [participant],
      withImage = false,
    } = {},
  ) {
    const quiz = await makePublished(owner, title, { withImage })
    const created = await request("/api/rooms", {
      body: { quiz_id: quiz.id },
      cookie: owner.cookie,
      method: "POST",
    })
    assert.equal(created.response.status, 201)

    for (const member of members) {
      const joined = await request(
        `/api/rooms/${created.payload.room.code}/join`,
        {
          cookie: member.cookie,
          method: "POST",
        },
      )
      assert.equal(joined.response.status, 200)
    }

    return {
      code: created.payload.room.code,
      quiz,
    }
  }

  function socketClient(cookie) {
    const socket = createSocketClient(baseUrl, {
      autoConnect: false,
      extraHeaders: { cookie },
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

  function subscribe(socket, code) {
    return new Promise((resolve, reject) => {
      socket.timeout(1500).emit(
        "lobby:subscribe",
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
    databasePath = path.join(directory, "game-start.db")
    imageDirectory = path.join(directory, "question-images")
    database = createDatabase(databasePath)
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

    organizer = await register(
      "start-owner@example.com",
      "Организатор запуска",
      "organizer",
    )
    otherOrganizer = await register(
      "start-other@example.com",
      "Другой организатор",
      "organizer",
    )
    participant = await register(
      "start-player@example.com",
      "Анна Участник",
      "participant",
    )
    secondParticipant = await register(
      "start-player-two@example.com",
      "Борис Участник",
      "participant",
    )
    outsider = await register(
      "start-outsider@example.com",
      "Неподключённый участник",
      "participant",
    )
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

  it("проверяет guest, participant, владельца и скрывает чужую комнату", async () => {
    const lobby = await makeLobby(organizer, "Права запуска")

    const guest = await request(`/api/rooms/${lobby.code}/start`, {
      method: "POST",
    })
    assert.equal(guest.response.status, 401)

    const participantResult = await request(
      `/api/rooms/${lobby.code}/start`,
      {
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(participantResult.response.status, 403)

    const foreign = await request(`/api/rooms/${lobby.code}/start`, {
      cookie: otherOrganizer.cookie,
      method: "POST",
    })
    assert.equal(foreign.response.status, 404)
    assert.equal(foreign.payload.code, "ROOM_NOT_FOUND")

    const missing = await request("/api/rooms/ZZZZZZ/start", {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(missing.response.status, 404)

    const normalized = await request(
      `/api/rooms/%20${lobby.code.toLowerCase()}%20/start`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(normalized.response.status, 200)
    assert.equal(normalized.payload.room.status, "in_progress")
  })

  it("отказывает cancelled-комнате и lobby без участников", async () => {
    const empty = await makeLobby(organizer, "Пустая lobby", {
      members: [],
    })
    const noParticipants = await request(
      `/api/rooms/${empty.code}/start`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(noParticipants.response.status, 409)
    assert.equal(
      noParticipants.payload.code,
      "ROOM_HAS_NO_PARTICIPANTS",
    )

    const cancelled = await request(`/api/rooms/${empty.code}/cancel`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(cancelled.response.status, 200)
    const denied = await request(`/api/rooms/${empty.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(denied.response.status, 409)
    assert.equal(denied.payload.code, "ROOM_NOT_STARTABLE")
  })

  it("не принимает status, даты, id и клиентский snapshot", async () => {
    const lobby = await makeLobby(organizer, "Лишние поля")
    const result = await request(`/api/rooms/${lobby.code}/start`, {
      body: {
        game_id: 9,
        room_id: 8,
        snapshot: { correct: true },
        started_at: "2000-01-01",
        status: "in_progress",
      },
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 400)
    assert.equal(result.payload.code, "UNEXPECTED_FIELDS")
    assert.equal(
      database
        .prepare(
          `SELECT status FROM rooms WHERE code = ?`,
        )
        .get(lobby.code).status,
      "lobby",
    )
  })

  it("атомарно создаёт game, полный snapshot и состав active players", async () => {
    const lobby = await makeLobby(organizer, "Snapshot запуска", {
      members: [participant, secondParticipant],
      withImage: true,
    })
    const result = await request(`/api/rooms/${lobby.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.status, "in_progress")
    assert.ok(result.payload.room.startedAt)
    assert.equal(result.payload.room.cancelledAt, null)
    assert.equal(result.payload.room.participantsCount, 2)

    const serialized = JSON.stringify(result.payload)
    assert.doesNotMatch(
      serialized,
      /game_id|room_id|quiz_id|user_id|correct|image_filename|email|session/i,
    )

    const game = database
      .prepare(
        `SELECT
           games.id,
           games.status,
           games.quiz_title_snapshot,
           games.quiz_description_snapshot,
           games.quiz_category_snapshot,
           games.rules_snapshot,
           games.answer_time_seconds_snapshot,
           rooms.status AS room_status
         FROM games
         INNER JOIN rooms ON rooms.id = games.room_id
         WHERE rooms.code = ?`,
      )
      .get(lobby.code)
    assert.deepEqual(
      {
        answerTime: game.answer_time_seconds_snapshot,
        category: game.quiz_category_snapshot,
        description: game.quiz_description_snapshot,
        gameStatus: game.status,
        roomStatus: game.room_status,
        rules: game.rules_snapshot,
        title: game.quiz_title_snapshot,
      },
      {
        answerTime: 35,
        category: "IT",
        description: "Описание Snapshot запуска",
        gameStatus: "active",
        roomStatus: "in_progress",
        rules: "Правила Snapshot запуска",
        title: "Snapshot запуска",
      },
    )

    const questions = database
      .prepare(
        `SELECT
           text, answer_type, position,
           image_filename, image_mime_type, image_size_bytes
         FROM game_questions
         WHERE game_id = ?
         ORDER BY position`,
      )
      .all(game.id)
    assert.equal(questions.length, 2)
    assert.deepEqual(
      questions.map(({ answer_type, position, text }) => ({
        answer_type,
        position,
        text,
      })),
      [
        {
          answer_type: "single",
          position: 1,
          text: "Snapshot запуска: single",
        },
        {
          answer_type: "multiple",
          position: 2,
          text: "Snapshot запуска: multiple",
        },
      ],
    )
    assert.equal(questions[0].image_mime_type, "image/png")
    assert.equal(questions[0].image_size_bytes, PNG_FIXTURE.length)
    assert.match(questions[0].image_filename, /^[a-f0-9-]+\.png$/)

    const options = database
      .prepare(
        `SELECT
           game_questions.position AS question_position,
           game_options.text,
           game_options.is_correct,
           game_options.position
         FROM game_options
         INNER JOIN game_questions
           ON game_questions.id = game_options.game_question_id
         WHERE game_questions.game_id = ?
         ORDER BY game_questions.position, game_options.position`,
      )
      .all(game.id)
    assert.deepEqual(
      options.map(({ is_correct }) => is_correct),
      [1, 0, 1, 1, 0],
    )
    assert.deepEqual(
      options.map(({ position, question_position }) => [
        question_position,
        position,
      ]),
      [
        [1, 1],
        [1, 2],
        [2, 1],
        [2, 2],
        [2, 3],
      ],
    )

    const players = database
      .prepare(
        `SELECT user_id, display_name, score
         FROM players
         WHERE game_id = ?
         ORDER BY joined_at, id`,
      )
      .all(game.id)
    assert.deepEqual(
      players.map(({ display_name, score }) => ({
        display_name,
        score,
      })),
      [
        { display_name: "Анна Участник", score: 0 },
        { display_name: "Борис Участник", score: 0 },
      ],
    )
    assert.equal(
      players.some(({ user_id }) => user_id === organizer.user.id),
      false,
    )
    assert.equal(new Set(players.map(({ user_id }) => user_id)).size, 2)
  })

  it("не включает вышедшего участника и сохраняет snapshot независимо от source", async () => {
    const lobby = await makeLobby(organizer, "Независимый snapshot", {
      members: [participant, secondParticipant],
    })
    const left = await request(`/api/rooms/${lobby.code}/leave`, {
      cookie: secondParticipant.cookie,
      method: "POST",
    })
    assert.equal(left.response.status, 200)

    const started = await request(`/api/rooms/${lobby.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(started.response.status, 200)

    const game = database
      .prepare(
        `SELECT games.id
         FROM games
         INNER JOIN rooms ON rooms.id = games.room_id
         WHERE rooms.code = ?`,
      )
      .get(lobby.code)
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM players WHERE game_id = ?")
        .get(game.id).count,
      1,
    )

    database
      .prepare(
        `UPDATE questions
         SET text = 'Source изменён после запуска'
         WHERE quiz_id = ? AND position = 1`,
      )
      .run(lobby.quiz.id)
    database
      .prepare(
        `UPDATE options
         SET text = 'Source option изменён'
         WHERE question_id = (
           SELECT id FROM questions WHERE quiz_id = ? AND position = 1
         ) AND position = 1`,
      )
      .run(lobby.quiz.id)

    assert.equal(
      database
        .prepare(
          `SELECT text FROM game_questions
           WHERE game_id = ? AND position = 1`,
        )
        .get(game.id).text,
      "Независимый snapshot: single",
    )
    assert.equal(
      database
        .prepare(
          `SELECT game_options.text
           FROM game_options
           INNER JOIN game_questions
             ON game_questions.id = game_options.game_question_id
           WHERE
             game_questions.game_id = ?
             AND game_questions.position = 1
             AND game_options.position = 1`,
        )
        .get(game.id).text,
      "Правильный",
    )
  })

  it("повторный и параллельный start идемпотентны", async () => {
    const lobby = await makeLobby(organizer, "Идемпотентный start")
    const [first, second] = await Promise.all([
      request(`/api/rooms/${lobby.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${lobby.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])
    assert.equal(first.response.status, 200)
    assert.equal(second.response.status, 200)
    assert.equal(first.payload.room.startedAt, second.payload.room.startedAt)

    const counts = database
      .prepare(
        `SELECT
           COUNT(DISTINCT games.id) AS games_count,
           COUNT(DISTINCT game_questions.id) AS questions_count,
           COUNT(DISTINCT players.id) AS players_count
         FROM rooms
         INNER JOIN games ON games.room_id = rooms.id
         LEFT JOIN game_questions ON game_questions.game_id = games.id
         LEFT JOIN players ON players.game_id = games.id
         WHERE rooms.code = ?`,
      )
      .get(lobby.code)
    assert.deepEqual(counts, {
      games_count: 1,
      players_count: 1,
      questions_count: 2,
    })

    const repeated = await request(`/api/rooms/${lobby.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(repeated.response.status, 200)
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count FROM game_options
           WHERE game_question_id IN (
             SELECT game_questions.id
             FROM game_questions
             INNER JOIN games ON games.id = game_questions.game_id
             INNER JOIN rooms ON rooms.id = games.room_id
             WHERE rooms.code = ?
           )`,
        )
        .get(lobby.code).count,
      5,
    )
  })

  it("rollback snapshot оставляет lobby без game и players", async () => {
    const lobby = await makeLobby(organizer, "Rollback snapshot")
    const room = findRoomByCode(database, lobby.code)

    assert.throws(
      () =>
        startLobby({
          database,
          imageStorage: createQuestionImageStorage(imageDirectory),
          ownerId: organizer.user.id,
          room,
          writeSnapshot() {
            throw new Error("synthetic snapshot failure")
          },
        }),
      /synthetic snapshot failure/,
    )
    assert.equal(
      database.prepare("SELECT status FROM rooms WHERE id = ?").get(room.id)
        .status,
      "lobby",
    )
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM games WHERE room_id = ?")
        .get(room.id).count,
      0,
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count FROM players
           WHERE game_id IN (SELECT id FROM games WHERE room_id = ?)`,
        )
        .get(room.id).count,
      0,
    )
  })

  it("отказывает повреждённому и неопубликованному квизу", async () => {
    const broken = await makeLobby(organizer, "Повреждённый квиз")
    database
      .prepare(
        `DELETE FROM options
         WHERE question_id = (
           SELECT id FROM questions
           WHERE quiz_id = ? AND position = 1
         )`,
      )
      .run(broken.quiz.id)
    const notReady = await request(`/api/rooms/${broken.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(notReady.response.status, 409)
    assert.equal(notReady.payload.code, "QUIZ_NOT_READY")
    assert.equal(
      database.prepare("SELECT status FROM rooms WHERE code = ?").get(
        broken.code,
      ).status,
      "lobby",
    )

    const draft = await makeLobby(organizer, "Неопубликованный источник")
    database
      .prepare(
        `UPDATE quizzes
         SET status = 'draft', published_at = NULL
         WHERE id = ?`,
      )
      .run(draft.quiz.id)
    const notPublished = await request(`/api/rooms/${draft.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(notPublished.response.status, 409)
    assert.equal(notPublished.payload.code, "QUIZ_NOT_PUBLISHED")
  })

  it("после start блокирует join, leave, cancel, unpublish и вторую lobby", async () => {
    const lobby = await makeLobby(organizer, "Ограничения после start")
    const started = await request(`/api/rooms/${lobby.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(started.response.status, 200)

    const joined = await request(`/api/rooms/${lobby.code}/join`, {
      cookie: outsider.cookie,
      method: "POST",
    })
    assert.equal(joined.response.status, 409)
    assert.equal(joined.payload.code, "ROOM_NOT_JOINABLE")

    const left = await request(`/api/rooms/${lobby.code}/leave`, {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(left.response.status, 409)
    assert.equal(left.payload.code, "ROOM_NOT_IN_LOBBY")

    const cancelled = await request(`/api/rooms/${lobby.code}/cancel`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(cancelled.response.status, 409)
    assert.equal(cancelled.payload.code, "ROOM_NOT_IN_LOBBY")

    const unpublished = await request(
      `/api/quizzes/${lobby.quiz.id}/unpublish`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(unpublished.response.status, 409)
    assert.equal(unpublished.payload.code, "QUIZ_HAS_ACTIVE_ROOM")

    const secondLobby = await request("/api/rooms", {
      body: { quiz_id: lobby.quiz.id },
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(secondLobby.response.status, 409)
    assert.equal(secondLobby.payload.code, "QUIZ_HAS_ACTIVE_ROOM")
  })

  it("сохраняет безопасный доступ owner и включённого player после start", async () => {
    const lobby = await makeLobby(organizer, "Доступ после start")
    await request(`/api/rooms/${lobby.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })

    const ownerView = await request(`/api/rooms/${lobby.code}`, {
      cookie: organizer.cookie,
    })
    const playerView = await request(`/api/rooms/${lobby.code}`, {
      cookie: participant.cookie,
    })
    const outsiderView = await request(`/api/rooms/${lobby.code}`, {
      cookie: outsider.cookie,
    })

    assert.equal(ownerView.response.status, 200)
    assert.equal(playerView.response.status, 200)
    assert.equal(playerView.payload.room.status, "in_progress")
    assert.equal(outsiderView.response.status, 404)
    assert.doesNotMatch(
      JSON.stringify(playerView.payload),
      /questions|options|correct|game_id|room_id|quiz_id|user_id/i,
    )
  })

  it("гонка start/join имеет только атомарные исходы", async () => {
    const lobby = await makeLobby(organizer, "Гонка start join", {
      members: [],
    })
    const [started, joined] = await Promise.all([
      request(`/api/rooms/${lobby.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${lobby.code}/join`, {
        cookie: participant.cookie,
        method: "POST",
      }),
    ])
    const room = database
      .prepare("SELECT id, status FROM rooms WHERE code = ?")
      .get(lobby.code)

    if (started.response.status === 200) {
      assert.equal(joined.response.status, 200)
      assert.equal(room.status, "in_progress")
      assert.equal(
        database
          .prepare(
            `SELECT COUNT(*) AS count
             FROM players
             INNER JOIN games ON games.id = players.game_id
             WHERE games.room_id = ? AND players.user_id = ?`,
          )
          .get(room.id, participant.user.id).count,
        1,
      )
    } else {
      assert.equal(started.payload.code, "ROOM_HAS_NO_PARTICIPANTS")
      assert.equal(joined.response.status, 200)
      assert.equal(room.status, "lobby")
    }
  })

  it("гонки start/leave, start/cancel и start/unpublish сохраняют инварианты", async () => {
    const leaveRace = await makeLobby(organizer, "Гонка start leave")
    const [startedWithLeave, left] = await Promise.all([
      request(`/api/rooms/${leaveRace.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${leaveRace.code}/leave`, {
        cookie: participant.cookie,
        method: "POST",
      }),
    ])
    const leaveRoom = database
      .prepare("SELECT id, status FROM rooms WHERE code = ?")
      .get(leaveRace.code)
    assert.equal(
      ["lobby", "in_progress"].includes(leaveRoom.status),
      true,
    )
    if (leaveRoom.status === "in_progress") {
      assert.equal(startedWithLeave.response.status, 200)
      assert.equal(left.response.status, 409)
    } else {
      assert.equal(left.response.status, 200)
      assert.equal(startedWithLeave.response.status, 409)
      assert.equal(
        database
          .prepare("SELECT COUNT(*) AS count FROM games WHERE room_id = ?")
          .get(leaveRoom.id).count,
        0,
      )
    }

    const cancelRace = await makeLobby(organizer, "Гонка start cancel")
    const [startedWithCancel, cancelled] = await Promise.all([
      request(`/api/rooms/${cancelRace.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${cancelRace.code}/cancel`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])
    assert.equal(
      [startedWithCancel.response.status, cancelled.response.status].filter(
        (status) => status === 200,
      ).length,
      1,
    )
    const cancelRoom = database
      .prepare("SELECT status FROM rooms WHERE code = ?")
      .get(cancelRace.code)
    assert.equal(
      ["in_progress", "cancelled"].includes(cancelRoom.status),
      true,
    )

    const unpublishRace = await makeLobby(
      organizer,
      "Гонка start unpublish",
    )
    const [startedWithUnpublish, unpublished] = await Promise.all([
      request(`/api/rooms/${unpublishRace.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
      request(`/api/quizzes/${unpublishRace.quiz.id}/unpublish`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])
    assert.equal(startedWithUnpublish.response.status, 200)
    assert.equal(unpublished.response.status, 409)
    const invariant = database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM rooms
         INNER JOIN quizzes ON quizzes.id = rooms.quiz_id
         LEFT JOIN games ON games.room_id = rooms.id
         WHERE
           rooms.code = ?
           AND (
             rooms.status != 'in_progress'
             OR quizzes.status != 'published'
             OR games.id IS NULL
           )`,
      )
      .get(unpublishRace.code).count
    assert.equal(invariant, 0)
  })

  it("сохраняет in_progress, snapshot и players после повторного открытия", async () => {
    const lobby = await makeLobby(organizer, "Перезапуск базы")
    await request(`/api/rooms/${lobby.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })

    const reopened = new Database(databasePath, { readonly: true })
    const stored = reopened
      .prepare(
        `SELECT
           rooms.status,
           COUNT(DISTINCT games.id) AS games_count,
           COUNT(DISTINCT game_questions.id) AS questions_count,
           COUNT(DISTINCT players.id) AS players_count
         FROM rooms
         LEFT JOIN games ON games.room_id = rooms.id
         LEFT JOIN game_questions ON game_questions.game_id = games.id
         LEFT JOIN players ON players.game_id = games.id
         WHERE rooms.code = ?`,
      )
      .get(lobby.code)
    assert.deepEqual(stored, {
      games_count: 1,
      players_count: 1,
      questions_count: 2,
      status: "in_progress",
    })
    reopened.close()
  })

  it("отправляет lobby:started после COMMIT только нужной комнате", async () => {
    const main = await makeLobby(organizer, "Socket start")
    const other = await makeLobby(otherOrganizer, "Socket isolation", {
      members: [secondParticipant],
    })
    const ownerSocket = socketClient(organizer.cookie)
    const otherSocket = socketClient(otherOrganizer.cookie)
    await Promise.all([connect(ownerSocket), connect(otherSocket)])
    assert.equal((await subscribe(ownerSocket, main.code)).ok, true)
    assert.equal((await subscribe(otherSocket, other.code)).ok, true)

    let otherReceived = false
    const markOther = () => {
      otherReceived = true
    }
    otherSocket.on("lobby:started", markOther)
    const eventPromise = waitForEvent(ownerSocket, "lobby:started")
    const startRequest = request(`/api/rooms/${main.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    const [event, started] = await Promise.all([eventPromise, startRequest])
    await delay(80)
    otherSocket.off("lobby:started", markOther)

    assert.equal(started.response.status, 200)
    assert.deepEqual(event, { code: main.code })
    assert.deepEqual(Object.keys(event), ["code"])
    assert.equal(otherReceived, false)
    assert.doesNotMatch(
      JSON.stringify(event),
      /snapshot|questions|options|correct|user_id|room_id|game_id/i,
    )

    const refreshed = await request(`/api/rooms/${main.code}`, {
      cookie: organizer.cookie,
    })
    assert.equal(refreshed.payload.room.status, "in_progress")
  })

  it("не отправляет started при rollback или повторном start", async () => {
    const noPlayers = await makeLobby(organizer, "Socket rollback", {
      members: [],
    })
    const socket = socketClient(organizer.cookie)
    await connect(socket)
    assert.equal((await subscribe(socket, noPlayers.code)).ok, true)

    await expectNoEvent(socket, "lobby:started", async () => {
      const denied = await request(`/api/rooms/${noPlayers.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      })
      assert.equal(denied.response.status, 409)
    })

    const normal = await makeLobby(organizer, "Socket repeat")
    assert.equal((await subscribe(socket, normal.code)).ok, true)
    const firstEvent = waitForEvent(socket, "lobby:started")
    const first = await request(`/api/rooms/${normal.code}/start`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(first.response.status, 200)
    await firstEvent

    await expectNoEvent(socket, "lobby:started", async () => {
      const repeated = await request(`/api/rooms/${normal.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      })
      assert.equal(repeated.response.status, 200)
    })
  })

  it("ошибка notifier не откатывает уже зафиксированный start", async () => {
    const lobby = await makeLobby(organizer, "Ошибка notifier")
    const originalNotifyStarted = lobbyNotifier.notifyStarted
    lobbyNotifier.notifyStarted = () => {
      throw new Error("synthetic notifier failure")
    }

    try {
      const result = await request(`/api/rooms/${lobby.code}/start`, {
        cookie: organizer.cookie,
        method: "POST",
      })
      assert.equal(result.response.status, 200)
      assert.equal(result.payload.room.status, "in_progress")
    } finally {
      lobbyNotifier.notifyStarted = originalNotifyStarted
    }

    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM games
           INNER JOIN rooms ON rooms.id = games.room_id
           WHERE rooms.code = ?`,
        )
        .get(lobby.code).count,
      1,
    )
    assert.deepEqual(database.pragma("foreign_key_check"), [])
  })
})
