import { apiRequest } from "./api.js"

function questionsPath(quizId, suffix = "") {
  return `/api/quizzes/${quizId}/questions${suffix}`
}

export function listQuestions(quizId) {
  return apiRequest(questionsPath(quizId))
}

export function createQuestion(quizId, details) {
  return apiRequest(questionsPath(quizId), {
    method: "POST",
    body: JSON.stringify(details),
  })
}

export function updateQuestion(quizId, questionId, details) {
  return apiRequest(questionsPath(quizId, `/${questionId}`), {
    method: "PATCH",
    body: JSON.stringify(details),
  })
}

export function deleteQuestion(quizId, questionId) {
  return apiRequest(questionsPath(quizId, `/${questionId}`), {
    method: "DELETE",
  })
}

export function reorderQuestions(quizId, questionIds) {
  return apiRequest(questionsPath(quizId, "/reorder"), {
    method: "PATCH",
    body: JSON.stringify({ questionIds }),
  })
}

export function uploadQuestionImage(quizId, questionId, file) {
  const formData = new FormData()
  formData.append("image", file)

  return apiRequest(questionsPath(quizId, `/${questionId}/image`), {
    method: "POST",
    body: formData,
  })
}

export function deleteQuestionImage(quizId, questionId) {
  return apiRequest(questionsPath(quizId, `/${questionId}/image`), {
    method: "DELETE",
  })
}
