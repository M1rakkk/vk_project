import { createServer } from "node:http"
import { createApp } from "./app.js"
import { config } from "./config.js"
import { createDatabase } from "./db/index.js"
import { createLobbyNotifier } from "./realtime/lobby-notifier.js"
import { createGameDeadlineScheduler } from "./realtime/game-deadline-scheduler.js"
import {
  attachSocketServer,
  closeSocketServer,
} from "./socket.js"

const database = createDatabase(config.databasePath)
const lobbyNotifier = createLobbyNotifier()
const gameDeadlineScheduler = createGameDeadlineScheduler({
  database,
  lobbyNotifier,
})
const app = createApp({
  database,
  gameDeadlineScheduler,
  clientOrigin: config.clientOrigin,
  isProduction: config.isProduction,
  lobbyNotifier,
})
const httpServer = createServer(app)

const io = attachSocketServer({
  clientOrigin: config.clientOrigin,
  database,
  httpServer,
  lobbyNotifier,
})

gameDeadlineScheduler.restore()

httpServer.listen(config.port, () => {
  console.log(`QuizWave server: http://localhost:${config.port}`)
  console.log(`Health check: http://localhost:${config.port}/api/health`)
})

let stopping = false

async function shutdown(signal) {
  if (stopping) {
    return
  }

  stopping = true
  console.log(`${signal}: stopping QuizWave server`)

  try {
    gameDeadlineScheduler.stop()
    await closeSocketServer(io, lobbyNotifier)
  } finally {
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve))
    }

    database.close()
  }
}

process.on("SIGINT", () => {
  shutdown("SIGINT").then(() => process.exit(0))
})
process.on("SIGTERM", () => {
  shutdown("SIGTERM").then(() => process.exit(0))
})
