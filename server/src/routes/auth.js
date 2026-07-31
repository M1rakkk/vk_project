import bcrypt from "bcryptjs"
import { Router } from "express"
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  setSessionCookie,
} from "../auth/sessions.js"
import { requireUser } from "../middleware/auth.js"
import { validateLogin, validateRegistration } from "../validation/auth.js"

const PASSWORD_HASH_ROUNDS = 12

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  }
}

function isUniqueEmailError(error) {
  return (
    error?.code === "SQLITE_CONSTRAINT_UNIQUE" ||
    error?.code === "SQLITE_CONSTRAINT_PRIMARYKEY"
  )
}

export function createAuthRouter({ database, isProduction }) {
  const router = Router()

  router.post("/register", async (request, response) => {
    const validation = validateRegistration(request.body)

    if (validation.error) {
      response.status(400).json({ error: validation.error })
      return
    }

    const { name, email, password, role } = validation.data
    const existingUser = database
      .prepare("SELECT id FROM users WHERE email = ?")
      .get(email)

    if (existingUser) {
      response.status(409).json({ error: "Пользователь с таким email уже существует." })
      return
    }

    const passwordHash = await bcrypt.hash(password, PASSWORD_HASH_ROUNDS)

    try {
      const result = database
        .prepare(
          `INSERT INTO users (name, email, password_hash, role)
           VALUES (?, ?, ?, ?)`,
        )
        .run(name, email, passwordHash, role)
      const user = database
        .prepare("SELECT id, name, email, role FROM users WHERE id = ?")
        .get(result.lastInsertRowid)
      const session = createSession(database, user.id)

      setSessionCookie(response, session.token, isProduction)
      response.status(201).json({ user: publicUser(user) })
    } catch (error) {
      if (isUniqueEmailError(error)) {
        response
          .status(409)
          .json({ error: "Пользователь с таким email уже существует." })
        return
      }

      throw error
    }
  })

  router.post("/login", async (request, response) => {
    const validation = validateLogin(request.body)

    if (validation.error) {
      response.status(400).json({ error: validation.error })
      return
    }

    const { email, password } = validation.data
    const user = database
      .prepare(
        `SELECT id, name, email, role, password_hash
         FROM users
         WHERE email = ?`,
      )
      .get(email)
    const passwordMatches = user
      ? await bcrypt.compare(password, user.password_hash)
      : false

    if (!user || !passwordMatches) {
      response.status(401).json({ error: "Неверный email или пароль." })
      return
    }

    const session = createSession(database, user.id)

    setSessionCookie(response, session.token, isProduction)
    response.json({ user: publicUser(user) })
  })

  router.post("/logout", (request, response) => {
    deleteSession(database, request.sessionToken)
    clearSessionCookie(response, isProduction)
    response.json({ ok: true })
  })

  router.get("/me", requireUser, (request, response) => {
    response.json({ user: publicUser(request.user) })
  })

  return router
}
