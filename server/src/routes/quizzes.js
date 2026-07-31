import { Router } from "express"
import { requireOrganizer, requireUser } from "../middleware/auth.js"
import {
  createOwnedQuizMiddleware,
  quizNotFound,
  requireEditableQuiz,
} from "../middleware/quiz-access.js"
import {
  createQuiz,
  listQuizzesByOwner,
  updateQuiz,
} from "../queries/quizzes.js"
import { deleteQuizWithImages } from "../services/question-images.js"
import {
  checkQuizReadiness,
  publishQuiz,
  unpublishQuiz,
} from "../services/quiz-readiness.js"
import { validateQuizInput } from "../validation/quizzes.js"

export function createQuizRouter({ database, imageStorage }) {
  const router = Router()
  const loadOwnedQuiz = createOwnedQuizMiddleware({ database })

  router.use(requireUser, requireOrganizer)

  router.get("/", (request, response) => {
    response.json({
      quizzes: listQuizzesByOwner(database, request.user.id),
    })
  })

  router.post("/", (request, response) => {
    const validation = validateQuizInput(request.body)

    if (validation.error) {
      response.status(400).json({ error: validation.error })
      return
    }

    const quiz = createQuiz(database, request.user.id, validation.data)
    response.status(201).json({ quiz })
  })

  router.get("/:id", loadOwnedQuiz, (request, response) => {
    response.json({ quiz: request.quiz })
  })

  router.get("/:id/readiness", loadOwnedQuiz, (request, response) => {
    response.json(
      checkQuizReadiness({
        database,
        ownerId: request.user.id,
        quizId: request.quiz.id,
        storage: imageStorage,
      }),
    )
  })

  router.post("/:id/publish", loadOwnedQuiz, (request, response) => {
    const result = publishQuiz({
      database,
      ownerId: request.user.id,
      quizId: request.quiz.id,
      storage: imageStorage,
    })

    if (result.state === "not-found") {
      quizNotFound(response)
      return
    }

    if (result.state === "already-published") {
      response.status(409).json({
        error: "Квиз уже опубликован.",
        code: "QUIZ_ALREADY_PUBLISHED",
      })
      return
    }

    if (result.state === "not-ready") {
      response.status(409).json({
        error: "Квиз пока не готов к публикации.",
        code: "QUIZ_NOT_READY",
        ...result.readiness,
      })
      return
    }

    response.json({
      quiz: result.quiz,
      readiness: result.readiness,
    })
  })

  router.post("/:id/unpublish", loadOwnedQuiz, (request, response) => {
    const result = unpublishQuiz({
      database,
      ownerId: request.user.id,
      quizId: request.quiz.id,
    })

    if (result.state === "not-found") {
      quizNotFound(response)
      return
    }

    if (result.state === "not-published") {
      response.status(409).json({
        error: "Квиз уже находится в черновике.",
        code: "QUIZ_NOT_PUBLISHED",
      })
      return
    }

    if (result.state === "active-room") {
      response.status(409).json({
        error: "Сначала отмените активную комнату этого квиза.",
        code: "QUIZ_HAS_ACTIVE_ROOM",
      })
      return
    }

    response.json({ quiz: result.quiz })
  })

  router.patch("/:id", loadOwnedQuiz, requireEditableQuiz, (request, response) => {
    const validation = validateQuizInput(request.body, { partial: true })

    if (validation.error) {
      response.status(400).json({ error: validation.error })
      return
    }

    const quiz = updateQuiz(
      database,
      request.quiz.id,
      request.user.id,
      validation.data,
    )
    response.json({ quiz })
  })

  router.delete("/:id", loadOwnedQuiz, requireEditableQuiz, (request, response) => {
    if (
      !deleteQuizWithImages({
        database,
        ownerId: request.user.id,
        quizId: request.quiz.id,
        storage: imageStorage,
      })
    ) {
      quizNotFound(response)
      return
    }

    response.json({ ok: true })
  })

  return router
}
