import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import Database from "better-sqlite3"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"

const FIXTURES = {
  jpeg: {
    buffer: Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==",
      "base64",
    ),
    mimeType: "image/jpeg",
    name: "one-pixel.jpg",
  },
  png: {
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XrVjAAAAAElFTkSuQmCC",
      "base64",
    ),
    mimeType: "image/png",
    name: "one-pixel.png",
  },
  webp: {
    buffer: Buffer.from(
      "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
      "base64",
    ),
    mimeType: "image/webp",
    name: "one-pixel.webp",
  },
}

function createTemporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quizwave-images-"))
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

function imageForm(fixture, overrides = {}) {
  const form = new FormData()
  form.append(
    "image",
    new Blob([overrides.buffer ?? fixture.buffer], {
      type: overrides.mimeType ?? fixture.mimeType,
    }),
    overrides.name ?? fixture.name,
  )
  return form
}

test("база версии 4 обновляется до актуальной версии без потери legacy-данных", () => {
  const directory = createTemporaryDirectory()
  const databasePath = path.join(directory, "legacy-v4.db")
  const legacyDatabase = new Database(databasePath)

  legacyDatabase.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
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
      position INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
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
    INSERT INTO users (name, email, password_hash, role)
    VALUES ('Организатор', 'legacy-image@example.com', 'hash', 'organizer');
    INSERT INTO quizzes (
      owner_id,
      title,
      category,
      answer_time_seconds,
      status
    )
    VALUES (1, 'Legacy-квиз', 'IT', 20, 'draft');
    INSERT INTO questions (
      quiz_id,
      text,
      image_url,
      answer_type,
      position,
      created_at,
      updated_at
    )
    VALUES (
      1,
      'Сохранится ли legacy-вопрос?',
      'legacy/path/image.jpg',
      'single',
      1,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    );
    INSERT INTO options (question_id, text, is_correct, position)
    VALUES (1, 'Да', 1, 1), (1, 'Нет', 0, 2);
    PRAGMA user_version = 4;
  `)
  legacyDatabase.close()

  const migratedDatabase = createDatabase(databasePath)
  const question = migratedDatabase
    .prepare(
      `SELECT
         text,
         image_url,
         image_mime_type,
         image_size_bytes
       FROM questions
       WHERE id = 1`,
    )
    .get()

  assert.equal(migratedDatabase.pragma("user_version", { simple: true }), 12)
  assert.equal(question.text, "Сохранится ли legacy-вопрос?")
  assert.equal(question.image_url, "legacy/path/image.jpg")
  assert.equal(question.image_mime_type, null)
  assert.equal(question.image_size_bytes, null)
  assert.equal(
    migratedDatabase
      .prepare("SELECT COUNT(*) AS count FROM options WHERE question_id = 1")
      .get().count,
    2,
  )

  migratedDatabase.close()
  removeTemporaryDirectory(directory)
})

describe("API изображений вопросов", { concurrency: false }, () => {
  let accessQuestion
  let baseUrl
  let database
  let directory
  let foreignQuestion
  let foreignQuiz
  let httpServer
  let imageDirectory
  let organizerCookie
  let otherOrganizerCookie
  let ownedQuestion
  let ownedQuiz
  let participantCookie
  let storedFilename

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

  async function createQuestion(cookie, quizId, text) {
    const result = await request(`/api/quizzes/${quizId}/questions`, {
      cookie,
      method: "POST",
      body: {
        text,
        type: "single_choice",
        options: [
          { text: "Правильный", isCorrect: true },
          { text: "Неправильный", isCorrect: false },
        ],
      },
    })

    assert.equal(result.response.status, 201)
    assert.equal(result.payload.question.image, null)
    return result.payload.question
  }

  async function uploadImage({
    cookie = organizerCookie,
    fixture,
    questionId = ownedQuestion.id,
    quizId = ownedQuiz.id,
    overrides,
  }) {
    return request(`/api/quizzes/${quizId}/questions/${questionId}/image`, {
      cookie,
      form: imageForm(fixture, overrides),
      method: "POST",
    })
  }

  function storedFiles() {
    return fs
      .readdirSync(imageDirectory)
      .filter((filename) => !filename.startsWith("."))
      .sort()
  }

  before(async () => {
    directory = createTemporaryDirectory()
    imageDirectory = path.join(directory, "question-images")
    database = createDatabase(path.join(directory, "images-api-test.db"))
    httpServer = createServer(
      createApp({
        database,
        clientOrigin: "http://localhost:5173",
        isProduction: false,
        questionImageDirectory: imageDirectory,
      }),
    )
    await listen(httpServer)

    const address = httpServer.address()
    baseUrl = `http://127.0.0.1:${address.port}`

    organizerCookie = await registerUser({
      email: "image-owner@example.com",
      name: "Организатор изображений",
      role: "organizer",
    })
    otherOrganizerCookie = await registerUser({
      email: "image-other@example.com",
      name: "Другой организатор",
      role: "organizer",
    })
    participantCookie = await registerUser({
      email: "image-player@example.com",
      name: "Участник",
      role: "participant",
    })
    ownedQuiz = await createQuiz(organizerCookie, "Квиз с изображениями")
    foreignQuiz = await createQuiz(otherOrganizerCookie, "Чужой квиз")
    ownedQuestion = await createQuestion(
      organizerCookie,
      ownedQuiz.id,
      "Какое изображение будет загружено?",
    )
    accessQuestion = await createQuestion(
      organizerCookie,
      ownedQuiz.id,
      "Кто может менять это изображение?",
    )
    foreignQuestion = await createQuestion(
      otherOrganizerCookie,
      foreignQuiz.id,
      "Чужой вопрос с изображением",
    )
  })

  after(async () => {
    await close(httpServer)
    database.close()
    removeTemporaryDirectory(directory)
  })

  it("успешно загружает JPEG с UUID-именем", async () => {
    const result = await uploadImage({ fixture: FIXTURES.jpeg })
    const stored = database
      .prepare(
        `SELECT image_url, image_mime_type, image_size_bytes
         FROM questions
         WHERE id = ?`,
      )
      .get(ownedQuestion.id)

    assert.equal(result.response.status, 200, JSON.stringify(result.payload))
    assert.deepEqual(result.payload.question.image, {
      url: `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}/image`,
      mime_type: "image/jpeg",
      size: FIXTURES.jpeg.buffer.length,
    })
    assert.match(
      stored.image_url,
      /^[0-9a-f-]{36}\.jpg$/,
    )
    assert.notEqual(stored.image_url, FIXTURES.jpeg.name)
    assert.equal(stored.image_mime_type, "image/jpeg")
    assert.equal(stored.image_size_bytes, FIXTURES.jpeg.buffer.length)
    assert.equal(path.dirname(path.join(imageDirectory, stored.image_url)), imageDirectory)
    assert.equal(fs.existsSync(path.join(imageDirectory, stored.image_url)), true)
    assert.equal(Object.hasOwn(result.payload.question.image, "filename"), false)
    storedFilename = stored.image_url
  })

  it("выдаёт сохранённое изображение с безопасными заголовками", async () => {
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}/image`,
      { cookie: organizerCookie },
    )

    assert.equal(result.response.status, 200)
    assert.equal(result.response.headers.get("content-type"), "image/jpeg")
    assert.equal(
      result.response.headers.get("x-content-type-options"),
      "nosniff",
    )
    assert.equal(result.response.headers.get("content-disposition"), "inline")
    assert.match(result.response.headers.get("cache-control"), /^private/)
    assert.deepEqual(result.payload, FIXTURES.jpeg.buffer)
  })

  it("успешно загружает PNG и удаляет заменённый JPEG", async () => {
    const oldFilename = storedFilename
    const result = await uploadImage({ fixture: FIXTURES.png })
    const stored = database
      .prepare("SELECT image_url FROM questions WHERE id = ?")
      .get(ownedQuestion.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.question.image.mime_type, "image/png")
    assert.match(stored.image_url, /\.png$/)
    assert.equal(fs.existsSync(path.join(imageDirectory, oldFilename)), false)
    assert.equal(fs.existsSync(path.join(imageDirectory, stored.image_url)), true)
    assert.deepEqual(storedFiles(), [stored.image_url])
    storedFilename = stored.image_url
  })

  it("успешно загружает WebP и удаляет заменённый PNG", async () => {
    const oldFilename = storedFilename
    const result = await uploadImage({ fixture: FIXTURES.webp })
    const stored = database
      .prepare("SELECT image_url FROM questions WHERE id = ?")
      .get(ownedQuestion.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.question.image.mime_type, "image/webp")
    assert.match(stored.image_url, /\.webp$/)
    assert.equal(fs.existsSync(path.join(imageDirectory, oldFilename)), false)
    assert.equal(fs.existsSync(path.join(imageDirectory, stored.image_url)), true)
    assert.deepEqual(storedFiles(), [stored.image_url])
    storedFilename = stored.image_url
  })

  it("возвращает изображение в существующих GET и PATCH вопроса", async () => {
    const listResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions`,
      { cookie: organizerCookie },
    )
    const updateResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}`,
      {
        cookie: organizerCookie,
        method: "PATCH",
        body: {
          text: "Какое изображение сохранено у вопроса?",
          type: "single_choice",
          options: [
            { text: "WebP", isCorrect: true },
            { text: "SVG", isCorrect: false },
          ],
        },
      },
    )
    const listedQuestion = listResult.payload.questions.find(
      (question) => question.id === ownedQuestion.id,
    )

    assert.equal(listResult.response.status, 200)
    assert.equal(updateResult.response.status, 200)
    assert.equal(listedQuestion.image.mime_type, "image/webp")
    assert.equal(updateResult.payload.question.image.mime_type, "image/webp")
  })

  it("отклоняет multipart-запрос без файла", async () => {
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}/image`,
      {
        cookie: organizerCookie,
        form: new FormData(),
        method: "POST",
      },
    )

    assert.equal(result.response.status, 400)
    assert.match(result.payload.error, /поле «image»/)
  })

  it("отклоняет неподдерживаемый формат", async () => {
    const result = await uploadImage({
      fixture: FIXTURES.png,
      overrides: {
        buffer: Buffer.from("<svg></svg>"),
        mimeType: "image/svg+xml",
        name: "picture.svg",
      },
    })

    assert.equal(result.response.status, 415)
    assert.match(result.payload.error, /JPEG, PNG и WebP/)
  })

  it("отклоняет повреждённый файл поддерживаемого формата", async () => {
    const corruptPng = Buffer.concat([
      FIXTURES.png.buffer.subarray(0, 8),
      Buffer.alloc(50),
    ])
    const result = await uploadImage({
      fixture: FIXTURES.png,
      overrides: { buffer: corruptPng },
    })

    assert.equal(result.response.status, 400)
    assert.match(result.payload.error, /повреждён/)
  })

  it("отклоняет ложный MIME и файл с ложным расширением", async () => {
    const falseMime = await uploadImage({
      fixture: FIXTURES.png,
      overrides: {
        mimeType: "image/jpeg",
        name: "pretends-to-be-jpeg.jpg",
      },
    })
    const falseExtension = await uploadImage({
      fixture: FIXTURES.png,
      overrides: {
        buffer: Buffer.from("not a png"),
        name: "not-really-an-image.png",
      },
    })

    assert.equal(falseMime.response.status, 415)
    assert.match(falseMime.payload.error, /не соответствует содержимому/)
    assert.equal(falseExtension.response.status, 415)
  })

  it("отклоняет файл больше 5 МБ", async () => {
    const result = await uploadImage({
      fixture: FIXTURES.png,
      overrides: {
        buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
      },
    })

    assert.equal(result.response.status, 413)
    assert.match(result.payload.error, /5 МБ/)
  })

  it("не принимает несколько файлов", async () => {
    const form = imageForm(FIXTURES.png)
    form.append(
      "image",
      new Blob([FIXTURES.jpeg.buffer], { type: FIXTURES.jpeg.mimeType }),
      FIXTURES.jpeg.name,
    )
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}/image`,
      {
        cookie: organizerCookie,
        form,
        method: "POST",
      },
    )

    assert.equal(result.response.status, 400)
    assert.match(result.payload.error, /только один файл/)
  })

  it("не оставляет файлов-сирот после ошибок загрузки", () => {
    assert.deepEqual(storedFiles(), [storedFilename])
    assert.equal(
      database
        .prepare("SELECT image_url FROM questions WHERE id = ?")
        .get(ownedQuestion.id).image_url,
      storedFilename,
    )
  })

  it("удаляет изображение через API и очищает поля базы", async () => {
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}/image`,
      {
        cookie: organizerCookie,
        method: "DELETE",
      },
    )
    const stored = database
      .prepare(
        `SELECT image_url, image_mime_type, image_size_bytes
         FROM questions
         WHERE id = ?`,
      )
      .get(ownedQuestion.id)

    assert.equal(result.response.status, 200)
    assert.equal(result.payload.question.image, null)
    assert.equal(fs.existsSync(path.join(imageDirectory, storedFilename)), false)
    assert.deepEqual(stored, {
      image_url: null,
      image_mime_type: null,
      image_size_bytes: null,
    })
    assert.deepEqual(storedFiles(), [])
  })

  it("возвращает 404 для отсутствующего изображения", async () => {
    const getResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}/image`,
      { cookie: organizerCookie },
    )
    const deleteResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${ownedQuestion.id}/image`,
      {
        cookie: organizerCookie,
        method: "DELETE",
      },
    )

    assert.equal(getResult.response.status, 404)
    assert.equal(deleteResult.response.status, 404)
  })

  it("удаляет файл вместе с вопросом", async () => {
    const question = await createQuestion(
      organizerCookie,
      ownedQuiz.id,
      "Этот вопрос будет удалён вместе с файлом",
    )
    const upload = await uploadImage({
      fixture: FIXTURES.jpeg,
      questionId: question.id,
    })
    const filename = database
      .prepare("SELECT image_url FROM questions WHERE id = ?")
      .get(question.id).image_url
    const result = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${question.id}`,
      {
        cookie: organizerCookie,
        method: "DELETE",
      },
    )

    assert.equal(upload.response.status, 200)
    assert.equal(result.response.status, 200)
    assert.equal(fs.existsSync(path.join(imageDirectory, filename)), false)
  })

  it("удаляет все файлы вместе с квизом", async () => {
    const quiz = await createQuiz(organizerCookie, "Квиз для удаления")
    const first = await createQuestion(
      organizerCookie,
      quiz.id,
      "Первый удаляемый вопрос",
    )
    const second = await createQuestion(
      organizerCookie,
      quiz.id,
      "Второй удаляемый вопрос",
    )
    await uploadImage({
      fixture: FIXTURES.png,
      questionId: first.id,
      quizId: quiz.id,
    })
    await uploadImage({
      fixture: FIXTURES.webp,
      questionId: second.id,
      quizId: quiz.id,
    })
    const filenames = database
      .prepare(
        "SELECT image_url FROM questions WHERE quiz_id = ? ORDER BY id",
      )
      .all(quiz.id)
      .map((row) => row.image_url)
    const result = await request(`/api/quizzes/${quiz.id}`, {
      cookie: organizerCookie,
      method: "DELETE",
    })

    assert.equal(result.response.status, 200)
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM quizzes WHERE id = ?")
        .get(quiz.id).count,
      0,
    )
    filenames.forEach((filename) => {
      assert.equal(fs.existsSync(path.join(imageDirectory, filename)), false)
    })
  })

  it("возвращает 401 гостю", async () => {
    const result = await uploadImage({
      cookie: null,
      fixture: FIXTURES.png,
      questionId: accessQuestion.id,
    })

    assert.equal(result.response.status, 401)
  })

  it("возвращает 403 участнику", async () => {
    const uploadResult = await uploadImage({
      cookie: participantCookie,
      fixture: FIXTURES.png,
      questionId: accessQuestion.id,
    })
    const getResult = await request(
      `/api/quizzes/${ownedQuiz.id}/questions/${accessQuestion.id}/image`,
      { cookie: participantCookie },
    )

    assert.equal(uploadResult.response.status, 403)
    assert.equal(getResult.response.status, 403)
  })

  it("скрывает чужой квиз за 404", async () => {
    const result = await uploadImage({
      fixture: FIXTURES.png,
      questionId: foreignQuestion.id,
      quizId: foreignQuiz.id,
    })

    assert.equal(result.response.status, 404)
    assert.equal(result.payload.error, "Квиз не найден.")
  })

  it("скрывает чужой вопрос за 404", async () => {
    const result = await uploadImage({
      fixture: FIXTURES.png,
      questionId: foreignQuestion.id,
      quizId: ownedQuiz.id,
    })

    assert.equal(result.response.status, 404)
    assert.equal(result.payload.error, "Вопрос не найден.")
  })

  it("не оставляет неожиданных файлов после всех сценариев", () => {
    assert.deepEqual(storedFiles(), [])
  })
})
