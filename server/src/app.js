import cors from "cors"
import express from "express"
import { config } from "./config.js"
import { getDatabaseStatus } from "./db/index.js"
import { createAuthMiddleware } from "./middleware/auth.js"
import { createAuthRouter } from "./routes/auth.js"
import { createAccountRouter } from "./routes/account.js"
import { createQuestionRouter } from "./routes/questions.js"
import { createQuizRouter } from "./routes/quizzes.js"
import { createRoomRouter } from "./routes/rooms.js"
import { createNoopLobbyNotifier } from "./realtime/lobby-notifier.js"
import { createNoopGameDeadlineScheduler } from "./realtime/game-deadline-scheduler.js"
import { createQuestionImageStorage } from "./storage/question-images.js"

export function createApp({
  clock,
  database,
  clientOrigin = config.clientOrigin,
  isProduction = config.isProduction,
  lobbyNotifier = createNoopLobbyNotifier(),
  gameDeadlineScheduler = createNoopGameDeadlineScheduler(),
  questionImageDirectory = config.questionImageDirectory,
}) {
  if (!database) {
    throw new Error("createApp requires a database")
  }

  const app = express()
  const questionImageStorage = createQuestionImageStorage(
    questionImageDirectory,
  )

  app.disable("x-powered-by")
  app.use(
    cors({
      origin: clientOrigin,
      credentials: true,
    }),
  )
  app.use(express.json({ limit: "1mb" }))
  app.use(createAuthMiddleware({ database, isProduction }))

  app.get("/api/health", (_request, response) => {
    response.json({
      ok: true,
      service: "quizwave-server",
      database: getDatabaseStatus(database),
      timestamp: new Date().toISOString(),
    })
  })

  app.get("/api", (_request, response) => {
    response.json({
      name: "QuizWave API",
      version: "0.1.0",
      stage: "account-history",
    })
  })

  app.use("/api/auth", createAuthRouter({ database, isProduction }))
  app.use("/api/account", createAccountRouter({ database }))
  app.use(
    "/api/quizzes/:quizId/questions",
    createQuestionRouter({
      database,
      imageStorage: questionImageStorage,
    }),
  )
  app.use(
    "/api/quizzes",
    createQuizRouter({
      database,
      imageStorage: questionImageStorage,
    }),
  )
  app.use(
    "/api/rooms",
    createRoomRouter({
      clock,
      database,
      gameDeadlineScheduler,
      imageStorage: questionImageStorage,
      lobbyNotifier,
    }),
  )

  app.use("/api", (_request, response) => {
    response.status(404).json({ error: "Такой API-маршрут не найден." })
  })

  app.use((error, _request, response, _next) => {
    if (error?.type === "entity.parse.failed") {
      response.status(400).json({ error: "Проверьте формат отправленных данных." })
      return
    }

    console.error("QuizWave request failed:", error)
    response.status(500).json({ error: "Не удалось выполнить запрос. Попробуйте ещё раз." })
  })

  return app
}
