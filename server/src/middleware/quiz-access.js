import { findQuizByOwner } from "../queries/quizzes.js"

export function parseQuizId(value) {
  if (!/^[1-9]\d*$/.test(value)) {
    return null
  }

  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

export function quizNotFound(response) {
  response.status(404).json({ error: "Квиз не найден." })
}

export function createOwnedQuizMiddleware({
  database,
  parameter = "id",
}) {
  return (request, response, next) => {
    const quizId = parseQuizId(request.params[parameter])
    const quiz = quizId
      ? findQuizByOwner(database, quizId, request.user.id)
      : null

    if (!quiz) {
      quizNotFound(response)
      return
    }

    request.quiz = quiz
    next()
  }
}

export function requireEditableQuiz(request, response, next) {
  if (request.quiz.status !== "draft") {
    response.status(409).json({
      error: "Опубликованный квиз доступен только для просмотра.",
      code: "QUIZ_NOT_EDITABLE",
    })
    return
  }

  next()
}
