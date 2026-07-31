import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import Database from "better-sqlite3"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"
import {
  generateRoomCode,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_PATTERN,
} from "../src/rooms/code.js"
import { createLobby } from "../src/services/rooms.js"
import { createQuestionImageStorage } from "../src/storage/question-images.js"

const PNG_FIXTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XrVjAAAAAElFTkSuQmCC",
  "base64",
)

function temporaryDirectory(prefix = "quizwave-rooms-") {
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

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }

      resolve()
    })
  })
}

function singleQuestion(text = "Какой вариант правильный?") {
  return {
    text,
    type: "single_choice",
    options: [
      { text: "Правильный", isCorrect: true },
      { text: "Неправильный", isCorrect: false },
    ],
  }
}

test("миграция v6 → актуальную схему сохраняет данные и создаёт модель комнат", () => {
  const directory = temporaryDirectory("quizwave-v6-v7-")
  const databasePath = path.join(directory, "legacy-v6.db")
  const imageDirectory = path.join(directory, "question-images")
  const filename = "11111111-1111-4111-8111-111111111111.png"
  fs.mkdirSync(imageDirectory)
  fs.writeFileSync(path.join(imageDirectory, filename), PNG_FIXTURE)

  const initial = createDatabase(databasePath)
  initial.exec(`
    INSERT INTO users (name, email, password_hash, role)
    VALUES ('Сохранённый организатор', 'v7@example.com', 'hash', 'organizer');
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES ('saved-session', 1, '2099-01-01 00:00:00');
    INSERT INTO quizzes (
      owner_id, title, description, category, rules,
      answer_time_seconds, status, published_at
    )
    VALUES (
      1, 'Сохранённый квиз', 'Описание', 'IT', 'Правила',
      30, 'published', '2026-07-30 10:00:00'
    );
    INSERT INTO questions (
      quiz_id, text, image_url, image_mime_type, image_size_bytes,
      answer_type, position
    )
    VALUES (
      1, 'Сохранённый вопрос', '${filename}', 'image/png',
      ${PNG_FIXTURE.length}, 'single', 1
    );
    INSERT INTO options (question_id, text, is_correct, position)
    VALUES (1, 'Да', 1, 1), (1, 'Нет', 0, 2);
    DROP TABLE room_participants;
    DROP TABLE rooms;
    PRAGMA user_version = 6;
  `)
  initial.close()

  const migrated = createDatabase(databasePath)

  assert.equal(migrated.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(
    migrated
      .prepare(
        `SELECT title, status, published_at
         FROM quizzes WHERE id = 1`,
      )
      .get(),
    {
      title: "Сохранённый квиз",
      status: "published",
      published_at: "2026-07-30 10:00:00",
    },
  )
  assert.deepEqual(
    migrated
      .prepare(
        `SELECT text, image_url, image_mime_type, image_size_bytes
         FROM questions WHERE id = 1`,
      )
      .get(),
    {
      text: "Сохранённый вопрос",
      image_url: filename,
      image_mime_type: "image/png",
      image_size_bytes: PNG_FIXTURE.length,
    },
  )
  assert.equal(
    migrated.prepare("SELECT COUNT(*) AS count FROM users").get().count,
    1,
  )
  assert.equal(
    migrated.prepare("SELECT COUNT(*) AS count FROM sessions").get().count,
    1,
  )
  assert.equal(
    migrated.prepare("SELECT COUNT(*) AS count FROM options").get().count,
    2,
  )
  assert.deepEqual(migrated.pragma("foreign_key_check"), [])

  const tables = migrated
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name IN ('rooms', 'room_participants')
       ORDER BY name`,
    )
    .all()
    .map(({ name }) => name)
  assert.deepEqual(tables, ["room_participants", "rooms"])

  const indexes = migrated
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'index' AND tbl_name IN ('rooms', 'room_participants')`,
    )
    .all()
    .map(({ name }) => name)
  assert.equal(indexes.includes("idx_rooms_one_active_per_quiz"), true)
  assert.equal(indexes.includes("idx_room_participants_active"), true)

  const roomForeignKeys = migrated.pragma("foreign_key_list(rooms)")
  const participantForeignKeys = migrated.pragma(
    "foreign_key_list(room_participants)",
  )
  assert.equal(
    roomForeignKeys.some(
      (foreignKey) =>
        foreignKey.table === "quizzes" && foreignKey.on_delete === "CASCADE",
    ),
    true,
  )
  assert.equal(
    participantForeignKeys.some(
      (foreignKey) =>
        foreignKey.table === "rooms" && foreignKey.on_delete === "CASCADE",
    ),
    true,
  )
  assert.equal(
    participantForeignKeys.some(
      (foreignKey) =>
        foreignKey.table === "users" && foreignKey.on_delete === "CASCADE",
    ),
    true,
  )
  assert.equal(
    fs.readFileSync(path.join(imageDirectory, filename)).equals(PNG_FIXTURE),
    true,
  )

  migrated.close()
  removeDirectory(directory)
})

