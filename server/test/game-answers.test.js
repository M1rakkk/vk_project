import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import Database from "better-sqlite3"
import { ANSWER_KEY_PATTERN } from "../src/answers/keys.js"
import { createApp } from "../src/app.js"
import {
  createSession,
  SESSION_COOKIE_NAME,
} from "../src/auth/sessions.js"
import { createDatabase } from "../src/db/index.js"
import { findRoomByCode } from "../src/queries/rooms.js"
import { submitGameAnswer } from "../src/services/game-answers.js"

const PNG_FIXTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XrVjAAAAAElFTkSuQmCC",
  "base64",
)
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

function temporaryDirectory(prefix = "quizwave-game-answers-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function removeDirectory(directory) {
  fs.rmSync(directory, { force: true, recursive: true })
}

function roomCode(number) {
  let value = number
  let code = ""

  for (let index = 0; index < 6; index += 1) {
    code = ROOM_ALPHABET[value & 31] + code
    value = Math.floor(value / 32)
  }

  return code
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

test("миграция v10 → v11 сохраняет progress и создаёт нормализованные ответы", () => {
  const directory = temporaryDirectory("quizwave-v10-v11-")
  const databasePath = path.join(directory, "migration.db")
  let database = createDatabase(databasePath)

  database.exec(`
    INSERT INTO users (
      id, name, email, password_hash, role
    ) VALUES
      (1, 'Организатор', 'v11-owner@example.com', 'hash', 'organizer'),
      (2, 'Участник', 'v11-player@example.com', 'hash', 'participant');

    INSERT INTO sessions (
      token_hash, user_id, expires_at
    ) VALUES (
      'v11-session',
      1,
      '2099-01-01T00:00:00.000Z'
    );

    INSERT INTO quizzes (
      id,
      owner_id,
      title,
      category,
      answer_time_seconds,
      status,
      published_at
    ) VALUES (
      1,
      1,
      'Квиз миграции ответов',
      'IT',
      17,
      'published',
      '2025-01-01T00:00:00.000Z'
    );

    INSERT INTO rooms (
      id, quiz_id, code, status
    ) VALUES (
      1, 1, 'MGR2Q2', 'lobby'
    );

    INSERT INTO room_participants (
      room_id, user_id
    ) VALUES (
      1, 2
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
      started_at
    ) VALUES (
      1,
      1,
      1,
      1,
      'MGR2Q2',
      'active',
      'Snapshot v10',
      17,
      '2025-01-01T00:00:00.000Z'
    );

    INSERT INTO game_questions (
      id, game_id, text, answer_type, position
    ) VALUES (
      1, 1, 'Snapshot-вопрос', 'single', 1
    );

    INSERT INTO game_options (
      id, game_question_id, text, is_correct, position
    ) VALUES
      (1, 1, 'A', 1, 1),
      (2, 1, 'B', 0, 2);

    INSERT INTO players (
      id, game_id, user_id, display_name
    ) VALUES (
      1, 1, 2, 'Участник'
    );

    UPDATE rooms
    SET
      status = 'in_progress',
      started_at = '2025-01-01T00:00:00.000Z'
    WHERE id = 1;

    INSERT INTO game_question_windows (
      game_question_id,
      opened_at,
      deadline_at
    ) VALUES (
      1,
      '2025-01-01T00:00:10.000Z',
      '2025-01-01T00:00:27.000Z'
    );

    UPDATE game_progress
    SET
      current_game_question_id = 1,
      first_question_opened_at = '2025-01-01T00:00:10.000Z',
      progress_version = 1
    WHERE game_id = 1;

    DROP TABLE game_results;
    DROP TABLE game_answer_scores;
    DROP INDEX idx_game_answers_full_identity;
    DROP TRIGGER create_game_option_answer_key;
    DROP TABLE game_answer_selections;
    DROP TABLE game_answers;
    DROP TABLE game_option_answer_keys;
    DROP INDEX idx_players_id_game_unique;
    DROP INDEX idx_game_questions_id_game_unique;
    DROP INDEX idx_game_options_id_question_unique;

    PRAGMA user_version = 10;
  `)

  database.close()
  database = createDatabase(databasePath)

  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(
    database
      .prepare(
        `SELECT
           current_game_question_id,
           first_question_opened_at,
           progress_version
         FROM game_progress
         WHERE game_id = 1`,
      )
      .get(),
    {
      current_game_question_id: 1,
      first_question_opened_at: "2025-01-01T00:00:10.000Z",
      progress_version: 1,
    },
  )
  assert.deepEqual(
    database
      .prepare(
        `SELECT opened_at, deadline_at
         FROM game_question_windows
         WHERE game_question_id = 1`,
      )
      .get(),
    {
      opened_at: "2025-01-01T00:00:10.000Z",
      deadline_at: "2025-01-01T00:00:27.000Z",
    },
  )

  const keys = database
    .prepare(
      `SELECT game_option_id, answer_key
       FROM game_option_answer_keys
       ORDER BY game_option_id`,
    )
    .all()

  assert.equal(keys.length, 2)
  assert.equal(new Set(keys.map((row) => row.answer_key)).size, 2)
  assert.ok(keys.every((row) => ANSWER_KEY_PATTERN.test(row.answer_key)))
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM game_answers").get().count,
    0,
  )
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM game_answer_selections")
      .get().count,
    0,
  )
  assert.equal(database.pragma("integrity_check", { simple: true }), "ok")
  assert.equal(database.pragma("foreign_key_check").length, 0)

  const stableKeys = keys.map((row) => row.answer_key)
  database.close()
  database = createDatabase(databasePath)
  assert.equal(database.pragma("user_version", { simple: true }), 12)
  assert.deepEqual(
    database
      .prepare(
        `SELECT answer_key
         FROM game_option_answer_keys
         ORDER BY game_option_id`,
      )
      .all()
      .map((row) => row.answer_key),
    stableKeys,
  )

  const secondGame = database
    .prepare(
      `INSERT INTO games (
         organizer_id,
         code,
         status,
         quiz_title_snapshot,
         answer_time_seconds_snapshot,
         started_at
       )
       VALUES (1, 'MGR2Q3', 'active', 'Другой snapshot', 17, ?)`,
    )
    .run("2025-01-01T00:00:00.000Z")
  const secondGameId = Number(secondGame.lastInsertRowid)
  const secondQuestion = database
    .prepare(
      `INSERT INTO game_questions (
         game_id, text, answer_type, position
       ) VALUES (?, 'Другой вопрос', 'single', 1)`,
    )
    .run(secondGameId)
  const secondQuestionId = Number(secondQuestion.lastInsertRowid)
  const secondOption = database
    .prepare(
      `INSERT INTO game_options (
         game_question_id, text, is_correct, position
       ) VALUES (?, 'Другой вариант', 1, 1)`,
    )
    .run(secondQuestionId)
  const secondOptionId = Number(secondOption.lastInsertRowid)
  const secondPlayer = database
    .prepare(
      `INSERT INTO players (
         game_id, user_id, display_name
       ) VALUES (?, 2, 'Участник')`,
    )
    .run(secondGameId)
  const secondPlayerId = Number(secondPlayer.lastInsertRowid)

  assert.throws(() => {
    database
      .prepare(
        `INSERT INTO game_answers (
           game_id, player_id, game_question_id, submitted_at
         ) VALUES (1, ?, 1, ?)`,
      )
      .run(secondPlayerId, "2025-01-01T00:00:15.000Z")
  }, /FOREIGN KEY/)

  const answer = database
    .prepare(
      `INSERT INTO game_answers (
         game_id, player_id, game_question_id, submitted_at
       ) VALUES (1, 1, 1, ?)`,
    )
    .run("2025-01-01T00:00:15.000Z")
  const answerId = Number(answer.lastInsertRowid)

  database
    .prepare(
      `INSERT INTO game_answer_selections (
         answer_id, game_question_id, game_option_id
       ) VALUES (?, 1, 1)`,
    )
    .run(answerId)

  assert.throws(() => {
    database
      .prepare(
        `INSERT INTO game_answers (
           game_id, player_id, game_question_id, submitted_at
         ) VALUES (1, 1, 1, ?)`,
      )
      .run("2025-01-01T00:00:16.000Z")
  }, /UNIQUE/)
  assert.throws(() => {
    database
      .prepare(
        `INSERT INTO game_answer_selections (
           answer_id, game_question_id, game_option_id
         ) VALUES (?, 1, 1)`,
      )
      .run(answerId)
  }, /UNIQUE/)
  assert.throws(() => {
    database
      .prepare(
        `INSERT INTO game_answer_selections (
           answer_id, game_question_id, game_option_id
         ) VALUES (?, 1, ?)`,
      )
      .run(answerId, secondOptionId)
  }, /FOREIGN KEY/)

  database.prepare("DELETE FROM games WHERE id = 1").run()
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM game_answers").get().count,
    0,
  )
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM game_answer_selections")
      .get().count,
    0,
  )
  assert.equal(database.pragma("foreign_key_check").length, 0)

  database.close()
  removeDirectory(directory)
})

