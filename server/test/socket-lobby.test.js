import assert from "node:assert/strict"
import fs from "node:fs"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, test } from "node:test"
import { io as createSocketClient } from "socket.io-client"
import { createApp } from "../src/app.js"
import { createDatabase } from "../src/db/index.js"
import { createLobbyNotifier } from "../src/realtime/lobby-notifier.js"
import {
  attachSocketServer,
  closeSocketServer,
} from "../src/socket.js"

function temporaryDirectory(prefix = "quizwave-socket-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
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
  if (!server.listening) {
    return Promise.resolve()
  }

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

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function singleQuestion(text) {
  return {
    text,
    type: "single_choice",
    options: [
      { text: "Верно", isCorrect: true },
      { text: "Неверно", isCorrect: false },
    ],
  }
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

async function expectNoEvent(socket, eventName, action, timeout = 180) {
  let received = false

  function handleEvent() {
    received = true
  }

  socket.on(eventName, handleEvent)

  try {
    await action()
    await delay(timeout)
    assert.equal(received, false)
  } finally {
    socket.off(eventName, handleEvent)
  }
}

function subscribe(socket, code) {
  return new Promise((resolve, reject) => {
    socket.timeout(1500).emit(
      "lobby:subscribe",
      { code },
      (timeoutError, result) => {
        if (timeoutError) {
          reject(timeoutError)
          return
        }

        resolve(result)
      },
    )
  })
}

describe("авторизованные Socket.IO-уведомления lobby", {
  concurrency: false,
}, () => {
  let baseUrl
  let database
  let cancelEvent
  let cancelStayedIsolated = false
  let directory
  let httpServer
  let imageDirectory
  let io
  let lobbyNotifier
  let mainQuiz
  let mainRoom
  let otherRoom
  let organizer
  let organizerSocket
  let otherOrganizer
  let otherOrganizerSocket
  let participant
  let participantSocket
  let secondParticipant
  let unsubscribedOrganizerSocket
  const sockets = new Set()

  async function request(
    pathname,
    { body, cookie, method = "GET" } = {},
  ) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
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

  async function makePublished(cookie, title) {
    const created = await request("/api/quizzes", {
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
    assert.equal(created.response.status, 201)

    const question = await request(
      `/api/quizzes/${created.payload.quiz.id}/questions`,
      {
        cookie,
        method: "POST",
        body: singleQuestion(`Вопрос для квиза «${title}»`),
      },
    )
    assert.equal(question.response.status, 201)

    const published = await request(
      `/api/quizzes/${created.payload.quiz.id}/publish`,
      {
        cookie,
        method: "POST",
      },
    )
    assert.equal(published.response.status, 200)
    return published.payload.quiz
  }

  async function makeRoom(cookie, quizId) {
    const result = await request("/api/rooms", {
      cookie,
      method: "POST",
      body: { quiz_id: quizId },
    })
    assert.equal(result.response.status, 201)
    return result.payload.room
  }

  function socketClient({
    auth,
    cookie,
    query,
    reconnection = false,
  } = {}) {
    const socket = createSocketClient(baseUrl, {
      auth,
      autoConnect: false,
      extraHeaders: cookie ? { cookie } : undefined,
      forceNew: true,
      query,
      reconnection,
      transports: ["websocket"],
      withCredentials: true,
    })
    sockets.add(socket)
    return socket
  }

  function connect(socket) {
    return new Promise((resolve, reject) => {
      function cleanup() {
        socket.off("connect", handleConnect)
        socket.off("connect_error", handleError)
      }

      function handleConnect() {
        cleanup()
        resolve(socket)
      }

      function handleError(error) {
        cleanup()
        reject(error)
      }

      socket.once("connect", handleConnect)
      socket.once("connect_error", handleError)
      socket.connect()
    })
  }

  function expectConnectionError(socket) {
    return new Promise((resolve) => {
      socket.once("connect_error", (error) => {
        socket.disconnect()
        resolve(error)
      })
      socket.connect()
    })
  }

  before(async () => {
    directory = temporaryDirectory()
    imageDirectory = path.join(directory, "question-images")
    database = createDatabase(path.join(directory, "socket-test.db"))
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
      "socket-owner@example.com",
      "Организатор Socket",
      "organizer",
    )
    otherOrganizer = await register(
      "socket-other@example.com",
      "Другой организатор",
      "organizer",
    )
    participant = await register(
      "socket-player@example.com",
      "Участник Socket",
      "participant",
    )
    secondParticipant = await register(
      "socket-player-two@example.com",
      "Второй участник Socket",
      "participant",
    )

    mainQuiz = await makePublished(
      organizer.cookie,
      "Realtime-комната владельца",
    )
    const otherQuiz = await makePublished(
      otherOrganizer.cookie,
      "Изолированная realtime-комната",
    )
    mainRoom = await makeRoom(organizer.cookie, mainQuiz.id)
    otherRoom = await makeRoom(otherOrganizer.cookie, otherQuiz.id)
  })

  after(async () => {
    for (const socket of sockets) {
      socket.removeAllListeners()
      socket.disconnect()
    }

    await closeSocketServer(io, lobbyNotifier)
    await closeHttpServer(httpServer)
    database.close()
    fs.rmSync(directory, { force: true, recursive: true })
  })

  it("подключает organizer по действующей session cookie", async () => {
    organizerSocket = socketClient({ cookie: organizer.cookie })
    await connect(organizerSocket)
    assert.equal(organizerSocket.connected, true)
  })

  it("подключает participant по действующей session cookie", async () => {
    participantSocket = socketClient({ cookie: participant.cookie })
    await connect(participantSocket)
    assert.equal(participantSocket.connected, true)
  })

  it("отклоняет handshake гостя безопасной ошибкой", async () => {
    const socket = socketClient()
    const error = await expectConnectionError(socket)
    assert.equal(error.message, "UNAUTHORIZED")
    assert.deepEqual(error.data, {
      code: "UNAUTHORIZED",
      message: "Требуется войти в аккаунт.",
    })
  })

  it("отклоняет несуществующую сессию", async () => {
    const socket = socketClient({
      cookie: "quizwave_session=non-existent-session",
    })
    const error = await expectConnectionError(socket)
    assert.equal(error.data.code, "UNAUTHORIZED")
  })

  it("отклоняет просроченную сессию", async () => {
    const expired = await register(
      "socket-expired@example.com",
      "Просроченный пользователь",
      "participant",
    )
    database
      .prepare(
        "UPDATE sessions SET expires_at = '2000-01-01 00:00:00' WHERE user_id = ?",
      )
      .run(expired.user.id)

    const socket = socketClient({ cookie: expired.cookie })
    const error = await expectConnectionError(socket)
    assert.equal(error.data.code, "UNAUTHORIZED")
  })

  it("не доверяет user_id и role из auth или query", async () => {
    const spoofedParticipant = socketClient({
      auth: {
        role: "organizer",
        user_id: organizer.user.id,
      },
      cookie: participant.cookie,
      query: {
        role: "organizer",
        user_id: organizer.user.id,
      },
    })
    await connect(spoofedParticipant)
    const denied = await subscribe(spoofedParticipant, mainRoom.code)
    assert.equal(denied.ok, false)
    assert.equal(denied.error.code, "ROOM_NOT_FOUND")

    const spoofedGuest = socketClient({
      auth: {
        role: "organizer",
        user_id: organizer.user.id,
      },
      query: {
        role: "organizer",
        user_id: organizer.user.id,
      },
    })
    const error = await expectConnectionError(spoofedGuest)
    assert.equal(error.data.code, "UNAUTHORIZED")
  })

  it("повторно проверяет действительность сессии при подписке", async () => {
    const expiring = await register(
      "socket-expiring@example.com",
      "Истекающая сессия",
      "participant",
    )
    const socket = socketClient({ cookie: expiring.cookie })
    await connect(socket)
    database
      .prepare(
        "UPDATE sessions SET expires_at = '2000-01-01 00:00:00' WHERE user_id = ?",
      )
      .run(expiring.user.id)

    const result = await subscribe(socket, mainRoom.code)
    assert.equal(result.ok, false)
    assert.equal(result.error.code, "UNAUTHORIZED")
    await delay(20)
    assert.equal(socket.connected, false)
  })

  it("разрешает подписку organizer-владельцу", async () => {
    const result = await subscribe(organizerSocket, mainRoom.code)
    assert.deepEqual(result, {
      ok: true,
      code: mainRoom.code,
    })
    assert.equal("roomId" in result, false)
  })

  it("безопасно отписывает socket без изменения постоянного lobby", async () => {
    unsubscribedOrganizerSocket = socketClient({
      cookie: organizer.cookie,
    })
    await connect(unsubscribedOrganizerSocket)
    assert.equal(
      (await subscribe(unsubscribedOrganizerSocket, mainRoom.code)).ok,
      true,
    )

    const result = await new Promise((resolve, reject) => {
      unsubscribedOrganizerSocket.timeout(1500).emit(
        "lobby:unsubscribe",
        { code: mainRoom.code },
        (timeoutError, acknowledgement) => {
          if (timeoutError) {
            reject(timeoutError)
            return
          }

          resolve(acknowledgement)
        },
      )
    })
    assert.deepEqual(result, { ok: true })
    assert.equal(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM room_participants WHERE room_id = (SELECT id FROM rooms WHERE code = ?)",
        )
        .get(mainRoom.code).count,
      0,
    )
  })

  it("отказывает неподключённому participant скрывающей ошибкой", async () => {
    const result = await subscribe(participantSocket, mainRoom.code)
    assert.equal(result.ok, false)
    assert.equal(result.error.code, "ROOM_NOT_FOUND")
  })

  it("скрывает комнату от другого organizer", async () => {
    const socket = socketClient({ cookie: otherOrganizer.cookie })
    await connect(socket)
    const result = await subscribe(socket, mainRoom.code)
    assert.equal(result.ok, false)
    assert.equal(result.error.code, "ROOM_NOT_FOUND")
  })

  it("отказывает для некорректного кода", async () => {
    const result = await subscribe(organizerSocket, "ABCI01")
    assert.equal(result.ok, false)
    assert.equal(result.error.code, "INVALID_ROOM_CODE")
  })

  it("отказывает для несуществующего кода", async () => {
    const result = await subscribe(organizerSocket, "ZZZZZZ")
    assert.equal(result.ok, false)
    assert.equal(result.error.code, "ROOM_NOT_FOUND")
  })

  it("отправляет participant_joined только после успешного REST join", async () => {
    const eventPromise = waitForEvent(organizerSocket, "lobby:changed")
    let unsubscribedSocketReceived = false
    const handleUnsubscribedEvent = () => {
      unsubscribedSocketReceived = true
    }
    unsubscribedOrganizerSocket.on(
      "lobby:changed",
      handleUnsubscribedEvent,
    )
    const joined = await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: participant.cookie,
      method: "POST",
    })
    const event = await eventPromise
    await delay(80)
    unsubscribedOrganizerSocket.off(
      "lobby:changed",
      handleUnsubscribedEvent,
    )

    assert.equal(joined.response.status, 200)
    assert.equal(unsubscribedSocketReceived, false)
    assert.deepEqual(event, {
      code: mainRoom.code,
      reason: "participant_joined",
    })

    const refreshed = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: organizer.cookie,
    })
    assert.equal(refreshed.payload.room.participantsCount, 1)
  })

  it("разрешает подписку подключённому participant", async () => {
    const result = await subscribe(
      participantSocket,
      ` ${mainRoom.code.toLowerCase()} `,
    )
    assert.equal(result.ok, true)
    assert.equal(result.code, mainRoom.code)
  })

  it("повторная подписка идемпотентна и не дублирует события", async () => {
    assert.equal((await subscribe(participantSocket, mainRoom.code)).ok, true)
    assert.equal((await subscribe(participantSocket, mainRoom.code)).ok, true)

    let received = 0
    participantSocket.on("lobby:changed", () => {
      received += 1
    })

    await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: secondParticipant.cookie,
      method: "POST",
    })
    await delay(120)
    participantSocket.removeAllListeners("lobby:changed")
    assert.equal(received, 1)
  })

  it("изолирует события разных комнат", async () => {
    otherOrganizerSocket = socketClient({ cookie: otherOrganizer.cookie })
    await connect(otherOrganizerSocket)
    assert.equal(
      (await subscribe(otherOrganizerSocket, otherRoom.code)).ok,
      true,
    )

    const secondLeft = await request(
      `/api/rooms/${mainRoom.code}/leave`,
      {
        cookie: secondParticipant.cookie,
        method: "POST",
      },
    )
    assert.equal(secondLeft.response.status, 200)

    await expectNoEvent(
      otherOrganizerSocket,
      "lobby:changed",
      async () => {
        const joined = await request(
          `/api/rooms/${mainRoom.code}/join`,
          {
            cookie: secondParticipant.cookie,
            method: "POST",
          },
        )
        assert.equal(joined.response.status, 200)
      },
    )
  })

  it("socket payload не содержит игровых или конфиденциальных данных", async () => {
    const eventPromise = waitForEvent(organizerSocket, "lobby:changed")
    const left = await request(`/api/rooms/${mainRoom.code}/leave`, {
      cookie: secondParticipant.cookie,
      method: "POST",
    })
    assert.equal(left.response.status, 200)
    const event = await eventPromise
    const serialized = JSON.stringify(event)

    assert.doesNotMatch(
      serialized,
      /questions|options|correct|email|session|room_id|user_id/i,
    )
    assert.deepEqual(Object.keys(event).sort(), ["code", "reason"])
  })

  it("не отправляет событие при неуспешном join", async () => {
    await expectNoEvent(organizerSocket, "lobby:changed", async () => {
      const denied = await request(`/api/rooms/${mainRoom.code}/join`, {
        cookie: organizer.cookie,
        method: "POST",
      })
      assert.equal(denied.response.status, 403)
    })
  })

  it("не отправляет лишнее событие при идемпотентном join", async () => {
    await expectNoEvent(organizerSocket, "lobby:changed", async () => {
      const joined = await request(`/api/rooms/${mainRoom.code}/join`, {
        cookie: participant.cookie,
        method: "POST",
      })
      assert.equal(joined.response.status, 200)
    })
  })

  it("отправляет participant_left после COMMIT и отзывает socket-доступ", async () => {
    const changedPromise = waitForEvent(organizerSocket, "lobby:changed")
    const accessLostPromise = waitForEvent(
      participantSocket,
      "lobby:access_lost",
    )
    const left = await request(`/api/rooms/${mainRoom.code}/leave`, {
      cookie: participant.cookie,
      method: "POST",
    })
    const [changed, accessLost] = await Promise.all([
      changedPromise,
      accessLostPromise,
    ])

    assert.equal(left.response.status, 200)
    assert.deepEqual(changed, {
      code: mainRoom.code,
      reason: "participant_left",
    })
    assert.deepEqual(accessLost, { code: mainRoom.code })

    const ownerView = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: organizer.cookie,
    })
    assert.equal(ownerView.payload.room.participantsCount, 0)
  })

  it("вышедший participant больше не получает события комнаты", async () => {
    await expectNoEvent(
      participantSocket,
      "lobby:changed",
      async () => {
        const joined = await request(
          `/api/rooms/${mainRoom.code}/join`,
          {
            cookie: secondParticipant.cookie,
            method: "POST",
          },
        )
        assert.equal(joined.response.status, 200)
      },
    )
  })

  it("disconnect не устанавливает left_at", async () => {
    const socket = socketClient({ cookie: secondParticipant.cookie })
    await connect(socket)
    assert.equal((await subscribe(socket, mainRoom.code)).ok, true)
    socket.disconnect()
    await delay(40)

    const stored = database
      .prepare(
        `SELECT left_at
         FROM room_participants
         WHERE room_id = (SELECT id FROM rooms WHERE code = ?)
           AND user_id = ?`,
      )
      .get(mainRoom.code, secondParticipant.user.id)
    assert.equal(stored.left_at, null)
  })

  it("повторное socket-подключение не создаёт room_participants", async () => {
    const before = database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM room_participants
         WHERE room_id = (SELECT id FROM rooms WHERE code = ?)`,
      )
      .get(mainRoom.code).count
    const socket = socketClient({ cookie: secondParticipant.cookie })
    await connect(socket)
    assert.equal((await subscribe(socket, mainRoom.code)).ok, true)
    socket.disconnect()
    const afterCount = database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM room_participants
         WHERE room_id = (SELECT id FROM rooms WHERE code = ?)`,
      )
      .get(mainRoom.code).count
    assert.equal(afterCount, before)
  })

  it("отправляет cancel после COMMIT и сохраняет cancelled-состояние", async () => {
    const rejoined = await request(`/api/rooms/${mainRoom.code}/join`, {
      cookie: participant.cookie,
      method: "POST",
    })
    assert.equal(rejoined.response.status, 200)
    assert.equal((await subscribe(participantSocket, mainRoom.code)).ok, true)

    const participantCancelPromise = waitForEvent(
      participantSocket,
      "lobby:cancelled",
    )
    const ownerCancelPromise = waitForEvent(
      organizerSocket,
      "lobby:cancelled",
    )
    let otherRoomReceivedCancel = false
    const handleOtherRoomCancel = () => {
      otherRoomReceivedCancel = true
    }
    otherOrganizerSocket.on("lobby:cancelled", handleOtherRoomCancel)
    const cancelled = await request(`/api/rooms/${mainRoom.code}/cancel`, {
      cookie: organizer.cookie,
      method: "POST",
    })
    const [participantEvent, ownerEvent] = await Promise.all([
      participantCancelPromise,
      ownerCancelPromise,
    ])
    await delay(100)
    otherOrganizerSocket.off("lobby:cancelled", handleOtherRoomCancel)

    assert.equal(cancelled.response.status, 200)
    assert.deepEqual(participantEvent, { code: mainRoom.code })
    assert.deepEqual(ownerEvent, { code: mainRoom.code })
    assert.equal(otherRoomReceivedCancel, false)
    cancelEvent = participantEvent
    cancelStayedIsolated = !otherRoomReceivedCancel

    const participantView = await request(`/api/rooms/${mainRoom.code}`, {
      cookie: participant.cookie,
    })
    assert.equal(participantView.payload.room.status, "cancelled")
  })

  it("подписчики другой комнаты не получают cancel", async () => {
    assert.equal(otherRoom.status, "lobby")
    assert.equal(cancelStayedIsolated, true)
  })

  it("повторная неуспешная отмена не создаёт socket-событие", async () => {
    await expectNoEvent(organizerSocket, "lobby:cancelled", async () => {
      const repeated = await request(
        `/api/rooms/${mainRoom.code}/cancel`,
        {
          cookie: organizer.cookie,
          method: "POST",
        },
      )
      assert.equal(repeated.response.status, 409)
    })
  })

  it("cancel payload не раскрывает внутренние данные", async () => {
    assert.deepEqual(Object.keys(cancelEvent), ["code"])
    assert.doesNotMatch(
      JSON.stringify(cancelEvent),
      /questions|options|correct|email|session|room_id|user_id/i,
    )
  })

  it("REST lobby работает без socket-клиента", async () => {
    const result = await request(`/api/rooms/${otherRoom.code}`, {
      cookie: otherOrganizer.cookie,
    })
    assert.equal(result.response.status, 200)
    assert.equal(result.payload.room.code, otherRoom.code)
    assert.equal(result.payload.room.status, "lobby")
  })
})

test("HTTP server и Socket.IO закрываются без отдельного listen-процесса", async () => {
  const directory = temporaryDirectory("quizwave-socket-lifecycle-")
  const database = createDatabase(path.join(directory, "lifecycle.db"))
  const lobbyNotifier = createLobbyNotifier()
  const app = createApp({
    database,
    clientOrigin: "http://localhost:5173",
    lobbyNotifier,
    questionImageDirectory: path.join(directory, "images"),
  })
  const httpServer = createServer(app)
  const io = attachSocketServer({
    clientOrigin: "http://localhost:5173",
    database,
    httpServer,
    lobbyNotifier,
  })

  await listen(httpServer)
  assert.equal(httpServer.listening, true)
  await closeSocketServer(io, lobbyNotifier)
  await closeHttpServer(httpServer)
  assert.equal(httpServer.listening, false)

  database.close()
  fs.rmSync(directory, { force: true, recursive: true })
})
