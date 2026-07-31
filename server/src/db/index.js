import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import Database from "better-sqlite3"
import { generateAnswerKey } from "../answers/keys.js"
import { migrateDatabase } from "./migrate.js"

const schemaPath = fileURLToPath(new URL("./schema.sql", import.meta.url))
const schemaSql = fs.readFileSync(schemaPath, "utf8")

export function createDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true })

  const database = new Database(databasePath)

  try {
    database.function("quizwave_answer_key", generateAnswerKey)
    database.pragma("foreign_keys = ON")
    database.pragma("journal_mode = WAL")
    migrateDatabase(database, schemaSql)
    return database
  } catch (error) {
    database.close()
    throw error
  }
}

export function getDatabaseStatus(database) {
  const result = database.prepare("SELECT 1 AS ok").get()
  const version = database.pragma("user_version", { simple: true })

  return {
    connected: result?.ok === 1,
    schemaVersion: version,
  }
}