describe("окончательные ответы participant на snapshot-вопрос", () => {
  let baseUrl
  let database
  let databasePath
  let directory
  let httpServer
  let imageDirectory
  let nowMilliseconds
  let notificationCount
  let organizer
  let otherOrganizer
  let outsider
  let participant
  let secondParticipant
  let sequence = 100

  function clock() {
    return new Date(nowMilliseconds)
  }

  function addUser(name, role) {
    sequence += 1
    const result = database
      .prepare(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES (?, ?, 'test-hash', ?)`,
      )
      .run(name, `answers-${sequence}@example.com`, role)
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
    const payload = await response.json()
    return { payload, response }
  }

  function makeGame({
    members = [participant, secondParticipant],
    players = members,
    roomStatus = "in_progress",
  } = {}) {
    sequence += 1
    const code = roomCode(sequence)
    const quiz = database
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
         VALUES (?, ?, 'Описание', 'IT', 'Правила', 5, 'published', ?)`,
      )
      .run(
        organizer.id,
        `Квиз ${code}`,
        new Date(nowMilliseconds).toISOString(),
      )
    const quizId = Number(quiz.lastInsertRowid)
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

    const room = database
      .prepare(
        `INSERT INTO rooms (quiz_id, code, status)
         VALUES (?, ?, 'lobby')`,
      )
      .run(quizId, code)
    const roomId = Number(room.lastInsertRowid)

    for (const member of members) {
      database
        .prepare(
          `INSERT INTO room_participants (room_id, user_id)
           VALUES (?, ?)`,
        )
        .run(roomId, member.id)
    }

    if (roomStatus !== "in_progress") {
      if (roomStatus === "cancelled") {
        database
          .prepare(
            `UPDATE rooms
             SET status = 'cancelled', cancelled_at = ?
             WHERE id = ?`,
          )
          .run(new Date(nowMilliseconds).toISOString(), roomId)
      }

      return { code, quizId, roomId, sourceQuestionId }
    }

    const game = database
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
         VALUES (?, ?, ?, ?, 'active', ?, 5, ?)`,
      )
      .run(
        roomId,
        quizId,
        organizer.id,
        code,
        `Snapshot ${code}`,
        new Date(nowMilliseconds).toISOString(),
      )
    const gameId = Number(game.lastInsertRowid)
    const imageFilename =
      `${sequence.toString(16).padStart(8, "a")}-2222-4222-8222-222222222222.png`

    fs.writeFileSync(path.join(imageDirectory, imageFilename), PNG_FIXTURE)

    const specifications = [
      {
        image: null,
        options: [
          ["Первый", 1, 1],
          ["Второй", 0, 2],
        ],
        position: 1,
        text: `Single ${code}`,
        type: "single",
      },
      {
        image: imageFilename,
        options: [
          ["Альфа", 1, 1],
          ["Бета", 1, 2],
          ["Гамма", 0, 3],
        ],
        position: 2,
        text: `Multiple ${code}`,
        type: "multiple",
      },
      {
        image: null,
        options: [
          ["Да", 1, 1],
          ["Нет", 0, 2],
        ],
        position: 3,
        text: `Последний ${code}`,
        type: "single",
      },
    ]
    const questionIds = []
    const optionIds = []

    for (const specification of specifications) {
      const question = database
        .prepare(
          `INSERT INTO game_questions (
             game_id,
             text,
             answer_type,
             position,
             image_filename,
             image_mime_type,
             image_size_bytes
           )
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          gameId,
          specification.text,
          specification.type,
          specification.position,
          specification.image,
          specification.image ? "image/png" : null,
          specification.image ? PNG_FIXTURE.length : null,
        )
      const questionId = Number(question.lastInsertRowid)
      questionIds.push(questionId)
      const currentOptionIds = []

      for (const [text, correct, position] of specification.options) {
        const option = database
          .prepare(
            `INSERT INTO game_options (
               game_question_id, text, is_correct, position
             ) VALUES (?, ?, ?, ?)`,
          )
          .run(questionId, text, correct, position)
        currentOptionIds.push(Number(option.lastInsertRowid))
      }

      optionIds.push(currentOptionIds)
    }

    const playerIds = new Map()

    for (const currentPlayer of players) {
      const player = database
        .prepare(
          `INSERT INTO players (
             game_id, user_id, display_name, joined_at
           ) VALUES (?, ?, ?, ?)`,
        )
        .run(
          gameId,
          currentPlayer.id,
          currentPlayer.name,
          new Date(nowMilliseconds).toISOString(),
        )
      playerIds.set(currentPlayer.id, Number(player.lastInsertRowid))
    }

    database
      .prepare(
        `UPDATE rooms
         SET status = 'in_progress', started_at = ?
         WHERE id = ?`,
      )
      .run(new Date(nowMilliseconds).toISOString(), roomId)

    return {
      code,
      gameId,
      imageFilename,
      optionIds,
      playerIds,
      questionIds,
      quizId,
      roomId,
      sourceQuestionId,
    }
  }

  async function openFirst(game) {
    const result = await request(
      `/api/rooms/${game.code}/game/questions/first`,
      {
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(result.response.status, 200)
    return result.payload
  }

  async function stateFor(game, user = participant) {
    const result = await request(`/api/rooms/${game.code}/game`, {
      cookie: user.cookie,
    })
    assert.equal(result.response.status, 200)
    return result.payload
  }

  async function advance(game, version) {
    const result = await request(
      `/api/rooms/${game.code}/game/questions/next`,
      {
        body: { progress_version: version },
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(result.response.status, 200)
    return result.payload
  }

  before(async () => {
    directory = temporaryDirectory()
    databasePath = path.join(directory, "answers.db")
    imageDirectory = path.join(directory, "images")
    nowMilliseconds = Date.parse("2026-02-01T10:00:00.000Z")
    notificationCount = 0
    database = createDatabase(databasePath)
    organizer = addUser("Организатор", "organizer")
    otherOrganizer = addUser("Другой организатор", "organizer")
    participant = addUser("Участник", "participant")
    secondParticipant = addUser("Второй участник", "participant")
    outsider = addUser("Посторонний", "participant")
    const notifier = {
      notifyCancelled() {
        notificationCount += 1
      },
      notifyChanged() {
        notificationCount += 1
      },
      notifyParticipantAccessLost() {
        notificationCount += 1
      },
      notifyQuestionChanged() {
        notificationCount += 1
      },
      notifyStarted() {
        notificationCount += 1
      },
    }
    const app = createApp({
      clock,
      database,
      isProduction: false,
      lobbyNotifier: notifier,
      questionImageDirectory: imageDirectory,
    })
    httpServer = createServer(app)
    await listen(httpServer)
    const address = httpServer.address()
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  after(async () => {
    await closeHttpServer(httpServer)
    database.close()
    removeDirectory(directory)
  })

  it("сохраняет single по snapshot и возвращает только собственное safe-state", async () => {
    const game = makeGame()
    await openFirst(game)
    const participantState = await stateFor(game)
    const organizerState = await stateFor(game, organizer)
    const secondState = await stateFor(game, secondParticipant)

    assert.equal(participantState.answerVersion, 1)
    assert.deepEqual(participantState.answerState, {
      canSubmit: true,
      selectedOptionKeys: [],
      submitted: false,
      submittedAt: null,
    })
    assert.ok(
      participantState.currentQuestion.options.every((option) =>
        ANSWER_KEY_PATTERN.test(option.answerKey),
      ),
    )
    assert.equal("answerVersion" in organizerState, false)
    assert.equal("answerState" in organizerState, false)
    assert.ok(
      organizerState.currentQuestion.options.every(
        (option) => !("answerKey" in option),
      ),
    )
    assert.equal(secondState.answerState.submitted, false)

    const selectedKey =
      participantState.currentQuestion.options[0].answerKey
    assert.notEqual(selectedKey, String(game.optionIds[0][0]))
    database
      .prepare(
        `UPDATE questions
         SET text = 'Изменённый source-вопрос'
         WHERE id = ?`,
      )
      .run(game.sourceQuestionId)
    const progressBefore = database
      .prepare(
        `SELECT progress_version
         FROM game_progress
         WHERE game_id = ?`,
      )
      .get(game.gameId).progress_version
    const notificationsBefore = notificationCount
    const submitted = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: participantState.answerVersion,
          option_keys: [selectedKey],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )

    assert.equal(submitted.response.status, 201)
    assert.deepEqual(submitted.payload, { message: "Ответ принят" })
    const answerRecord = database
      .prepare(
        `SELECT
           game_id,
           player_id,
           game_question_id,
           submitted_at
         FROM game_answers
         WHERE game_id = ?`,
      )
      .get(game.gameId)
    assert.equal(answerRecord.player_id, game.playerIds.get(participant.id))
    assert.equal(answerRecord.game_question_id, game.questionIds[0])
    assert.equal(
      answerRecord.submitted_at,
      new Date(nowMilliseconds).toISOString(),
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answer_selections`,
        )
        .get().count,
      1,
    )
    assert.equal(
      database
        .prepare(
          `SELECT progress_version
           FROM game_progress
           WHERE game_id = ?`,
        )
        .get(game.gameId).progress_version,
      progressBefore,
    )
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM answers").get().count,
      0,
    )
    assert.equal(notificationCount, notificationsBefore)

    const restored = await stateFor(game)
    const otherPlayerState = await stateFor(game, secondParticipant)
    const ownerAfterAnswer = await stateFor(game, organizer)

    assert.deepEqual(restored.answerState, {
      canSubmit: false,
      selectedOptionKeys: [selectedKey],
      submitted: true,
      submittedAt: new Date(nowMilliseconds).toISOString(),
    })
    assert.equal(otherPlayerState.answerState.submitted, false)
    assert.equal("answerState" in ownerAfterAnswer, false)
    assert.equal(
      JSON.stringify(ownerAfterAnswer).includes(selectedKey),
      false,
    )

    const serialized = JSON.stringify(restored)
    for (const forbidden of [
      "is_correct",
      "game_question_id",
      "game_option_id",
      "player_id",
      "storage",
      "score",
    ]) {
      assert.equal(serialized.includes(forbidden), false)
    }

    const reopened = new Database(databasePath, { readonly: true })
    assert.equal(
      reopened
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).count,
      1,
    )
    reopened.close()
  })

  it("сохраняет multiple как множество и делает точный повтор идемпотентным", async () => {
    const game = makeGame()
    await openFirst(game)
    nowMilliseconds += 5000
    await advance(game, 1)
    const current = await stateFor(game)
    const keys = [
      current.currentQuestion.options[0].answerKey,
      current.currentQuestion.options[2].answerKey,
    ]
    const first = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: current.answerVersion,
          option_keys: keys,
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    const submittedAt = database
      .prepare(
        `SELECT submitted_at
         FROM game_answers
         WHERE game_id = ? AND player_id = ?`,
      )
      .get(game.gameId, game.playerIds.get(participant.id)).submitted_at

    assert.equal(first.response.status, 201)
    nowMilliseconds += 5000
    const repeat = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: current.answerVersion,
          option_keys: [...keys].reverse(),
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(repeat.response.status, 200)
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).count,
      1,
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answer_selections
           INNER JOIN game_answers
             ON game_answers.id = game_answer_selections.answer_id
           WHERE game_answers.game_id = ?`,
        )
        .get(game.gameId).count,
      2,
    )
    assert.equal(
      database
        .prepare(
          `SELECT submitted_at
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).submitted_at,
      submittedAt,
    )

    const conflict = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: current.answerVersion,
          option_keys: [keys[0]],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(conflict.response.status, 409)
    assert.equal(conflict.payload.code, "ANSWER_ALREADY_SUBMITTED")
  })

  it("использует строгую серверную границу deadline и игнорирует клиентское время", async () => {
    const game = makeGame()
    await openFirst(game)
    const state = await stateFor(game)
    const key = state.currentQuestion.options[0].answerKey

    nowMilliseconds += 4999
    const beforeDeadline = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 1,
          option_keys: [key],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(beforeDeadline.response.status, 201)

    nowMilliseconds += 1
    const exactRepeat = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 1,
          option_keys: [key],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(exactRepeat.response.status, 200)

    const secondState = await stateFor(game, secondParticipant)
    const exactDeadline = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 1,
          option_keys: [
            secondState.currentQuestion.options[1].answerKey,
          ],
        },
        cookie: secondParticipant.cookie,
        method: "POST",
      },
    )
    assert.equal(exactDeadline.response.status, 409)
    assert.equal(exactDeadline.payload.code, "ANSWER_WINDOW_CLOSED")

    const clientTime = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 1,
          client_time: "2020-01-01T00:00:00.000Z",
          option_keys: [key],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(clientTime.response.status, 400)
    assert.equal(clientTime.payload.code, "INVALID_ANSWER_INPUT")
  })

  it("строго проверяет форму, тип и ключи выбранных вариантов", async () => {
    const game = makeGame()
    await openFirst(game)
    const state = await stateFor(game)
    const keys = state.currentQuestion.options.map(
      (option) => option.answerKey,
    )
    const unknown = "A".repeat(32)
    const invalidBodies = [
      {},
      { answer_version: 1 },
      { answer_version: 1, option_keys: null },
      { answer_version: 1, option_keys: "key" },
      { answer_version: 1, option_keys: true },
      { answer_version: 1, option_keys: 1 },
      { answer_version: 1, option_keys: {} },
      { answer_version: 1, option_keys: [] },
      { answer_version: 1, option_keys: [keys[0], keys[0]] },
      { answer_version: 1, option_keys: keys },
      { answer_version: 1, option_keys: [unknown] },
      {
        answer_version: 1,
        option_keys: [keys[0]],
        question_id: game.questionIds[0],
      },
      {
        answer_version: 1,
        option_keys: [keys[0]],
        is_correct: true,
      },
      {
        answer_version: 1,
        option_keys: [keys[0]],
        progress_version: 1,
      },
      {
        answer_version: 1,
        option_keys: Array(7).fill(unknown),
      },
    ]

    for (const body of invalidBodies) {
      const result = await request(
        `/api/rooms/${game.code}/game/answers`,
        {
          body,
          cookie: participant.cookie,
          method: "POST",
        },
      )
      assert.equal(result.response.status, 400)
      assert.ok(
        ["INVALID_ANSWER_INPUT", "INVALID_ANSWER_OPTIONS"].includes(
          result.payload.code,
        ),
      )
    }

    const queryInput = await request(
      `/api/rooms/${game.code}/game/answers?option_id=1`,
      {
        body: {
          answer_version: 1,
          option_keys: [keys[0]],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(queryInput.response.status, 400)
    assert.equal(queryInput.payload.code, "INVALID_ANSWER_INPUT")

    nowMilliseconds += 5000
    await advance(game, 1)
    const multiple = await stateFor(game)
    const noMultipleSelection = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 2,
          option_keys: [],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(noMultipleSelection.response.status, 400)
    assert.equal(
      noMultipleSelection.payload.code,
      "INVALID_ANSWER_OPTIONS",
    )
    assert.equal(multiple.currentQuestion.type, "multiple")
  })

  it("не принимает ключи соседнего вопроса, другой игры и устаревшую версию", async () => {
    const game = makeGame()
    const otherGame = makeGame()
    await openFirst(game)
    await openFirst(otherGame)
    const state = await stateFor(game)
    const otherState = await stateFor(otherGame)
    const nextQuestionKey = database
      .prepare(
        `SELECT game_option_answer_keys.answer_key
         FROM game_options
         INNER JOIN game_option_answer_keys
           ON game_option_answer_keys.game_option_id = game_options.id
         WHERE game_options.game_question_id = ?
         ORDER BY game_options.position
         LIMIT 1`,
      )
      .get(game.questionIds[1]).answer_key

    for (const wrongKey of [
      otherState.currentQuestion.options[0].answerKey,
      nextQuestionKey,
      String(game.optionIds[0][0]).padStart(32, "2"),
    ]) {
      const result = await request(
        `/api/rooms/${game.code}/game/answers`,
        {
          body: {
            answer_version: 1,
            option_keys: [wrongKey],
          },
          cookie: participant.cookie,
          method: "POST",
        },
      )
      assert.equal(result.response.status, 400)
      assert.equal(result.payload.code, "INVALID_ANSWER_OPTIONS")
    }

    const future = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 2,
          option_keys: [
            state.currentQuestion.options[0].answerKey,
          ],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(future.response.status, 409)
    assert.equal(future.payload.code, "STALE_GAME_STATE")

    nowMilliseconds += 5000
    await advance(game, 1)
    const stale = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 1,
          option_keys: [
            state.currentQuestion.options[0].answerKey,
          ],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(stale.response.status, 409)
    assert.equal(stale.payload.code, "STALE_GAME_STATE")
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).count,
      0,
    )
  })

  it("проверяет guest, organizer, players и состояния комнаты", async () => {
    const game = makeGame()
    const waiting = makeGame()
    const state = await openFirst(game)
    const body = {
      answer_version: 1,
      option_keys: [
        (await stateFor(game)).currentQuestion.options[0].answerKey,
      ],
    }

    const guest = await request(
      `/api/rooms/${game.code}/game/answers`,
      { body, method: "POST" },
    )
    assert.equal(guest.response.status, 401)

    const owner = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body,
        cookie: organizer.cookie,
        method: "POST",
      },
    )
    assert.equal(owner.response.status, 403)

    const otherOwner = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body,
        cookie: otherOrganizer.cookie,
        method: "POST",
      },
    )
    assert.equal(otherOwner.response.status, 404)

    for (const user of [outsider]) {
      const hidden = await request(
        `/api/rooms/${game.code}/game/answers`,
        {
          body,
          cookie: user.cookie,
          method: "POST",
        },
      )
      assert.equal(hidden.response.status, 404)
    }

    const notOpened = await request(
      `/api/rooms/${waiting.code}/game/answers`,
      {
        body,
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(notOpened.response.status, 409)
    assert.equal(notOpened.payload.code, "GAME_QUESTION_NOT_OPEN")

    const lobby = makeGame({ roomStatus: "lobby" })
    const cancelled = makeGame({ roomStatus: "cancelled" })

    for (const current of [lobby, cancelled]) {
      const result = await request(
        `/api/rooms/${current.code}/game/answers`,
        {
          body,
          cookie: participant.cookie,
          method: "POST",
        },
      )
      assert.equal(result.response.status, 409)
      assert.equal(result.payload.code, "GAME_NOT_IN_PROGRESS")
    }

    const excluded = makeGame({
      members: [participant],
      players: [],
    })
    const excludedResult = await request(
      `/api/rooms/${excluded.code}/game/answers`,
      {
        body,
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(excludedResult.response.status, 404)

    const missingGame = makeGame({
      members: [participant],
      players: [participant],
    })
    database
      .prepare("DELETE FROM games WHERE id = ?")
      .run(missingGame.gameId)
    const missingResult = await request(
      `/api/rooms/${missingGame.code}/game/answers`,
      {
        body,
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(missingResult.response.status, 409)
    assert.equal(missingResult.payload.code, "GAME_NOT_FOUND")
    assert.equal(state.phase, "question_open")
  })

  it("делает одинаковые конкурентные POST идемпотентными", async () => {
    const game = makeGame()
    await openFirst(game)
    const state = await stateFor(game)
    const body = {
      answer_version: 1,
      option_keys: [state.currentQuestion.options[0].answerKey],
    }
    const [first, second] = await Promise.all([
      request(`/api/rooms/${game.code}/game/answers`, {
        body,
        cookie: participant.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${game.code}/game/answers`, {
        body,
        cookie: participant.cookie,
        method: "POST",
      }),
    ])

    assert.deepEqual(
      [first.response.status, second.response.status].sort(),
      [200, 201],
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).count,
      1,
    )
  })

  it("конкурентные разные POST сохраняют только первый окончательный выбор", async () => {
    const game = makeGame()
    await openFirst(game)
    const state = await stateFor(game)
    const requests = state.currentQuestion.options.map((option) =>
      request(`/api/rooms/${game.code}/game/answers`, {
        body: {
          answer_version: 1,
          option_keys: [option.answerKey],
        },
        cookie: participant.cookie,
        method: "POST",
      }),
    )
    const results = await Promise.all(requests)

    assert.deepEqual(
      results.map((result) => result.response.status).sort(),
      [201, 409],
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).count,
      1,
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answer_selections
           INNER JOIN game_answers
             ON game_answers.id = game_answer_selections.answer_id
           WHERE game_answers.game_id = ?`,
        )
        .get(game.gameId).count,
      1,
    )
  })

  it("откатывает ответ целиком при ошибке выбранного варианта", async () => {
    const game = makeGame()
    await openFirst(game)
    const state = await stateFor(game)
    const room = findRoomByCode(database, game.code)

    assert.throws(() => {
      submitGameAnswer({
        clock,
        code: room.code,
        database,
        input: {
          answer_version: 1,
          option_keys: [
            state.currentQuestion.options[0].answerKey,
          ],
        },
        user: participant,
        writeSelections() {
          throw new Error("injected selection failure")
        },
      })
    }, /injected selection failure/)
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).count,
      0,
    )
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answer_selections
           INNER JOIN game_answers
             ON game_answers.id = game_answer_selections.answer_id
           WHERE game_answers.game_id = ?`,
        )
        .get(game.gameId).count,
      0,
    )
  })

  it("сериализует гонку ответа с next и не прикрепляет stale-ответ к новому вопросу", async () => {
    const game = makeGame()
    await openFirst(game)
    const state = await stateFor(game)
    nowMilliseconds += 5000
    const [answerResult, nextResult] = await Promise.all([
      request(`/api/rooms/${game.code}/game/answers`, {
        body: {
          answer_version: 1,
          option_keys: [
            state.currentQuestion.options[0].answerKey,
          ],
        },
        cookie: participant.cookie,
        method: "POST",
      }),
      request(`/api/rooms/${game.code}/game/questions/next`, {
        body: { progress_version: 1 },
        cookie: organizer.cookie,
        method: "POST",
      }),
    ])

    assert.equal(answerResult.response.status, 409)
    assert.equal(answerResult.payload.code, "ANSWER_WINDOW_CLOSED")
    assert.equal(nextResult.response.status, 200)
    assert.equal(nextResult.payload.currentQuestion.number, 2)
    assert.equal(
      database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM game_answers
           WHERE game_id = ?`,
        )
        .get(game.gameId).count,
      0,
    )
    assert.equal(
      database
        .prepare(
          `SELECT progress_version
           FROM game_progress
           WHERE game_id = ?`,
        )
        .get(game.gameId).progress_version,
      2,
    )

    const delayed = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 1,
          option_keys: [
            state.currentQuestion.options[0].answerKey,
          ],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )
    assert.equal(delayed.response.status, 409)
    assert.equal(delayed.payload.code, "STALE_GAME_STATE")
  })

  it("после последнего deadline не принимает новый ответ и не завершает игру", async () => {
    const game = makeGame()
    await openFirst(game)
    nowMilliseconds += 5000
    await advance(game, 1)
    nowMilliseconds += 5000
    await advance(game, 2)
    const last = await stateFor(game)
    nowMilliseconds += 5000
    const result = await request(
      `/api/rooms/${game.code}/game/answers`,
      {
        body: {
          answer_version: 3,
          option_keys: [
            last.currentQuestion.options[0].answerKey,
          ],
        },
        cookie: participant.cookie,
        method: "POST",
      },
    )

    assert.equal(result.response.status, 409)
    assert.equal(result.payload.code, "ANSWER_WINDOW_CLOSED")
    const finalState = await stateFor(game)
    assert.equal(finalState.phase, "all_questions_shown")
    assert.equal(finalState.status, "in_progress")
  })
})
