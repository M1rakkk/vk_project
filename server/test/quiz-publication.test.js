import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import Database from "better-sqlite3"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"

const PNG_FIXTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XrVjAAAAAElFTkSuQmCC",
  "base64",
)

function temporaryDirectory(prefix = "quizwave-publication-") {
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

function singleQuestion(text = "Какой вариант является правильным?") {
  return {
    text,
    type: "single_choice",
    options: [
      { text: "Правильный", isCorrect: true },
      { text: "Неправильный", isCorrect: false },
    ],
  }
}

function multipleQuestion(text = "Какие варианты являются правильными?") {
  return {
    text,
    type: "multiple_choice",
    options: [
      { text: "Первый", isCorrect: true },
      { text: "Второй", isCorrect: true },
      { text: "Третий", isCorrect: false },
    ],
  }
}

function imageForm(buffer = PNG_FIXTURE) {
  const form = new FormData()
  form.append(
    "image",
    new Blob([buffer], { type: "image/png" }),
    "question.png",
  )
  return form
}

test("миграция v5 → v6 сохраняет связанные данные и метаданные изображения", () => {
  const directory = temporaryDirectory("quizwave-v5-v6-")
  const databasePath = path.join(directory, "legacy-v5.db")
  const imageDirectory = path.join(directory, "question-images")
  const imageFilename = "11111111-1111-4111-8111-111111111111.png"
  fs.mkdirSync(imageDirectory)
  fs.writeFileSync(path.join(imageDirectory, imageFilename), PNG_FIXTURE)
  const legacy = new Database(databasePath)

  legacy.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('participant', 'organizer')),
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
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status = 'draft'),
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
      answer_type TEXT NOT NULL DEFAULT 'single',
      position INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
      UNIQUE (quiz_id, position)
    );
    CREATE TABLE options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      is_correct INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
      UNIQUE (question_id, position)
    );
    CREATE INDEX idx_quizzes_owner ON quizzes(owner_id);
    INSERT INTO users (name, email, password_hash, role)
    VALUES ('Организатор', 'migration-v6@example.com', 'hash', 'organizer');
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES ('session-hash', 1, '2099-01-01 00:00:00');
    INSERT INTO quizzes (
      owner_id, title, description, category, rules,
      answer_time_seconds, status
    )
    VALUES (1, 'Сохранённый квиз', 'Описание', 'IT', 'Правила', 30, 'draft');
    INSERT INTO questions (
      quiz_id, text, image_url, image_mime_type, image_size_bytes,
      answer_type, position
    )
    VALUES (
      1, 'Сохранённый вопрос', '${imageFilename}', 'image/png',
      ${PNG_FIXTURE.length}, 'single', 1
    );
    INSERT INTO options (question_id, text, is_correct, position)
    VALUES (1, 'Да', 1, 1), (1, 'Нет', 0, 2);
    PRAGMA user_version = 5;
  `)
  legacy.close()

  const migrated = createDatabase(databasePath)
  const quiz = migrated
    .prepare("SELECT status, published_at FROM quizzes WHERE id = 1")
    .get()
  const question = migrated
    .prepare(
      `SELECT text, image_url, image_mime_type, image_size_bytes
       FROM questions WHERE id = 1`,
    )
    .get()

  assert.equal(migrated.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(quiz, { status: "draft", published_at: null })
  assert.deepEqual(question, {
    text: "Сохранённый вопрос",
    image_url: imageFilename,
    image_mime_type: "image/png",
    image_size_bytes: PNG_FIXTURE.length,
  })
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
  assert.equal(
    fs.readFileSync(path.join(imageDirectory, imageFilename)).equals(PNG_FIXTURE),
    true,
  )

  migrated.close()
  removeDirectory(directory)
})

describe("готовность и публикация квиза", { concurrency: false }, () => {
  let baseUrl
  let database
  let databasePath
  let directory
  let draftAfterUnpublish
  let emptyQuiz
  let foreignQuiz
  let httpServer
  let imageDirectory
  let imageQuiz
  let imageQuestion
  let multipleQuiz
  let organizerCookie
  let otherOrganizerCookie
  let participantCookie
  let publishedImageFilename
  let publishedQuiz
  let publishedQuestion
  let singleQuiz

  async function request(
    pathname,
    { body, cookie, form, method = "GET" } = {},
  ) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: form ?? (body ? JSON.stringify(body) : undefined),
    })
    const contentType = response.headers.get("content-type") ?? ""
    const payload = contentType.includes("application/json")
      ? await response.json()
      : Buffer.from(await response.arrayBuffer())

    return { payload, response }
  }

  async function register({ email, name, role }) {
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
    assert.equal(result.payload.quiz.publishedAt, null)
    return result.payload.quiz
  }

  async function createQuestion(cookie, quizId, question) {
    const result = await request(`/api/quizzes/${quizId}/questions`, {
      cookie,
      method: "POST",
      body: question,
    })
    assert.equal(result.response.status, 201, JSON.stringify(result.payload))
    return result.payload.question
  }

  async function readiness(
    quizId,
    cookie = organizerCookie,
  ) {
    return request(`/api/quizzes/${quizId}/readiness`, { cookie })
  }

  async function publish(
    quizId,
    cookie = organizerCookie,
  ) {
    return request(`/api/quizzes/${quizId}/publish`, {
      cookie,
      method: "POST",
    })
  }

  function storedFiles() {
    return fs.existsSync(imageDirectory)
      ? fs.readdirSync(imageDirectory).filter((name) => !name.startsWith(".")).sort()
      : []
  }

  before(async () => {
    directory = temporaryDirectory()
    imageDirectory = path.join(directory, "question-images")
    databasePath = path.join(directory, "publication.db")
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

    organizerCookie = await register({
      email: "publication-owner@example.com",
      name: "Организатор публикации",
      role: "organizer",
    })
    otherOrganizerCookie = await register({
      email: "publication-other@example.com",
      name: "Другой организатор",
      role: "organizer",
    })
    participantCookie = await register({
      email: "publication-participant@example.com",
      name: "Участник",
      role: "participant",
    })

    emptyQuiz = await createQuiz(organizerCookie, "Пустой квиз")
    singleQuiz = await createQuiz(organizerCookie, "Готовый single")
    await createQuestion(
      organizerCookie,
      singleQuiz.id,
      singleQuestion(),
    )
    multipleQuiz = await createQuiz(organizerCookie, "Готовый multiple")
    await createQuestion(
      organizerCookie,
      multipleQuiz.id,
      multipleQuestion(),
    )
    imageQuiz = await createQuiz(organizerCookie, "Готовый с изображением")
    imageQuestion = await createQuestion(
      organizerCookie,
      imageQuiz.id,
      singleQuestion("Какое изображение приложено к вопросу?"),
    )
    const upload = await request(
      `/api/quizzes/${imageQuiz.id}/questions/${imageQuestion.id}/image`,
      {
        cookie: organizerCookie,
        form: imageForm(),
        method: "POST",
      },
    )
    assert.equal(upload.response.status, 200, JSON.stringify(upload.payload))

    foreignQuiz = await createQuiz(otherOrganizerCookie, "Чужой квиз")
  })

  after(async () => {
    await close(httpServer)
    database.close()
    removeDirectory(directory)
  })

  it("объясняет неготовность пустого квиза", async () => {
    const result = await readiness(emptyQuiz.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.ready, false)
    assert.deepEqual(result.payload.summary, {
      questions_count: 0,
      questions_with_images: 0,
    })
    assert.equal(
      result.payload.issues.some((item) => item.code === "NO_QUESTIONS"),
      true,
    )
  })

  it("признаёт готовым корректный single_choice", async () => {
    const result = await readiness(singleQuiz.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.ready, true)
    assert.deepEqual(result.payload.issues, [])
  })

  it("признаёт готовым корректный multiple_choice", async () => {
    const result = await readiness(multipleQuiz.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.ready, true)
  })

  it("проверяет существующее корректное изображение", async () => {
    const result = await readiness(imageQuiz.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.ready, true)
    assert.equal(result.payload.summary.questions_with_images, 1)
  })

  it("отказывает при отсутствующем файле изображения", async () => {
    const record = database
      .prepare("SELECT image_url FROM questions WHERE id = ?")
      .get(imageQuestion.id)
    const filePath = path.join(imageDirectory, record.image_url)
    const buffer = fs.readFileSync(filePath)
    fs.unlinkSync(filePath)

    const result = await readiness(imageQuiz.id)

    assert.equal(result.payload.ready, false)
    assert.equal(
      result.payload.issues.some((item) => item.code === "IMAGE_FILE_MISSING"),
      true,
    )
    fs.writeFileSync(filePath, buffer)
  })

  it("отказывает при несогласованных метаданных изображения", async () => {
    const record = database
      .prepare(
        `SELECT image_url, image_mime_type, image_size_bytes
         FROM questions WHERE id = ?`,
      )
      .get(imageQuestion.id)
    database
      .prepare(
        `UPDATE questions
         SET image_mime_type = NULL, image_size_bytes = NULL
         WHERE id = ?`,
      )
      .run(imageQuestion.id)

    const result = await readiness(imageQuiz.id)

    assert.equal(result.payload.ready, false)
    assert.equal(
      result.payload.issues.some(
        (item) => item.code === "IMAGE_METADATA_INCONSISTENT",
      ),
      true,
    )
    database
      .prepare(
        `UPDATE questions
         SET image_mime_type = ?, image_size_bytes = ?
         WHERE id = ?`,
      )
      .run(record.image_mime_type, record.image_size_bytes, imageQuestion.id)
  })

  it("находит нарушенные позиции вопросов", async () => {
    const second = await createQuestion(
      organizerCookie,
      singleQuiz.id,
      singleQuestion("Второй вопрос для проверки позиции"),
    )
    database
      .prepare("UPDATE questions SET position = 3 WHERE id = ?")
      .run(second.id)

    const result = await readiness(singleQuiz.id)

    assert.equal(result.payload.ready, false)
    assert.equal(
      result.payload.issues.some(
        (item) => item.code === "QUESTION_POSITIONS_INVALID",
      ),
      true,
    )
    database
      .prepare("UPDATE questions SET position = 2 WHERE id = ?")
      .run(second.id)
  })

  it("находит нарушенные позиции вариантов", async () => {
    const questionId = database
      .prepare("SELECT id FROM questions WHERE quiz_id = ? ORDER BY position LIMIT 1")
      .get(multipleQuiz.id).id
    const optionId = database
      .prepare(
        "SELECT id FROM options WHERE question_id = ? ORDER BY position DESC LIMIT 1",
      )
      .get(questionId).id
    database
      .prepare("UPDATE options SET position = 4 WHERE id = ?")
      .run(optionId)

    const result = await readiness(multipleQuiz.id)

    assert.equal(result.payload.ready, false)
    assert.equal(
      result.payload.issues.some(
        (item) => item.code === "OPTION_POSITIONS_INVALID",
      ),
      true,
    )
    database
      .prepare("UPDATE options SET position = 3 WHERE id = ?")
      .run(optionId)
  })

  it("отказывает в публикации неготового квиза", async () => {
    const result = await publish(emptyQuiz.id)

    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "QUIZ_NOT_READY")
    assert.equal(Array.isArray(result.payload.issues), true)
    assert.equal(
      database.prepare("SELECT status FROM quizzes WHERE id = ?").get(emptyQuiz.id)
        .status,
      "draft",
    )
  })

  it("публикует готовый квиз и сохраняет published_at", async () => {
    publishedQuiz = imageQuiz
    publishedQuestion = imageQuestion
    publishedImageFilename = database
      .prepare("SELECT image_url FROM questions WHERE id = ?")
      .get(publishedQuestion.id).image_url
    const result = await publish(publishedQuiz.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.quiz.status, "published")
    assert.equal(typeof result.payload.quiz.publishedAt, "string")
    assert.ok(result.payload.quiz.publishedAt.length > 0)
    assert.equal(result.payload.readiness.ready, true)
  })

  it("сохраняет published после повторного открытия базы", () => {
    const reopened = new Database(databasePath, { readonly: true })
    const quiz = reopened
      .prepare("SELECT status, published_at FROM quizzes WHERE id = ?")
      .get(publishedQuiz.id)

    assert.equal(quiz.status, "published")
    assert.ok(quiz.published_at)
    reopened.close()
  })

  it("отказывает в повторной публикации", async () => {
    const result = await publish(publishedQuiz.id)

    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "QUIZ_ALREADY_PUBLISHED")
  })

  it("запрещает изменение метаданных и удаление опубликованного квиза", async () => {
    const patch = await request(`/api/quizzes/${publishedQuiz.id}`, {
      cookie: organizerCookie,
      method: "PATCH",
      body: { title: "Новое название" },
    })
    const remove = await request(`/api/quizzes/${publishedQuiz.id}`, {
      cookie: organizerCookie,
      method: "DELETE",
    })

    assert.equal(patch.response.status, 409)
    assert.equal(patch.payload.code, "QUIZ_NOT_EDITABLE")
    assert.equal(remove.response.status, 409)
    assert.equal(remove.payload.code, "QUIZ_NOT_EDITABLE")
  })

  it("запрещает создание, изменение, удаление и reorder вопросов", async () => {
    const create = await request(
      `/api/quizzes/${publishedQuiz.id}/questions`,
      {
        cookie: organizerCookie,
        method: "POST",
        body: singleQuestion("Нельзя создать этот вопрос"),
      },
    )
    const patch = await request(
      `/api/quizzes/${publishedQuiz.id}/questions/${publishedQuestion.id}`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: singleQuestion("Нельзя изменить этот вопрос"),
      },
    )
    const reorder = await request(
      `/api/quizzes/${publishedQuiz.id}/questions/reorder`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: { questionIds: [publishedQuestion.id] },
      },
    )
    const remove = await request(
      `/api/quizzes/${publishedQuiz.id}/questions/${publishedQuestion.id}`,
      {
        cookie: organizerCookie,
        method: "DELETE",
      },
    )

    for (const result of [create, patch, reorder, remove]) {
      assert.equal(result.response.status, 409)
      assert.equal(result.payload.code, "QUIZ_NOT_EDITABLE")
    }
  })

  it("запрещает загрузку, замену и удаление изображения без файлов-сирот", async () => {
    const beforeFiles = storedFiles()
    const oldBuffer = fs.readFileSync(
      path.join(imageDirectory, publishedImageFilename),
    )
    const upload = await request(
      `/api/quizzes/${publishedQuiz.id}/questions/${publishedQuestion.id}/image`,
      {
        cookie: organizerCookie,
        form: imageForm(Buffer.concat([PNG_FIXTURE])),
        method: "POST",
      },
    )
    const remove = await request(
      `/api/quizzes/${publishedQuiz.id}/questions/${publishedQuestion.id}/image`,
      {
        cookie: organizerCookie,
        method: "DELETE",
      },
    )

    assert.equal(upload.response.status, 409)
    assert.equal(upload.payload.code, "QUIZ_NOT_EDITABLE")
    assert.equal(remove.response.status, 409)
    assert.equal(remove.payload.code, "QUIZ_NOT_EDITABLE")
    assert.deepEqual(storedFiles(), beforeFiles)
    assert.equal(
      fs
        .readFileSync(path.join(imageDirectory, publishedImageFilename))
        .equals(oldBuffer),
      true,
    )
  })

  it("разрешает владельцу читать вопросы и изображение опубликованного квиза", async () => {
    const questions = await request(
      `/api/quizzes/${publishedQuiz.id}/questions`,
      { cookie: organizerCookie },
    )
    const image = await request(
      `/api/quizzes/${publishedQuiz.id}/questions/${publishedQuestion.id}/image`,
      { cookie: organizerCookie },
    )

    assert.equal(questions.response.status, 200)
    assert.equal(questions.payload.quiz.status, "published")
    assert.equal(questions.payload.questions[0].options[0].isCorrect, true)
    assert.equal(image.response.status, 200)
    assert.equal(image.response.headers.get("content-type"), "image/png")
    assert.equal(image.payload.equals(PNG_FIXTURE), true)
  })

  it("возвращает опубликованный квиз в draft и очищает published_at", async () => {
    const result = await request(
      `/api/quizzes/${publishedQuiz.id}/unpublish`,
      {
        cookie: organizerCookie,
        method: "POST",
      },
    )

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.quiz.status, "draft")
    assert.equal(result.payload.quiz.publishedAt, null)
    draftAfterUnpublish = result.payload.quiz
  })

  it("отказывает в unpublish уже чернового квиза", async () => {
    const result = await request(
      `/api/quizzes/${draftAfterUnpublish.id}/unpublish`,
      {
        cookie: organizerCookie,
        method: "POST",
      },
    )

    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "QUIZ_NOT_PUBLISHED")
  })

  it("после unpublish снова разрешает редактирование и повторную публикацию", async () => {
    const patch = await request(
      `/api/quizzes/${draftAfterUnpublish.id}/questions/${publishedQuestion.id}`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: singleQuestion("Вопрос снова можно редактировать"),
      },
    )
    const republish = await publish(draftAfterUnpublish.id)

    assert.equal(patch.response.status, 200)
    assert.equal(patch.payload.question.text, "Вопрос снова можно редактировать")
    assert.equal(republish.response.status, 200)
    assert.equal(republish.payload.quiz.status, "published")
  })

  it("сохраняет 401, 403 и скрывающий чужой квиз 404", async () => {
    const guest = await readiness(singleQuiz.id, null)
    const participant = await readiness(singleQuiz.id, participantCookie)
    const foreign = await readiness(foreignQuiz.id, organizerCookie)

    assert.equal(guest.response.status, 401)
    assert.equal(participant.response.status, 403)
    assert.equal(foreign.response.status, 404)
  })

  it("не принимает status и published_at в обычных маршрутах", async () => {
    const createWithStatus = await request("/api/quizzes", {
      cookie: organizerCookie,
      method: "POST",
      body: {
        title: "Запрещённый статус",
        description: "",
        category: "IT",
        rules: "",
        answerTimeSeconds: 20,
        status: "published",
      },
    })
    const patchPublishedAt = await request(`/api/quizzes/${singleQuiz.id}`, {
      cookie: organizerCookie,
      method: "PATCH",
      body: { published_at: "2099-01-01 00:00:00" },
    })
    const patchPublishedAtCamel = await request(`/api/quizzes/${singleQuiz.id}`, {
      cookie: organizerCookie,
      method: "PATCH",
      body: { publishedAt: "2099-01-01 00:00:00" },
    })

    assert.equal(createWithStatus.response.status, 400)
    assert.equal(patchPublishedAt.response.status, 400)
    assert.equal(patchPublishedAtCamel.response.status, 400)
  })
})
