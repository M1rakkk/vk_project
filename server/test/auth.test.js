import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import bcrypt from "bcryptjs"
import Database from "better-sqlite3"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"

function createTemporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quizwave-auth-"))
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

test("база версии 1 обновляется до актуальной версии без потери данных", () => {
  const directory = createTemporaryDirectory()
  const databasePath = path.join(directory, "legacy.db")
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
      answer_time_seconds INTEGER NOT NULL DEFAULT 20
        CHECK (answer_time_seconds BETWEEN 5 AND 180),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );
    INSERT INTO users (name, email, password_hash, role)
    VALUES ('Сохранённый пользователь', 'legacy@example.com', 'existing-hash', 'participant');
    INSERT INTO quizzes (
      owner_id,
      title,
      description,
      category,
      rules,
      answer_time_seconds
    )
    VALUES (1, 'Старый квиз', '', 'Общее', '', 30);
    PRAGMA user_version = 1;
  `)
  legacyDatabase.close()

  const migratedDatabase = createDatabase(databasePath)

  assert.equal(migratedDatabase.pragma("user_version", { simple: true }), 12)
  assert.equal(
    migratedDatabase
      .prepare("SELECT name FROM users WHERE email = ?")
      .get("legacy@example.com").name,
    "Сохранённый пользователь",
  )
  assert.equal(
    migratedDatabase
      .prepare(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'sessions'",
      )
      .get().count,
    1,
  )
  assert.equal(
    migratedDatabase
      .prepare("SELECT status FROM quizzes WHERE title = ?")
      .get("Старый квиз").status,
    "draft",
  )

  migratedDatabase.close()
  removeTemporaryDirectory(directory)
})

describe("API авторизации", { concurrency: false }, () => {
  let baseUrl
  let database
  let directory
  let httpServer
  let loginCookie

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

  before(async () => {
    directory = createTemporaryDirectory()
    database = createDatabase(path.join(directory, "api-test.db"))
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
  })

  after(async () => {
    await close(httpServer)
    database.close()
    removeTemporaryDirectory(directory)
  })

  it("успешно регистрирует пользователя и сохраняет только хеш пароля", async () => {
    const { payload, response } = await request("/api/auth/register", {
      method: "POST",
      body: {
        name: "Мария Волкова",
        email: "MARIA@EXAMPLE.COM",
        password: "wavepass",
        role: "organizer",
      },
    })

    assert.equal(response.status, 201)
    assert.deepEqual(payload.user, {
      id: 1,
      name: "Мария Волкова",
      email: "maria@example.com",
      role: "organizer",
    })
    assert.equal(Object.hasOwn(payload.user, "password"), false)
    assert.equal(Object.hasOwn(payload.user, "password_hash"), false)

    const storedUser = database
      .prepare("SELECT password_hash FROM users WHERE id = ?")
      .get(payload.user.id)

    assert.notEqual(storedUser.password_hash, "wavepass")
    assert.equal(await bcrypt.compare("wavepass", storedUser.password_hash), true)

    const setCookie = response.headers.get("set-cookie")
    assert.match(setCookie, /^quizwave_session=/)
    assert.match(setCookie, /HttpOnly/i)
    assert.match(setCookie, /SameSite=Lax/i)
    assert.match(setCookie, /Max-Age=604800/i)
    assert.doesNotMatch(setCookie, /;\s*Secure/i)
  })

  it("отклоняет повторную регистрацию с тем же email", async () => {
    const { payload, response } = await request("/api/auth/register", {
      method: "POST",
      body: {
        name: "Другая Мария",
        email: "Maria@Example.com",
        password: "another-pass",
        role: "participant",
      },
    })

    assert.equal(response.status, 409)
    assert.equal(payload.error, "Пользователь с таким email уже существует.")
  })

  it("успешно выполняет вход", async () => {
    const { payload, response } = await request("/api/auth/login", {
      method: "POST",
      body: {
        email: "MARIA@example.com",
        password: "wavepass",
      },
    })

    assert.equal(response.status, 200)
    assert.equal(payload.user.email, "maria@example.com")
    assert.equal(payload.user.role, "organizer")
    assert.equal(Object.hasOwn(payload.user, "password_hash"), false)

    loginCookie = response.headers.get("set-cookie").split(";")[0]
  })

  it("отклоняет неправильный пароль", async () => {
    const { payload, response } = await request("/api/auth/login", {
      method: "POST",
      body: {
        email: "maria@example.com",
        password: "wrong-password",
      },
    })

    assert.equal(response.status, 401)
    assert.equal(payload.error, "Неверный email или пароль.")
  })

  it("возвращает текущего пользователя по сессии", async () => {
    const { payload, response } = await request("/api/auth/me", {
      cookie: loginCookie,
    })

    assert.equal(response.status, 200)
    assert.deepEqual(payload.user, {
      id: 1,
      name: "Мария Волкова",
      email: "maria@example.com",
      role: "organizer",
    })
  })

  it("удаляет сессию при выходе и закрывает последующий доступ", async () => {
    const logout = await request("/api/auth/logout", {
      cookie: loginCookie,
      method: "POST",
    })

    assert.equal(logout.response.status, 200)
    assert.deepEqual(logout.payload, { ok: true })
    assert.match(
      logout.response.headers.get("set-cookie"),
      /^quizwave_session=;.*Expires=Thu, 01 Jan 1970 00:00:00 GMT/i,
    )

    const me = await request("/api/auth/me", { cookie: loginCookie })

    assert.equal(me.response.status, 401)
    assert.equal(me.payload.error, "Требуется войти в аккаунт.")
  })
})
