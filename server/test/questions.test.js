import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import Database from "better-sqlite3"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"

function createTemporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quizwave-questions-"))
}

function removeTemporaryDirectory(directory) {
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

function singleQuestion(overrides = {}) {
  return {
    text: "Какой протокол используется для защищённого веб-соединения?",
    type: "single_choice",
    options: [
      { text: "HTTPS", isCorrect: true },
      { text: "FTP", isCorrect: false },
      { text: "SMTP", isCorrect: false },
    ],
    ...overrides,
  }
}

function multipleQuestion(overrides = {}) {
  return {
    text: "Какие из этих языков выполняются в современном браузере?",
    type: "multiple_choice",
    options: [
      { text: "JavaScript", isCorrect: true },
      { text: "WebAssembly", isCorrect: true },
      { text: "SQL", isCorrect: false },
    ],
    ...overrides,
  }
}

test("база версии 3 обновляет вопросы до актуальной версии без потери данных", () => {
  const directory = createTemporaryDirectory()
  const databasePath = path.join(directory, "legacy-v3.db")
  const legacyDatabase = new Database(databasePath)

  legacyDatabase.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('participant', 'organizer')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      image_url TEXT,
      answer_type TEXT NOT NULL DEFAULT 'single',
      position INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
      UNIQUE (quiz_id, position)
    );
    CREATE TABLE options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      is_correct INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
      UNIQUE (question_id, position)
    );
    INSERT INTO users (name, email, password_hash, role)
    VALUES ('Старый организатор', 'legacy-owner@example.com', 'hash', 'organizer');
    INSERT INTO quizzes (
      owner_id,
      title,
      description,
      category,
      rules,
      answer_time_seconds,
      status
    )
    VALUES (1, 'Сохранённый квиз', '', 'IT', '', 20, 'draft');
    INSERT INTO questions (quiz_id, text, answer_type, position)
    VALUES (1, 'Сохранится ли старый вопрос?', 'single', 0);
    INSERT INTO options (question_id, text, is_correct, position)
    VALUES
      (1, 'Да', 1, 0),
      (1, 'Нет', 0, 1);
    PRAGMA user_version = 3;
  `)
  legacyDatabase.close()

  const migratedDatabase = createDatabase(databasePath)
  const migratedQuestion = migratedDatabase
    .prepare(
      `SELECT text, position, created_at, updated_at
       FROM questions
       WHERE id = 1`,
    )
    .get()

  assert.equal(migratedDatabase.pragma("user_version", { simple: true }), 12)
  assert.equal(migratedQuestion.text, "Сохранится ли старый вопрос?")
  assert.equal(migratedQuestion.position, 1)
  assert.ok(migratedQuestion.created_at)
  assert.ok(migratedQuestion.updated_at)
  assert.deepEqual(
    migratedDatabase
      .prepare(
        "SELECT text, position FROM options WHERE question_id = 1 ORDER BY position",
      )
      .all(),
    [
      { text: "Да", position: 1 },
      { text: "Нет", position: 2 },
    ],
  )

  migratedDatabase.close()
  removeTemporaryDirectory(directory)
})

describe("API вопросов квиза", { concurrency: false }, () => {
  let baseUrl
  let database
  let directory
  let foreignQuestion
  let foreignQuiz
  let httpServer
  let multiple
  let organizerCookie
  let otherOrganizerCookie
  let ownedQuiz
  let participantCookie
  let single

  async function request(pathname, { body, cookie, method = "GET" } = {}) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const payload = await response.json()

    return { payload, response }
  }

  async function registerUser({ email, name, role }) {
    const result = await request("/api/auth/register", {
      method: "POST",
      body: {
        name,
        email,
        password: "wavepass",
        role,
      },
    })

    assert.equal(result.response.status, 201)
    return result.response.headers.get("set-cookie").split(";")[0]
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

  before(async () => {
    directory = createTemporaryDirectory()
    database = createDatabase(path.join(directory, "questions-api-test.db"))
    httpServer = createServer(
      createApp({
        database,
        clientOrigin: "http://localhost:5173",
        isProduction: false,
        questionImageDirectory: path.join(directory, "question-images"),
      }),
    )
    await listen(httpServer)

    const address = httpServer.address()
    baseUrl = `http://127.0.0.1:${address.port}`

    organizerCookie = await registerUser({
      email: "question-owner@example.com",
      name: "Организатор вопросов",
      role: "organizer",
    })
    otherOrganizerCookie = await registerUser({
      email: "question-other@example.com",
      name: "Другой организатор",
      role: "organizer",
    })
    participantCookie = await registerUser({
      email: "question-player@example.com",
      name: "Участник",
      role: "participant",
    })
    ownedQuiz = await createQuiz(organizerCookie, "Квиз с вопросами")
    foreignQuiz = await createQuiz(otherOrganizerCookie, "Чужой квиз")
  })

  after(async () => {
    await close(httpServer)
    database.close()
    removeTemporaryDirectory(directory)
  })

  it("создаёт вопрос с одиночным выбором атомарно", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: singleQuestion(),
    })

    assert.equal(result.response.status, 201)
    assert.equal(result.payload.question.type, "single_choice")
    assert.equal(result.payload.question.position, 1)
    assert.equal(result.payload.question.options.length, 3)
    assert.equal(
      result.payload.question.options.filter((option) => option.isCorrect).length,
      1,
    )
    single = result.payload.question
  })

  it("создаёт вопрос с множественным выбором", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: multipleQuestion(),
    })

    assert.equal(result.response.status, 201)
    assert.equal(result.payload.question.type, "multiple_choice")
    assert.equal(result.payload.question.position, 2)
    assert.equal(
      result.payload.question.options.filter((option) => option.isCorrect).length,
      2,
    )
    multiple = result.payload.question
  })

  it("отклоняет вопрос с одним вариантом", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: singleQuestion({
        options: [{ text: "Только один", isCorrect: true }],
      }),
    })

    assert.equal(result.response.status, 400)
  })

  it("отклоняет одиночный выбор без правильного ответа", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: singleQuestion({
        options: [
          { text: "Первый", isCorrect: false },
          { text: "Второй", isCorrect: false },
        ],
      }),
    })

    assert.equal(result.response.status, 400)
  })

  it("отклоняет одиночный выбор с несколькими правильными ответами", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: singleQuestion({
        options: [
          { text: "Первый", isCorrect: true },
          { text: "Второй", isCorrect: true },
        ],
      }),
    })

    assert.equal(result.response.status, 400)
  })

  it("отклоняет множественный выбор только с одним правильным ответом", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: multipleQuestion({
        options: [
          { text: "Первый", isCorrect: true },
          { text: "Второй", isCorrect: false },
        ],
      }),
    })

    assert.equal(result.response.status, 400)
  })

  it("отклоняет повторяющиеся варианты после нормализации", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: singleQuestion({
        options: [
          { text: "Одинаковый", isCorrect: true },
          { text: " одинаковый ", isCorrect: false },
        ],
      }),
    })

    assert.equal(result.response.status, 400)
    assert.match(result.payload.error, /не должны повторяться/)
  })

  it("возвращает вопросы и варианты в порядке позиций", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
    })

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.quiz.title, "Квиз с вопросами")
    assert.deepEqual(
      result.payload.questions.map((question) => question.id),
      [single.id, multiple.id],
    )
    assert.deepEqual(
      result.payload.questions.map((question) => question.position),
      [1, 2],
    )
    assert.deepEqual(
      result.payload.questions[0].options.map((option) => option.position),
      [1, 2, 3],
    )
  })

  it("успешно редактирует вопрос и полностью заменяет варианты", async () => {
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${single.id}`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: multipleQuestion({
          text: "Какие технологии относятся к веб-платформе?",
        }),
      },
    )

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.question.type, "multiple_choice")
    assert.equal(result.payload.question.options.length, 3)
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM options WHERE question_id = ?")
        .get(single.id).count,
      3,
    )
    single = result.payload.question
  })

  it("не допускает частичного изменения при ошибке одного варианта", async () => {
    const before = await request(
      `/api/quizzes/${ownedQuiz.id}/questions`,
      { cookie: organizerCookie },
    )
    const beforeQuestion = before.payload.questions.find(
      (question) => question.id === single.id,
    )
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${single.id}`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: multipleQuestion({
          text: "Этот текст не должен сохраниться",
          options: [
            { text: "Повтор", isCorrect: true },
            { text: " повтор ", isCorrect: true },
          ],
        }),
      },
    )
    const afterResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions`,
      { cookie: organizerCookie },
    )
    const afterQuestion = afterResult.payload.questions.find(
      (question) => question.id === single.id,
    )

    assert.equal(result.response.status, 400)
    assert.deepEqual(afterQuestion, beforeQuestion)
  })

  it("удаляет вопрос вместе с его вариантами", async () => {
    const optionCountBefore = database
      .prepare("SELECT COUNT(*) AS count FROM options WHERE question_id = ?")
      .get(single.id).count
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${single.id}`,
      {
        cookie: organizerCookie,
        method: "DELETE",
      },
    )

    assert.ok(optionCountBefore > 0)
    assert.equal(result.response.status, 200)
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM questions WHERE id = ?")
        .get(single.id).count,
      0,
    )
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM options WHERE question_id = ?")
        .get(single.id).count,
      0,
    )
  })

  it("после удаления восстанавливает последовательные позиции", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
    })

    assert.deepEqual(
      result.payload.questions.map((question) => question.position),
      [1],
    )
    multiple = result.payload.questions[0]
  })

  it("меняет порядок полным списком идентификаторов", async () => {
    const created = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
      method: "POST",
      body: singleQuestion({ text: "Какой вопрос теперь должен быть первым?" }),
    })
    const added = created.payload.question
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/reorder`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: { questionIds: [added.id, multiple.id] },
      },
    )

    assert.equal(created.response.status, 201)
    assert.equal(result.response.status, 200)
    assert.deepEqual(
      result.payload.questions.map((question) => [
        question.id,
        question.position,
      ]),
      [
        [added.id, 1],
        [multiple.id, 2],
      ],
    )
  })

  it("не принимает чужой идентификатор при изменении порядка", async () => {
    const created = await request(`/api/quizzes/${foreignQuiz.id}/questions`, {
      cookie: otherOrganizerCookie,
      method: "POST",
      body: singleQuestion({ text: "Вопрос другого организатора" }),
    })
    foreignQuestion = created.payload.question
    const before = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: organizerCookie,
    })
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/reorder`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: {
          questionIds: [
            before.payload.questions[0].id,
            foreignQuestion.id,
          ],
        },
      },
    )
    const afterResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions`,
      { cookie: organizerCookie },
    )

    assert.equal(created.response.status, 201)
    assert.equal(result.response.status, 404)
    assert.deepEqual(afterResult.payload.questions, before.payload.questions)
  })

  it("неавторизованный пользователь получает 401", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`)

    assert.equal(result.response.status, 401)
    assert.equal(result.payload.error, "Требуется войти в аккаунт.")
  })

  it("участник получает 403", async () => {
    const result = await request(`/api/quizzes/${ownedQuiz.id}/questions`, {
      cookie: participantCookie,
    })

    assert.equal(result.response.status, 403)
    assert.equal(result.payload.error, "Только организатор может управлять квизами.")
  })

  it("чужой квиз скрывается за ответом 404", async () => {
    const result = await request(`/api/quizzes/${foreignQuiz.id}/questions`, {
      cookie: organizerCookie,
    })

    assert.equal(result.response.status, 404)
    assert.equal(result.payload.error, "Квиз не найден.")
  })

  it("чужой вопрос нельзя изменить или удалить через свой квиз", async () => {
    const updateResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${foreignQuestion.id}`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: singleQuestion(),
      },
    )
    const deleteResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${foreignQuestion.id}`,
      {
        cookie: organizerCookie,
        method: "DELETE",
      },
    )

    assert.equal(updateResult.response.status, 404)
    assert.equal(deleteResult.response.status, 404)
  })

  it("запрещает служебные поля вопроса и варианта", async () => {
    const rootField = await request(
      `/api/quizzes/${ownedQuiz.id}/questions`,
      {
        cookie: organizerCookie,
        method: "POST",
        body: singleQuestion({ quiz_id: foreignQuiz.id }),
      },
    )
    const optionField = await request(
      `/api/quizzes/${ownedQuiz.id}/questions`,
      {
        cookie: organizerCookie,
        method: "POST",
        body: singleQuestion({
          options: [
            { text: "Первый", isCorrect: true, question_id: 999 },
            { text: "Второй", isCorrect: false },
          ],
        }),
      },
    )

    assert.equal(rootField.response.status, 400)
    assert.equal(optionField.response.status, 400)
  })
})
