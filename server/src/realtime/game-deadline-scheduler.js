import {
  findCurrentQuestionDeadline,
  listPendingQuestionDeadlines,
} from "../queries/games.js"

function clockMilliseconds(clock) {
  const value =
    typeof clock === "function"
      ? clock()
      : clock && typeof clock.now === "function"
        ? clock.now()
        : new Date()
  const milliseconds =
    value instanceof Date ? value.getTime() : new Date(value).getTime()

  if (!Number.isFinite(milliseconds)) {
    throw new Error("Clock returned an invalid date")
  }

  return milliseconds
}

function timestampMilliseconds(value) {
  if (typeof value !== "string") {
    return Number.NaN
  }

  const normalized =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
      ? `${value.replace(" ", "T")}Z`
      : value

  return Date.parse(normalized)
}

export function createGameDeadlineScheduler({
  clock,
  database,
  lobbyNotifier,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const timers = new Map()
  let stopped = false

  function remove(gameId) {
    const timer = timers.get(gameId)

    if (timer) {
      clearTimer(timer)
      timers.delete(gameId)
    }
  }

  function schedule({
    code,
    deadlineAt,
    gameId,
    gameQuestionId,
    roomId,
  }) {
    if (stopped) {
      return false
    }

    remove(gameId)

    const delay = timestampMilliseconds(deadlineAt) - clockMilliseconds(clock)

    if (!Number.isFinite(delay) || delay <= 0) {
      return false
    }

    const timer = setTimer(() => {
      timers.delete(gameId)

      if (stopped) {
        return
      }

      const current = findCurrentQuestionDeadline(
        database,
        gameId,
        gameQuestionId,
      )

      if (
        !current ||
        current.room_status !== "in_progress" ||
        current.room_id !== roomId ||
        current.code !== code
      ) {
        return
      }

      const remaining =
        timestampMilliseconds(current.deadline_at) -
        clockMilliseconds(clock)

      if (remaining > 0) {
        schedule({
          code,
          deadlineAt: current.deadline_at,
          gameId,
          gameQuestionId,
          roomId,
        })
        return
      }

      try {
        lobbyNotifier.notifyQuestionExpired({ code, roomId })
      } catch {
        // Deadline в SQLite остаётся источником истины.
      }
    }, Math.max(1, delay))

    timer?.unref?.()
    timers.set(gameId, timer)
    return true
  }

  function restore() {
    if (stopped) {
      return
    }

    for (const row of listPendingQuestionDeadlines(database)) {
      if (
        timestampMilliseconds(row.deadline_at) >
        clockMilliseconds(clock)
      ) {
        schedule({
          code: row.code,
          deadlineAt: row.deadline_at,
          gameId: row.game_id,
          gameQuestionId: row.current_game_question_id,
          roomId: row.room_id,
        })
      }
    }
  }

  function stop() {
    stopped = true

    for (const timer of timers.values()) {
      clearTimer(timer)
    }

    timers.clear()
  }

  return {
    restore,
    schedule,
    stop,
  }
}

export function createNoopGameDeadlineScheduler() {
  return {
    restore() {},
    schedule() {},
    stop() {},
  }
}
