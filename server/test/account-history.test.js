import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import {
  createSession,
  SESSION_COOKIE_NAME,
} from "../src/auth/sessions.js"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    if (!server?.listening) {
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

describe("история завершённых игр аккаунта", () => {
  let baseUrl
  let database
  let databasePath
  let directory
  let httpServer
  let organizer
  let participant
  let emptyUser
  let otherOrganizer
  let otherParticipant
  let tieParticipant
  let sequence = 0

  function addUser(name, role) {
    sequence += 1
    const result = database
      .prepare(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES (?, ?, 'test-hash', ?)`,
      )
      .run(name, `history-${sequence}@example.com`, role)
    const user = {
      id: Number(result.lastInsertRowid),
      name,
      role,
    }
    const session = createSession(database, user.id)
    user.cookie = `${SESSION_COOKIE_NAME}=${session.token}`
    return user
  }

  function addGame({
    code,
    finishedAt = null,
    organizer: gameOrganizer,
    players: gamePlayers = [],
    questionCount,
    status = "finished",
    title,
  }) {
    const gameResult = database
      .prepare(
        `INSERT INTO games (
           organizer_id,
           code,
           status,
           quiz_title_snapshot,
           answer_time_seconds_snapshot,
           started_at,
           finished_at
         ) VALUES (?, ?, ?, ?, 15, ?, ?)`,
      )
      .run(
        gameOrganizer.id,
        code,
        status,
        title,
        "2026-01-01T10:00:00.000Z",
        finishedAt,
      )
    const gameId = Number(gameResult.lastInsertRowid)

    for (let position = 1; position <= questionCount; position += 1) {
      database
        .prepare(
          `INSERT INTO game_questions (
             game_id, text, answer_type, position
           ) VALUES (?, ?, 'single', ?)`,
        )
        .run(gameId, `Snapshot-вопрос ${position}`, position)
    }

    for (const player of gamePlayers) {
      const playerResult = database
        .prepare(
          `INSERT INTO players (game_id, user_id, display_name)
           VALUES (?, ?, ?)`,
        )
        .run(gameId, player.user.id, player.user.name)

      if (player.score !== undefined) {
        database
          .prepare(
            `INSERT INTO game_results (game_id, player_id, score, place)
             VALUES (?, ?, ?, ?)`,
          )
          .run(
            gameId,
            Number(playerResult.lastInsertRowid),
            player.score,
            player.place,
          )
      }
    }

    return gameId
  }

  async function startServer() {
    const app = createApp({
      database,
      isProduction: false,
      questionImageDirectory: path.join(directory, "images"),
    })
    httpServer = createServer(app)
    await listen(httpServer)
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`
  }

  async function request(pathname, { cookie } = {}) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      headers: cookie ? { cookie } : {},
    })
    const payload = await response.json()
    return { payload, response }
  }

  before(async () => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "quizwave-account-history-"),
    )
    databasePath = path.join(directory, "history.db")
    database = createDatabase(databasePath)

    organizer = addUser("Организатор", "organizer")
    otherOrganizer = addUser("Другой организатор", "organizer")
    participant = addUser("Анна", "participant")
    tieParticipant = addUser("Борис", "participant")
    otherParticipant = addUser("Вера", "participant")
    emptyUser = addUser("Новый пользователь", "participant")

    addGame({
      code: "AAAAA2",
      finishedAt: "2026-03-03T12:00:00.000Z",
      organizer,
      players: [
        { place: 1, score: 2, user: participant },
        { place: 1, score: 2, user: tieParticipant },
      ],
      questionCount: 3,
      title: "Новый snapshot-квиз",
    })
    addGame({
      code: "AAAAA3",
      finishedAt: "2026-02-01T12:00:00.000Z",
      organizer,
      players: [{ place: 1, score: 1, user: participant }],
      questionCount: 2,
      title: "Старый snapshot-квиз",
    })
    addGame({
      code: "AAAAA4",
      organizer,
      players: [{ user: participant }],
      questionCount: 1,
      status: "active",
      title: "Незавершённая игра",
    })
    addGame({
      code: "AAAAA5",
      finishedAt: "2026-04-01T12:00:00.000Z",
      organizer: otherOrganizer,
      players: [
        { place: 1, score: 1, user: otherParticipant },
        { place: 2, score: 0, user: organizer },
      ],
      questionCount: 1,
      title: "Чужой проведённый квиз",
    })

    await startServer()
  })

  after(async () => {
    await closeServer(httpServer)
    database?.close()
    fs.rmSync(directory, { force: true, recursive: true })
  })

  it("требует авторизацию и запрещает query-параметры", async () => {
    const guest = await request("/api/account/history")
    const withQuery = await request("/api/account/history?user_id=1", {
      cookie: organizer.cookie,
    })

    assert.equal(guest.response.status, 401)
    assert.equal(withQuery.response.status, 400)
    assert.equal(withQuery.payload.code, "UNEXPECTED_QUERY_PARAMETERS")
  })

  it("возвращает новому пользователю две пустые коллекции", async () => {
    const result = await request("/api/account/history", {
      cookie: emptyUser.cookie,
    })

    assert.equal(result.response.status, 200)
    assert.deepEqual(result.payload, {
      organizedGames: [],
      participatedGames: [],
    })
  })

  it("показывает organizer только собственные завершённые игры от новых к старым", async () => {
    const result = await request("/api/account/history", {
      cookie: organizer.cookie,
    })

    assert.deepEqual(
      result.payload.organizedGames.map((game) => game.roomCode),
      ["AAAAA2", "AAAAA3"],
    )
    assert.deepEqual(result.payload.organizedGames[0], {
      roomCode: "AAAAA2",
      quizTitle: "Новый snapshot-квиз",
      finishedAt: "2026-03-03T12:00:00.000Z",
      totalQuestions: 3,
      playerCount: 2,
      topScore: 2,
    })
    assert.equal(
      result.payload.organizedGames.some(
        (game) => game.quizTitle === "Незавершённая игра",
      ),
      false,
    )
    assert.equal(
      result.payload.organizedGames.some(
        (game) => game.quizTitle === "Чужой проведённый квиз",
      ),
      false,
    )
    assert.equal(result.payload.participatedGames[0].roomCode, "AAAAA5")
  })

  it("показывает participant только собственные результаты и корректно отмечает ничью", async () => {
    const result = await request("/api/account/history", {
      cookie: participant.cookie,
    })
    const tieResult = await request("/api/account/history", {
      cookie: tieParticipant.cookie,
    })

    assert.deepEqual(
      result.payload.participatedGames.map((game) => game.roomCode),
      ["AAAAA2", "AAAAA3"],
    )
    assert.deepEqual(result.payload.participatedGames[0], {
      roomCode: "AAAAA2",
      quizTitle: "Новый snapshot-квиз",
      finishedAt: "2026-03-03T12:00:00.000Z",
      score: 2,
      totalQuestions: 3,
      place: 1,
      isWinner: true,
    })
    assert.equal(tieResult.payload.participatedGames[0].isWinner, true)
    assert.equal(
      result.payload.participatedGames.some(
        (game) => game.quizTitle === "Чужой проведённый квиз",
      ),
      false,
    )
    assert.deepEqual(result.payload.organizedGames, [])
  })

  it("не раскрывает внутренние ID, ответы и правильные варианты", async () => {
    const result = await request("/api/account/history", {
      cookie: participant.cookie,
    })
    const serialized = JSON.stringify(result.payload)

    assert.doesNotMatch(
      serialized,
      /gameId|playerId|questionId|optionId|answerKey|is_correct|isCorrect|selected|submittedAt|source/i,
    )
    assert.deepEqual(
      Object.keys(result.payload.participatedGames[0]).sort(),
      [
        "finishedAt",
        "isWinner",
        "place",
        "quizTitle",
        "roomCode",
        "score",
        "totalQuestions",
      ],
    )
  })

  it("сохраняет историю после повторного открытия базы и сервера", async () => {
    const beforeRestart = await request("/api/account/history", {
      cookie: participant.cookie,
    })

    await closeServer(httpServer)
    database.close()
    database = createDatabase(databasePath)
    await startServer()

    const afterRestart = await request("/api/account/history", {
      cookie: participant.cookie,
    })

    assert.equal(afterRestart.response.status, 200)
    assert.deepEqual(afterRestart.payload, beforeRestart.payload)
    assert.equal(database.pragma("integrity_check", { simple: true }), "ok")
    assert.equal(database.pragma("foreign_key_check").length, 0)
  })
})
