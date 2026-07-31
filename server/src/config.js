import path from "node:path"
import { fileURLToPath } from "node:url"
import dotenv from "dotenv"

const projectRoot = fileURLToPath(new URL("../../", import.meta.url))
dotenv.config({ path: path.join(projectRoot, ".env") })

function parsePort(value, fallback) {
  const port = Number(value)
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : fallback
}

export const config = {
  projectRoot,
  port: parsePort(process.env.SERVER_PORT, 4000),
  clientOrigin: process.env.CLIENT_ORIGIN || "http://localhost:5173",
  isProduction: process.env.NODE_ENV === "production",
  databasePath: path.resolve(
    projectRoot,
    process.env.DATABASE_PATH || "./server/data/quizwave.db",
  ),
  questionImageDirectory: path.resolve(
    projectRoot,
    process.env.QUESTION_IMAGE_DIRECTORY ||
      "./server/data/question-images",
  ),
}
