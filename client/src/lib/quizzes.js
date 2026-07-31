import { apiRequest } from "./api.js"

export const QUIZ_CATEGORIES = [
  "Общее",
  "IT",
  "Кино",
  "Музыка",
  "История",
  "Другое",
]

export function listQuizzes() {
  return apiRequest("/api/quizzes")
}

export function getQuiz(quizId) {
  return apiRequest(`/api/quizzes/${quizId}`)
}

export function createQuiz(details) {
  return apiRequest("/api/quizzes", {
    method: "POST",
    body: JSON.stringify(details),
  })
}

export function updateQuiz(quizId, details) {
  return apiRequest(`/api/quizzes/${quizId}`, {
    method: "PATCH",
    body: JSON.stringify(details),
  })
}

export function deleteQuiz(quizId) {
  return apiRequest(`/api/quizzes/${quizId}`, {
    method: "DELETE",
  })
}

export function getQuizReadiness(quizId) {
  return apiRequest(`/api/quizzes/${quizId}/readiness`)
}

export function publishQuiz(quizId) {
  return apiRequest(`/api/quizzes/${quizId}/publish`, {
    method: "POST",
  })
}

export function unpublishQuiz(quizId) {
  return apiRequest(`/api/quizzes/${quizId}/unpublish`, {
    method: "POST",
  })
}
