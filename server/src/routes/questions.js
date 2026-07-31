import { Router } from "express"
import { receiveQuestionImage } from "../middleware/question-image-upload.js"
import { requireOrganizer, requireUser } from "../middleware/auth.js"
import {
  createOwnedQuizMiddleware,
  requireEditableQuiz,
} from "../middleware/quiz-access.js"
import {
  createQuestion,
  findQuestion,
  findQuestionImage,
  listQuestions,
  clearQuestionImage,
  reorderQuestions,
  updateQuestion,
} from "../queries/questions.js"
import {
  deleteQuestionWithImage,
  removeQuestionImage,
  replaceQuestionImage,
} from "../services/question-images.js"
import {
  validateQuestionInput,
  validateQuestionOrder,
} from "../validation/questions.js"
import {
  inspectQuestionImage,
  validateQuestionImageUpload,
} from "../validation/question-images.js"

function parseId(value) {
  if (!/^[1-9]\d*$/.test(value)) {
    return null
  }

  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

function questionNotFound(response) {
  response.status(404).json({ error: "Вопрос не найден." })
}

export function createQuestionRouter({ database, imageStorage }) {
  const router = Router({ mergeParams: true })

  router.use(requireUser, requireOrganizer)
  router.use(
    createOwnedQuizMiddleware({
      database,
      parameter: "quizId",
    }),
  )

  router.get("/", (request, response) => {
    response.json({
      quiz: {
        id: request.quiz.id,
        title: request.quiz.title,
        status: request.quiz.status,
        publishedAt: request.quiz.publishedAt,
      },
      questions: listQuestions(database, request.quiz.id),
    })
  })

  router.post("/", requireEditableQuiz, (request, response) => {
    const validation = validateQuestionInput(request.body)

    if (validation.error) {
      response.status(400).json({ error: validation.error })
      return
    }

    const result = createQuestion(database, request.quiz.id, validation.data)

    if (result.limitReached) {
      response.status(400).json({ error: "В одном квизе может быть не более 50 вопросов." })
      return
    }

    response.status(201).json({ question: result.question })
  })

  router.get("/:questionId/image", (request, response) => {
    const questionId = parseId(request.params.questionId)

    if (
      !questionId ||
      !findQuestion(database, request.quiz.id, questionId)
    ) {
      questionNotFound(response)
      return
    }

    const image = findQuestionImage(database, request.quiz.id, questionId)

    if (
      !image?.filename ||
      typeof image.mimeType !== "string" ||
      !Number.isInteger(image.size)
    ) {
      response.status(404).json({ error: "Изображение не найдено." })
      return
    }

    const buffer = imageStorage.read(image.filename)
    const inspection = buffer ? inspectQuestionImage(buffer) : null

    if (
      !buffer ||
      inspection?.error ||
      inspection.format.mimeType !== image.mimeType ||
      buffer.length !== image.size
    ) {
      if (request.quiz.status === "draft") {
        imageStorage.remove(image.filename)
        clearQuestionImage(database, request.quiz.id, questionId)
      }
      response.status(404).json({ error: "Изображение не найдено." })
      return
    }

    response.set({
      "Cache-Control": "private, max-age=300",
      "Content-Disposition": "inline",
      "Content-Length": String(buffer.length),
      "Content-Type": image.mimeType,
      "X-Content-Type-Options": "nosniff",
    })
    response.send(buffer)
  })

  router.post(
    "/:questionId/image",
    requireEditableQuiz,
    receiveQuestionImage,
    (request, response) => {
      const questionId = parseId(request.params.questionId)

      if (
        !questionId ||
        !findQuestion(database, request.quiz.id, questionId)
      ) {
        questionNotFound(response)
        return
      }

      const validation = validateQuestionImageUpload(request.file)

      if (validation.error) {
        response.status(validation.status).json({ error: validation.error })
        return
      }

      const question = replaceQuestionImage({
        database,
        image: validation.data,
        questionId,
        quizId: request.quiz.id,
        storage: imageStorage,
      })

      response.json({ question })
    },
  )

  router.delete("/:questionId/image", requireEditableQuiz, (request, response) => {
    const questionId = parseId(request.params.questionId)

    if (
      !questionId ||
      !findQuestion(database, request.quiz.id, questionId)
    ) {
      questionNotFound(response)
      return
    }

    const result = removeQuestionImage({
      database,
      questionId,
      quizId: request.quiz.id,
      storage: imageStorage,
    })

    if (!result || !result.fileExisted) {
      response.status(404).json({ error: "Изображение не найдено." })
      return
    }

    response.json({ ok: true, question: result.question })
  })

  router.patch("/reorder", requireEditableQuiz, (request, response) => {
    const validation = validateQuestionOrder(request.body)

    if (validation.error) {
      response.status(400).json({ error: validation.error })
      return
    }

    const currentIds = listQuestions(database, request.quiz.id).map(
      (question) => question.id,
    )
    const requestedIds = validation.data.questionIds

    if (
      requestedIds.length !== currentIds.length ||
      requestedIds.some((id) => !currentIds.includes(id))
    ) {
      questionNotFound(response)
      return
    }

    response.json({
      questions: reorderQuestions(database, request.quiz.id, requestedIds),
    })
  })

  router.patch("/:questionId", requireEditableQuiz, (request, response) => {
    const questionId = parseId(request.params.questionId)

    if (
      !questionId ||
      !findQuestion(database, request.quiz.id, questionId)
    ) {
      questionNotFound(response)
      return
    }

    const validation = validateQuestionInput(request.body)

    if (validation.error) {
      response.status(400).json({ error: validation.error })
      return
    }

    response.json({
      question: updateQuestion(
        database,
        request.quiz.id,
        questionId,
        validation.data,
      ),
    })
  })

  router.delete("/:questionId", requireEditableQuiz, (request, response) => {
    const questionId = parseId(request.params.questionId)

    if (
      !questionId ||
      !deleteQuestionWithImage({
        database,
        questionId,
        quizId: request.quiz.id,
        storage: imageStorage,
      })
    ) {
      questionNotFound(response)
      return
    }

    response.json({
      ok: true,
      questions: listQuestions(database, request.quiz.id),
    })
  })

  return router
}