test("генератор использует заданный безопасный алфавит и не вызывает Math.random", () => {
  assert.equal(ROOM_CODE_ALPHABET, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

  for (let index = 0; index < 100; index += 1) {
    assert.match(generateRoomCode(), ROOM_CODE_PATTERN)
  }

  const source = fs.readFileSync(
    new URL("../src/rooms/code.js", import.meta.url),
    "utf8",
  )
  assert.doesNotMatch(source, /Math\.random/)
})

describe("REST API комнат ожидания", { concurrency: false }, () => {
  let baseUrl
  let database
  let databasePath
  let directory
  let draftQuiz
  let foreignQuiz
  let httpServer
  let imageDirectory
  let mainQuiz
  let mainRoom
  let organizer
  let otherOrganizer
  let participant
  let secondParticipant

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
    const payload = await response.json()

    return { payload, response }
  }

  async function register(email, name, role) {
    const result = await request("/api/auth/register", {
      method: "POST",
      body: {
        email,
        name,
        password: "wavepass",
        role,
      },
    })
    assert.equal(result.response.status, 201)
    return {
      cookie: result.response.headers.get("set-cookie").split(";")[0],
      user: result.payload.user,
    }
  }

  async function createQuiz(cookie, title) {
    const result = await request("/api/quizzes", {
      cookie,
      method: "POST",
      body: {
        title,
        description: "",
        category: "IT",
        rules: "",
        answerTimeSeconds: 20,
      },
    })
    assert.equal(result.response.status, 201)
    return result.payload.quiz
  }

  async function addQuestion(cookie, quizId, text) {
    const result = await request(`/api/quizzes/${quizId}/questions`, {
      cookie,
      method: "POST",
      body: singleQuestion(text),
    })
    assert.equal(result.response.status, 201)
    return result.payload.question
  }

  async function makePublished(cookie, title) {
    const quiz = await createQuiz(cookie, title)
    await addQuestion(cookie, quiz.id, `Вопрос для квиза «${title}»`)
    const published = await request(`/api/quizzes/${quiz.id}/publish`, {
      cookie,
      method: "POST",
    })
    assert.equal(published.response.status, 200)
    return published.payload.quiz
  }

  before(async () => {
    directory = temporaryDirectory()
    databasePath = path.join(directory, "rooms-test.db")
    imageDirectory = path.join(directory, "question-images")
    database = createDatabase(databasePath)
    httpServer = createServer(
      createApp({
        database,
        clientOrigin: "http://localhost:5173",
        isProduction: false,
        questionImageDirectory: imageDirectory,
      }),
    )
    await listen(httpServer)
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`

    organizer = await register(
      "rooms-owner@example.com",
      "Организатор комнат",
      "organizer",
    )
    otherOrganizer = await register(
      "rooms-other@example.com",
      "Другой организатор",
      "organizer",
    )
    participant = await register(
      "rooms-player@example.com",
      "Анна с очень длинным именем участника",
      "participant",
    )
    secondParticipant = await register(
      "rooms-outsider@example.com",
      "Неподключённый участник",
      "participant",
    )

    draftQuiz = await createQuiz(organizer.cookie, "Черновик без комнаты")
    mainQuiz = await makePublished(organizer.cookie, "Главная комната")
    foreignQuiz = await makePublished(
      otherOrganizer.cookie,
      "Чужой опубликованный квиз",
    )
  })

  after(async () => {
    await close(httpServer)
    database.close()
    removeDirectory(directory)
  })

  it("гость получает 401 при создании комнаты", async () => {
    const result = await request("/api/rooms", {
      method: "POST",
      body: { quiz_id: mainQuiz.id },
    })
    assert.equal(result.response.status, 401)
  })

  it("participant получает 403 при создании комнаты", async () => {
    const result = await request("/api/rooms", {
      cookie: participant.cookie,
      method: "POST",
      body: { quiz_id: mainQuiz.id },
    })
    assert.equal(result.response.status, 403)
  })

  it("служебные поля нельзя передать при создании", async () => {
    const result = await request("/api/rooms", {
      cookie: organizer.cookie,
      method: "POST",
      body: {
        quiz_id: mainQuiz.id,
        code: "ABCDEF",
        status: "cancelled",
        created_at: "2000-01-01",
        cancelled_at: "2000-01-01",
        organizer_id: organizer.user.id,
        participants: [],
      },
    })
    assert.equal(result.response.status, 400)
    assert.equal(result.payload.code, "INVALID_ROOM_INPUT")
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM rooms WHERE quiz_id = ?")
        .get(mainQuiz.id).count,
      0,
    )
  })

  it("draft-квиз не позволяет создать комнату", async () => {
    const result = await request("/api/rooms", {
      cookie: organizer.cookie,
      method: "POST",
      body: { quiz_id: draftQuiz.id },
    })
    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "QUIZ_NOT_PUBLISHED")
  })

  it("чужой квиз скрывается ответом 404", async () => {
    const result = await request("/api/rooms", {
      cookie: organizer.cookie,
      method: "POST",
      body: { quiz_id: foreignQuiz.id },
    })
    assert.equal(result.response.status, 404)
  })

  it("создаёт lobby для собственного опубликованного квиза", async () => {
    const result = await request("/api/rooms", {
      cookie: organizer.cookie,
      method: "POST",
      body: { quiz_id: mainQuiz.id },
    })
    assert.equal(result.response.status, 201)
    assert.equal(result.payload.room.status, "lobby")
    assert.equal(result.payload.room.quiz.title, "Главная комната")
    assert.equal(result.payload.room.participantsCount, 0)
    assert.equal(result.payload.viewer.role, "organizer")
    mainRoom = result.payload.room
  })

  it("созданный код имеет шесть символов безопасного алфавита", () => {
    assert.match(mainRoom.code, ROOM_CODE_PATTERN)
    assert.equal(mainRoom.code.length, 6)
  })

  it("повторное создание возвращает существующую lobby", async () => {
    const result = await request("/api/rooms", {
      cookie: organizer.cookie,
      method: "POST",
      body: { quiz_id: mainQuiz.id },
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.code, mainRoom.code)
    assert.equal(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM rooms WHERE quiz_id = ? AND status = 'lobby'",
        )
        .get(mainQuiz.id).count,
      1,
    )
  })

  it("параллельные запросы не создают вторую lobby", async () => {
    const [first, second] = await Promise.all([
      request("/api/rooms", {
        cookie: organizer.cookie,
        method: "POST",
        body: { quiz_id: mainQuiz.id },
      }),
      request("/api/rooms", {
        cookie: organizer.cookie,
        method: "POST",
        body: { quiz_id: mainQuiz.id },
      }),
    ])
    assert.equal(first.response.status, 200)
    assert.equal(second.response.status, 200)
    assert.equal(first.payload.room.code, second.payload.room.code)
    assert.equal(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM rooms WHERE quiz_id = ? AND status = 'lobby'",
        )
        .get(mainQuiz.id).count,
      1,
    )
  })

  it("частичный уникальный индекс защищает одну lobby на квиз", () => {
    assert.throws(
      () =>
        database
          .prepare(
            `INSERT INTO rooms (quiz_id, code, status)
             VALUES (?, 'ABCDEF', 'lobby')`,
          )
          .run(mainQuiz.id),
      /UNIQUE constraint failed/,
    )
  })

  it("комната сохраняется после повторного открытия базы", () => {
    const reopened = new Database(databasePath, { readonly: true })
    const stored = reopened
      .prepare("SELECT code, status FROM rooms WHERE quiz_id = ?")
      .get(mainQuiz.id)
    assert.deepEqual(stored, { code: mainRoom.code, status: "lobby" })
    reopened.close()
  })

  it("искусственная коллизия кода обрабатывается ограниченно и безопасно", async () => {
    const occupiedQuiz = await makePublished(
      organizer.cookie,
      "Источник занятого кода",
    )
    const targetQuiz = await makePublished(
      organizer.cookie,
      "Квиз для проверки коллизии",
    )
    database
      .prepare(
        `INSERT INTO rooms (
           quiz_id, code, status, cancelled_at
         )
         VALUES (?, 'ABCDEF', 'cancelled', CURRENT_TIMESTAMP)`,
      )
      .run(occupiedQuiz.id)

    const codes = ["ABCDEF", "GHJKLM"]
    const result = createLobby({
      database,
      generateCode: () => codes.shift(),
      imageStorage: createQuestionImageStorage(imageDirectory),
      ownerId: organizer.user.id,
      quizId: targetQuiz.id,
    })

    assert.equal(result.state, "created")
    assert.equal(result.room.code, "GHJKLM")
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM rooms WHERE code = 'ABCDEF'")
        .get().count,
      1,
    )
  })

  it("коды комнат уникальны", () => {
    const codes = database
      .prepare("SELECT code FROM rooms")
      .all()
      .map(({ code }) => code)
    assert.equal(new Set(codes).size, codes.length)
  })

  it("не создаёт комнату, если опубликованный квиз утратил готовность", async () => {
    const imageQuiz = await createQuiz(
      organizer.cookie,
      "Квиз с исчезнувшим изображением",
    )
    const question = await addQuestion(
      organizer.cookie,
      imageQuiz.id,
      "Вопрос с временным изображением",
    )
    const form = new FormData()
    form.append(
      "image",
      new Blob([PNG_FIXTURE], { type: "image/png" }),
      "fixture.png",
    )
    const upload = await request(
      `/api/quizzes/${imageQuiz.id}/questions/${question.id}/image`,
      {
        cookie: organizer.cookie,
        form,
        method: "POST",
      },
    )
    assert.equal(upload.response.status, 200)
    const published = await request(`/api/quizzes/${imageQuiz.id}/publish`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(published.response.status, 200)
    const filename = database
      .prepare("SELECT image_url FROM questions WHERE id = ?")
      .get(question.id).image_url
    fs.rmSync(path.join(imageDirectory, filename))

    const result = await request("/api/rooms", {
      cookie: organizer.cookie,
      method: "POST",
      body: { quiz_id: imageQuiz.id },
    })
    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "QUIZ_NOT_READY")
    assert.equal(
      result.payload.issues.some(
        (currentIssue) => currentIssue.code === "IMAGE_FILE_MISSING",
      ),
      true,
    )
  })

  it("unpublish блокируется активной lobby", async () => {
    const result = await request(`/api/quizzes/${mainQuiz.id}/unpublish`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "QUIZ_HAS_ACTIVE_ROOM")
  })

  it("создание комнаты и unpublish не оставляют lobby у draft-квиза", async () => {
    const raceQuiz = await makePublished(
      organizer.cookie,
      "Проверка транзакционной гонки",
    )
    const [createResult, unpublishResult] = await Promise.all([
      request("/api/rooms", {
        cookie: organizer.cookie,
        method: "POST",
        body: { quiz_id: raceQuiz.id },
      }),
      request(`/api/quizzes/${raceQuiz.id}/unpublish`, {
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])

    assert.equal(
      [200, 201].includes(createResult.response.status) ||
        unpublishResult.response.status === 200,
      true,
    )
    const invariantViolation = database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM rooms
         INNER JOIN quizzes ON quizzes.id = rooms.quiz_id
         WHERE
           rooms.quiz_id = ?
           AND rooms.status = 'lobby'
           AND quizzes.status = 'draft'`,
      )
      .get(raceQuiz.id).count
    assert.equal(invariantViolation, 0)

    if ([200, 201].includes(createResult.response.status)) {
      await request(`/api/rooms/${createResult.payload.room.code}/cancel`, {
        cookie: organizer.cookie,
        method: "POST",
      })
    }
  })

  it("гость получает 401 при join", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/join`, {
      method: "POST",
    })
    assert.equal(result.response.status, 401)
  })

  it("organizer получает 403 при join", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 403)
  })

  it("некорректный код отклоняется до поиска комнаты", async () => {
    const result = await request("/api/rooms/ABCI01/join", {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 400)
    assert.equal(result.payload.code, "INVALID_ROOM_CODE")
  })

  it("несуществующий корректный код возвращает 404", async () => {
    const result = await request("/api/rooms/ZZZZZZ/join", {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 404)
    assert.equal(result.payload.code, "ROOM_NOT_FOUND")
  })

  it("нормализует код и подключает зарегистрированного участника", async () => {
    const result = await request(
      `/api/rooms/%20${mainRoom.code.toLowerCase()}%20/join`,
      {
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.code, mainRoom.code)
    assert.equal(result.payload.room.participantsCount, 1)
    assert.equal(result.payload.room.participants[0].isSelf, true)
  })

  it("join запрещает передачу служебных данных", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: secondParticipant.cookie,
      method: "POST",
      body: {
        user_id: secondParticipant.user.id,
        room_id: 1,
        name: "Подмена",
        role: "participant",
      },
    })
    assert.equal(result.response.status, 400)
    assert.equal(result.payload.code, "UNEXPECTED_FIELDS")
  })

  it("повторный join идемпотентен и не создаёт дубликат", async () => {
    const before = database
      .prepare(
        `SELECT id, joined_at FROM room_participants
         WHERE room_id = (SELECT id FROM rooms WHERE code = ?)
           AND user_id = ?`,
      )
      .get(mainRoom.code, participant.user.id)
    const result = await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: participant.cookie,
      method: "POST",
    })
    const afterRecord = database
      .prepare(
        `SELECT id, joined_at FROM room_participants
         WHERE room_id = (SELECT id FROM rooms WHERE code = ?)
           AND user_id = ?`,
      )
      .get(mainRoom.code, participant.user.id)

    assert.equal(result.response.status, 200)
    assert.deepEqual(afterRecord, before)
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM room_participants
           WHERE room_id = (SELECT id FROM rooms WHERE code = ?)
             AND user_id = ?`,
        )
        .get(mainRoom.code, participant.user.id).count,
      1,
    )
  })

  it("владелец получает стабильный список активных участников", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: organizer.cookie,
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.participantsCount, 1)
    assert.equal(
      result.payload.room.participants[0].displayName,
      participant.user.name,
    )
    assert.equal(result.payload.room.participants[0].isSelf, false)
  })

  it("ответ комнаты не раскрывает вопросы, ответы, email и внутренние данные", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: participant.cookie,
    })
    const serialized = JSON.stringify(result.payload)
    assert.equal(result.response.status, 200)
    assert.doesNotMatch(
      serialized,
      /questions|options|isCorrect|is_correct|password|session|image_url|@example\.com/i,
    )
  })

  it("подключённый participant получает lobby", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: participant.cookie,
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.viewer.role, "participant")
  })

  it("неподключённый participant получает скрывающий 404", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: secondParticipant.cookie,
    })
    assert.equal(result.response.status, 404)
  })

  it("другой organizer получает скрывающий 404", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: otherOrganizer.cookie,
    })
    assert.equal(result.response.status, 404)
  })

  it("participant успешно выходит из lobby", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/leave`, {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.ok, true)
  })

  it("вышедший участник исключён из списка и теряет доступ", async () => {
    const ownerView = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: organizer.cookie,
    })
    const participantView = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: participant.cookie,
    })
    assert.equal(ownerView.payload.room.participantsCount, 0)
    assert.equal(ownerView.payload.room.participants.length, 0)
    assert.equal(participantView.response.status, 404)
  })

  it("повторный leave возвращает понятный конфликт", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/leave`, {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "ROOM_ALREADY_LEFT")
  })

  it("участник может повторно подключиться после leave", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.participantsCount, 1)
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM room_participants
           WHERE room_id = (SELECT id FROM rooms WHERE code = ?)
             AND user_id = ?`,
        )
        .get(mainRoom.code, participant.user.id).count,
      1,
    )
  })

  it("participant получает 403 при отмене", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/cancel`, {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 403)
  })

  it("чужой organizer получает 404 при отмене", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/cancel`, {
      cookie: otherOrganizer.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 404)
  })

  it("владелец отменяет lobby с серверной датой", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/cancel`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.status, "cancelled")
    assert.equal(typeof result.payload.room.cancelledAt, "string")
    assert.equal(result.payload.room.cancelledAt.length > 0, true)
  })

  it("активный participant видит безопасное cancelled-состояние", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: participant.cookie,
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.status, "cancelled")
  })

  it("новый join после отмены запрещён", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: secondParticipant.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "ROOM_NOT_JOINABLE")
  })

  it("повторная отмена возвращает конфликт", async () => {
    const result = await request(`/api/rooms/${mainRoom.code}/cancel`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "ROOM_NOT_IN_LOBBY")
  })

  it("cancelled-состояние сохраняется после повторного открытия базы", () => {
    const reopened = new Database(databasePath, { readonly: true })
    const stored = reopened
      .prepare("SELECT status, cancelled_at FROM rooms WHERE code = ?")
      .get(mainRoom.code)
    assert.equal(stored.status, "cancelled")
    assert.equal(typeof stored.cancelled_at, "string")
    reopened.close()
  })

  it("после отмены комнаты квиз снова можно вернуть в draft", async () => {
    const result = await request(`/api/quizzes/${mainQuiz.id}/unpublish`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.quiz.status, "draft")
    assert.equal(result.payload.quiz.publishedAt, null)
  })

  it("внешние ключи остаются согласованными", () => {
    assert.deepEqual(database.pragma("foreign_key_check"), [])
  })
})
