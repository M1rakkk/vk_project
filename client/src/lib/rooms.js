import { apiRequest } from "./api.js"

export const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/

export function normalizeRoomCode(value) {
  return value.trim().toUpperCase().slice(0, 6)
}

export function createRoom(quizId) {
  return apiRequest("/api/rooms", {
    method: "POST",
    body: JSON.stringify({ quiz_id: quizId }),
  })
}

export function joinRoom(code) {
  return apiRequest(`/api/rooms/${encodeURIComponent(code)}/join`, {
    method: "POST",
  })
}

export function getRoom(code, { signal } = {}) {
  return apiRequest(`/api/rooms/${encodeURIComponent(code)}`, { signal })
}

export function leaveRoom(code) {
  return apiRequest(`/api/rooms/${encodeURIComponent(code)}/leave`, {
    method: "POST",
  })
}

export function cancelRoom(code) {
  return apiRequest(`/api/rooms/${encodeURIComponent(code)}/cancel`, {
    method: "POST",
  })
}

export function startRoom(code) {
  return apiRequest(`/api/rooms/${encodeURIComponent(code)}/start`, {
    method: "POST",
  })
}

export function getGameState(code, { signal } = {}) {
  return apiRequest(`/api/rooms/${encodeURIComponent(code)}/game`, {
    signal,
  })
}

export function getGameResults(code, { signal } = {}) {
  return apiRequest(
    `/api/rooms/${encodeURIComponent(code)}/game/results`,
    { signal },
  )
}

export function finishGame(code, progressVersion) {
  return apiRequest(
    `/api/rooms/${encodeURIComponent(code)}/game/finish`,
    {
      method: "POST",
      body: JSON.stringify({
        progress_version: progressVersion,
      }),
    },
  )
}

export function openFirstQuestion(code) {
  return apiRequest(
    `/api/rooms/${encodeURIComponent(code)}/game/questions/first`,
    {
      method: "POST",
    },
  )
}

export function openNextQuestion(code, progressVersion) {
  return apiRequest(
    `/api/rooms/${encodeURIComponent(code)}/game/questions/next`,
    {
      method: "POST",
      body: JSON.stringify({
        progress_version: progressVersion,
      }),
    },
  )
}

export function submitGameAnswer(
  code,
  answerVersion,
  optionKeys,
) {
  return apiRequest(
    `/api/rooms/${encodeURIComponent(code)}/game/answers`,
    {
      method: "POST",
      body: JSON.stringify({
        answer_version: answerVersion,
        option_keys: optionKeys,
      }),
    },
  )
}
