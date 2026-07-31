import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"

function createTemporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quizwave-quizzes-"))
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

describe("API метаданных квизов", { concurrency: false }, () => {
  let baseUrl
  let database
  let directory
  let foreignQuiz
  let httpServer
  let organizerCookie
  let otherOrganizerCookie
  let ownedQuiz
  let participantCookie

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
    const { payload, response } = await request("/api/auth/register", {
      method: "POST",
      body: {
        name,
        email,
        password: "wavepass",
        role,
      },
    })

    assert.equal(response.status, 201)

    return {
      cookie: response.headers.get("set-cookie").split(";")[0],
      user: payload.user,
    }
  }

  before(async () => {
    directory = createTemporaryDirectory()
    database = createDatabase(path.join(directory, "quiz-api-test.db"))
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

    const organizer = await registerUser({
      email: "owner@example.com",
      name: "Первый организатор",
      role: "organizer",
    })
    const otherOrganizer = await registerUser({
      email: "other@example.com",
      name: "Второй организатор",
      role: "organizer",
    })
    const participant = await registerUser({
      email: "participant@example.com",
      name: "Участник",
      role: "participant",
    })

    organizerCookie = organizer.cookie
    otherOrganizerCookie = otherOrganizer.cookie
    participantCookie = participant.cookie
  })

  after(async () => {
    await close(httpServer)
    database.close()
    removeTemporaryDirectory(directory)
  })

  it("организатор успешно создаёт квиз", async () => {
    const { payload, response } = await request("/api/quizzes", {
      cookie: organizerCookie,
      method: "POST",
      body: {
        title: "История интернета",
        description: "Короткий квиз о сети",
        category: "IT",
        rules: "Выберите один ответ.",
        answerTimeSeconds: 25,
      },
    })

    assert.equal(response.status, 201)
    assert.equal(payload.quiz.title, "История интернета")
    assert.equal(payload.quiz.category, "IT")
    assert.equal(payload.quiz.answerTimeSeconds, 25)
    assert.equal(payload.quiz.status, "draft")
    assert.equal(Object.hasOwn(payload.quiz, "ownerId"), false)

    ownedQuiz = payload.quiz
  })

  it("участник не может создать квиз", async () => {
    const { payload, response } = await request("/api/quizzes", {
      cookie: participantCookie,
      method: "POST",
      body: {
        title: "Недоступный квиз",
        description: "",
        category: "Общее",
        rules: "",
        answerTimeSeconds: 20,
      },
    })

    assert.equal(response.status, 403)
    assert.equal(payload.error, "Только организатор может управлять квизами.")
  })

  it("неавторизованный пользователь получает 401", async () => {
    const { payload, response } = await request("/api/quizzes")

    assert.equal(response.status, 401)
    assert.equal(payload.error, "Требуется войти в аккаунт.")
  })

  it("организатор получает только свои квизы", async () => {
    const foreignCreation = await request("/api/quizzes", {
      cookie: otherOrganizerCookie,
      method: "POST",
      body: {
        title: "Чужой квиз",
        description: "Принадлежит второму организатору",
        category: "Кино",
        rules: "",
        answerTimeSeconds: 30,
      },
    })

    assert.equal(foreignCreation.response.status, 201)
    foreignQuiz = foreignCreation.payload.quiz

    const { payload, response } = await request("/api/quizzes", {
      cookie: organizerCookie,
    })

    assert.equal(response.status, 200)
    assert.deepEqual(
      payload.quizzes.map((quiz) => quiz.id),
      [ownedQuiz.id],
    )
  })

  it("организатор получает собственный квиз", async () => {
    const { payload, response } = await request(`/api/quizzes/${ownedQuiz.id}`, {
      cookie: organizerCookie,
    })

    assert.equal(response.status, 200)
    assert.equal(payload.quiz.id, ownedQuiz.id)
    assert.equal(payload.quiz.title, "История интернета")
  })

  it("получение чужого квиза возвращает 404", async () => {
    const { payload, response } = await request(`/api/quizzes/${foreignQuiz.id}`, {
      cookie: organizerCookie,
    })

    assert.equal(response.status, 404)
    assert.equal(payload.error, "Квиз не найден.")
  })

  it("организатор успешно редактирует собственный квиз", async () => {
    const { payload, response } = await request(`/api/quizzes/${ownedQuiz.id}`, {
      cookie: organizerCookie,
      method: "PATCH",
      body: {
        title: "История Всемирной паутины",
        category: "История",
        answerTimeSeconds: 40,
      },
    })

    assert.equal(response.status, 200)
    assert.equal(payload.quiz.title, "История Всемирной паутины")
    assert.equal(payload.quiz.category, "История")
    assert.equal(payload.quiz.answerTimeSeconds, 40)
    assert.equal(payload.quiz.description, "Короткий квиз о сети")

    ownedQuiz = payload.quiz
  })

  it("редактирование чужого квиза возвращает 404", async () => {
    const { payload, response } = await request(`/api/quizzes/${foreignQuiz.id}`, {
      cookie: organizerCookie,
      method: "PATCH",
      body: {
        title: "Попытка изменения",
      },
    })

    assert.equal(response.status, 404)
    assert.equal(payload.error, "Квиз не найден.")
  })

  it("некорректные и служебные поля не записываются", async () => {
    const invalidBodies = [
      {
        title: "К",
        description: "",
        category: "Общее",
        rules: "",
        answerTimeSeconds: 20,
      },
      {
        title: "Некорректная категория",
        description: "",
        category: "Спорт",
        rules: "",
        answerTimeSeconds: 20,
      },
      {
        title: "Некорректное время",
        description: "",
        category: "Общее",
        rules: "",
        answerTimeSeconds: 301,
      },
      {
        title: "Дробное время",
        description: "",
        category: "Общее",
        rules: "",
        answerTimeSeconds: 10.5,
      },
      {
        title: "Попытка смены владельца",
        description: "",
        category: "Общее",
        rules: "",
        answerTimeSeconds: 20,
        organizer_id: 2,
      },
    ]

    const beforeCount = database.prepare("SELECT COUNT(*) AS count FROM quizzes").get().count

    for (const body of invalidBodies) {
      const result = await request("/api/quizzes", {
        body,
        cookie: organizerCookie,
        method: "POST",
      })

      assert.equal(result.response.status, 400)
      assert.equal(typeof result.payload.error, "string")
    }

    const forbiddenPatch = await request(`/api/quizzes/${ownedQuiz.id}`, {
      cookie: organizerCookie,
      method: "PATCH",
      body: {
        status: "published",
      },
    })

    assert.equal(forbiddenPatch.response.status, 400)
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM quizzes").get().count,
      beforeCount,
    )
    assert.equal(
      database.prepare("SELECT status FROM quizzes WHERE id = ?").get(ownedQuiz.id)
        .status,
      "draft",
    )
  })

  it("организатор успешно удаляет собственный квиз", async () => {
    const { payload, response } = await request(`/api/quizzes/${ownedQuiz.id}`, {
      cookie: organizerCookie,
      method: "DELETE",
    })

    assert.equal(response.status, 200)
    assert.deepEqual(payload, { ok: true })
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM quizzes WHERE id = ?").get(ownedQuiz.id)
        .count,
      0,
    )
  })

  it("удаление чужого квиза возвращает 404", async () => {
    const { payload, response } = await request(`/api/quizzes/${foreignQuiz.id}`, {
      cookie: organizerCookie,
      method: "DELETE",
    })

    assert.equal(response.status, 404)
    assert.equal(payload.error, "Квиз не найден.")
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM quizzes WHERE id = ?").get(foreignQuiz.id)
        .count,
      1,
    )
  })
})
