import { useEffect, useRef, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import SiteHeader from "../components/SiteHeader.jsx"
import { ApiError } from "../lib/api.js"
import {
  cancelRoom,
  finishGame,
  getGameResults,
  getGameState,
  getRoom,
  leaveRoom,
  openFirstQuestion,
  openNextQuestion,
  startRoom,
  submitGameAnswer,
} from "../lib/rooms.js"
import { createLobbySocket } from "../lib/socket.js"

const FALLBACK_POLLING_DELAY_MS = 2500
const REALTIME_POLLING_DELAY_MS = 12500

const GAME_PHASE_ORDER = {
  waiting_for_first_question: 0,
  question_open: 1,
  waiting_next_question: 2,
  all_questions_shown: 3,
  finished: 4,
}

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

function keepNewerGameState(current, incoming) {
  if (incoming?.phase === "finished") {
    return incoming
  }

  if (current?.phase === "finished") {
    return current
  }

  const currentNumber = current?.currentQuestion?.number ?? 0
  const incomingNumber = incoming?.currentQuestion?.number ?? 0

  if (currentNumber > incomingNumber) {
    return current
  }

  if (
    currentNumber === incomingNumber &&
    (GAME_PHASE_ORDER[current?.phase] ?? -1) >
      (GAME_PHASE_ORDER[incoming?.phase] ?? -1)
  ) {
    return current
  }

  return incoming
}

function participantCountLabel(count) {
  const lastTwo = count % 100
  const last = count % 10

  if (lastTwo >= 11 && lastTwo <= 14) {
    return `${count} участников`
  }

  if (last === 1) {
    return `${count} участник`
  }

  if (last >= 2 && last <= 4) {
    return `${count} участника`
  }

  return `${count} участников`
}

function formatResultDate(value) {
  const date = new Date(value)

  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString("ru-RU", {
        dateStyle: "medium",
        timeStyle: "short",
      })
}

function GameStage({ code, isOrganizer, onRealtimeState }) {
  const [game, setGame] = useState(null)
  const [error, setError] = useState("")
  const [confirmation, setConfirmation] = useState(null)
  const [busy, setBusy] = useState(false)
  const [countdownMs, setCountdownMs] = useState(0)
  const [selectedOptionKeys, setSelectedOptionKeys] = useState([])
  const [answerBusy, setAnswerBusy] = useState(false)
  const [answerError, setAnswerError] = useState("")
  const [results, setResults] = useState(null)
  const [resultsLoading, setResultsLoading] = useState(false)
  const [resultsError, setResultsError] = useState("")
  const refreshControl = useRef(null)
  const answerVersionRef = useRef(null)

  useEffect(() => {
    let stopped = false
    let running = false
    let refreshQueued = false
    let timer = null
    let scheduledDelay = null
    let controller = null
    let socket = null
    let socketConnected = false
    let subscribed = false
    let subscribeInFlight = false

    function stop() {
      stopped = true
      clearTimeout(timer)
      timer = null
      scheduledDelay = null
      controller?.abort()

      if (socket) {
        socket.emit("game:unsubscribe", { code })
        socket.removeAllListeners()
        socket.disconnect()
        socket = null
      }
    }

    function schedule() {
      if (stopped || document.hidden) {
        return
      }

      const delay =
        socketConnected && subscribed
          ? REALTIME_POLLING_DELAY_MS
          : FALLBACK_POLLING_DELAY_MS

      if (timer !== null && scheduledDelay === delay) {
        return
      }

      clearTimeout(timer)
      scheduledDelay = delay
      timer = window.setTimeout(() => {
        timer = null
        scheduledDelay = null
        loadGame()
      }, delay)
    }

    function requestRefresh() {
      if (stopped || document.hidden) {
        return
      }

      if (running) {
        refreshQueued = true
        return
      }

      loadGame()
    }

    async function loadGame({ scheduleAfter = true } = {}) {
      if (stopped || document.hidden) {
        return null
      }

      if (running) {
        refreshQueued = true
        return null
      }

      clearTimeout(timer)
      timer = null
      scheduledDelay = null
      running = true
      controller = new AbortController()

      try {
        const result = await getGameState(code, {
          signal: controller.signal,
        })

        if (stopped) {
          return null
        }

        setGame((current) => keepNewerGameState(current, result))
        setError("")
        return result
      } catch (requestError) {
        if (requestError.name === "AbortError" || stopped) {
          return null
        }

        setError(requestError.message)

        if (requestError instanceof ApiError) {
          if (requestError.status === 401) {
            stop()
            window.location.replace(`/login?next=/rooms/${code}`)
          }
        }

        return null
      } finally {
        running = false
        controller = null

        if (!stopped && refreshQueued && !document.hidden) {
          refreshQueued = false
          queueMicrotask(requestRefresh)
        } else if (!stopped && scheduleAfter) {
          schedule()
        }
      }
    }

    function subscribe() {
      if (
        stopped ||
        !socket?.connected ||
        subscribed ||
        subscribeInFlight
      ) {
        return
      }

      subscribeInFlight = true
      socket.timeout(5000).emit(
        "game:subscribe",
        { code },
        (timeoutError, result) => {
          subscribeInFlight = false

          if (stopped) {
            return
          }

          if (timeoutError || !result?.ok) {
            subscribed = false
            onRealtimeState("fallback")

            if (result?.error?.code === "UNAUTHORIZED") {
              stop()
              window.location.replace(`/login?next=/rooms/${code}`)
              return
            }

            if (result?.error?.code === "ROOM_NOT_FOUND") {
              setError(result.error.message)
            }

            schedule()
            return
          }

          subscribed = true
          onRealtimeState("live")
          requestRefresh()
          schedule()
        },
      )
    }

    function startSocket() {
      if (stopped || socket) {
        return
      }

      socket = createLobbySocket()

      socket.on("connect", () => {
        socketConnected = true
        subscribed = false
        onRealtimeState("connecting")
        subscribe()
        requestRefresh()
        schedule()
      })

      socket.on("disconnect", () => {
        socketConnected = false
        subscribed = false

        if (!stopped) {
          onRealtimeState("fallback")
          schedule()
        }
      })

      socket.on("connect_error", (socketError) => {
        socketConnected = false
        subscribed = false

        if (socketError?.data?.code === "UNAUTHORIZED") {
          stop()
          window.location.replace(`/login?next=/rooms/${code}`)
          return
        }

        if (!stopped) {
          onRealtimeState("fallback")
          schedule()
        }
      })

      socket.on("game:question_changed", (event) => {
        if (event?.code === code) {
          requestRefresh()
        }
      })

      socket.on("game:question_expired", (event) => {
        if (event?.code === code) {
          requestRefresh()
        }
      })

      socket.on("game:finished", (event) => {
        if (event?.code === code) {
          requestRefresh()
        }
      })

      socket.connect()
    }

    function handleVisibilityChange() {
      clearTimeout(timer)
      timer = null
      scheduledDelay = null

      if (document.hidden) {
        controller?.abort()
      } else if (!stopped) {
        requestRefresh()

        if (socketConnected && !subscribed) {
          subscribe()
        }
      }
    }

    refreshControl.current = { refresh: requestRefresh, stop }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    loadGame({ scheduleAfter: false }).then((initialGame) => {
      if (!stopped && initialGame) {
        startSocket()
        schedule()
      }
    })

    return () => {
      stop()
      refreshControl.current = null
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [code, onRealtimeState])

  useEffect(() => {
    if (
      game?.phase !== "question_open" ||
      !game.deadlineAt ||
      !game.serverTime
    ) {
      setCountdownMs(0)
      return
    }

    const deadline = Date.parse(game.deadlineAt)
    const serverOffset = Date.parse(game.serverTime) - Date.now()
    let interval = null
    let refreshSent = false

    function updateCountdown() {
      const remaining = Math.max(
        0,
        deadline - (Date.now() + serverOffset),
      )
      setCountdownMs(remaining)

      if (remaining === 0 && !refreshSent) {
        refreshSent = true
        clearInterval(interval)
        interval = null
        refreshControl.current?.refresh()
      }
    }

    updateCountdown()

    if (!refreshSent) {
      interval = window.setInterval(updateCountdown, 250)
    }

    return () => {
      clearInterval(interval)
    }
  }, [game?.deadlineAt, game?.phase, game?.serverTime])

  useEffect(() => {
    if (game?.phase !== "finished") {
      return
    }

    const controller = new AbortController()
    setResultsLoading(true)
    setResultsError("")

    getGameResults(code, { signal: controller.signal })
      .then((result) => {
        setResults(result)
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") {
          setResultsError(requestError.message)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setResultsLoading(false)
        }
      })

    return () => controller.abort()
  }, [code, game?.phase])

  useEffect(() => {
    if (game?.phase === "question_open") {
      setConfirmation(null)
    }
  }, [game?.currentQuestion?.number, game?.phase])

  useEffect(() => {
    if (isOrganizer || !game?.currentQuestion) {
      answerVersionRef.current = null
      setSelectedOptionKeys([])
      setAnswerBusy(false)
      setAnswerError("")
      return
    }

    if (answerVersionRef.current !== game.answerVersion) {
      answerVersionRef.current = game.answerVersion
      setSelectedOptionKeys(
        game.answerState?.submitted
          ? game.answerState.selectedOptionKeys
          : [],
      )
      setAnswerBusy(false)
      setAnswerError("")
      return
    }

    if (game.answerState?.submitted) {
      setSelectedOptionKeys(game.answerState.selectedOptionKeys)
      setAnswerBusy(false)
      setAnswerError("")
    }
  }, [
    game?.answerState?.selectedOptionKeys,
    game?.answerState?.submitted,
    game?.answerVersion,
    game?.currentQuestion,
    isOrganizer,
  ])

  async function handleOpenFirstQuestion() {
    setBusy(true)
    setError("")

    try {
      const result = await openFirstQuestion(code)
      setGame(result)
      setConfirmation(null)
      refreshControl.current?.refresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleOpenNextQuestion() {
    setBusy(true)
    setError("")

    try {
      const result = await openNextQuestion(
        code,
        game.progressVersion,
      )
      setGame((current) => keepNewerGameState(current, result))
      setConfirmation(null)
      refreshControl.current?.refresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  function handleAnswerOption(optionKey, checked, type) {
    setAnswerError("")

    if (type === "single") {
      setSelectedOptionKeys(checked ? [optionKey] : [])
      return
    }

    setSelectedOptionKeys((current) =>
      checked
        ? [...current, optionKey]
        : current.filter((key) => key !== optionKey),
    )
  }

  async function handleSubmitAnswer(event) {
    event.preventDefault()

    if (
      answerBusy ||
      !game?.answerState?.canSubmit ||
      selectedOptionKeys.length === 0
    ) {
      return
    }

    setAnswerBusy(true)
    setAnswerError("")

    try {
      await submitGameAnswer(
        code,
        game.answerVersion,
        selectedOptionKeys,
      )
      refreshControl.current?.refresh()
    } catch (requestError) {
      setAnswerError(requestError.message)
      refreshControl.current?.refresh()
    } finally {
      setAnswerBusy(false)
    }
  }

  async function handleFinishGame() {
    if (busy || !Number.isInteger(game?.progressVersion)) {
      return
    }

    setBusy(true)
    setError("")
    setResultsError("")

    try {
      const result = await finishGame(code, game.progressVersion)
      setResults(result)
      refreshControl.current?.refresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  if (!game) {
    return (
      <section className="game-waiting" aria-live="polite">
        <span className="game-waiting__mark" aria-hidden="true">
          Q
        </span>
        <div>
          <p className="eyebrow">Квиз запущен</p>
          <h2>Получаем состояние игры…</h2>
          {error && (
            <p className="form-message form-message--error" role="alert">
              {error}
            </p>
          )}
        </div>
      </section>
    )
  }

  if (game.phase === "finished") {
    return (
      <section className="game-results" aria-live="polite">
        <header className="game-results__heading">
          <div>
            <p className="eyebrow">Игра завершена</p>
            <h2>Итоговый лидерборд</h2>
          </div>
          {results?.finishedAt && (
            <time dateTime={results.finishedAt}>
              {formatResultDate(results.finishedAt)}
            </time>
          )}
        </header>

        {resultsLoading && !results && (
          <p className="game-results__status">Загружаем результаты…</p>
        )}

        {resultsError && (
          <p className="form-message form-message--error" role="alert">
            {resultsError}
          </p>
        )}

        {results && results.leaderboard.length === 0 && (
          <p className="game-results__status">В игре нет участников.</p>
        )}

        {results?.leaderboard.length > 0 && (
          <ol className="game-results__list">
            {results.leaderboard.map((row, index) => (
              <li
                className={`${row.isWinner ? "game-results__winner" : ""} ${
                  row.isSelf ? "game-results__self" : ""
                }`}
                key={`${row.place}-${row.playerName}-${index}`}
              >
                <strong className="game-results__place">
                  {row.place}
                </strong>
                <div>
                  <span>{row.playerName}</span>
                  <small>
                    {row.isWinner
                      ? "Победитель"
                      : row.isSelf
                        ? "Ваш результат"
                        : "Участник"}
                  </small>
                </div>
                <strong className="game-results__score">
                  {row.score} из {results.totalQuestions}
                </strong>
              </li>
            ))}
          </ol>
        )}

        {results?.currentPlayerResult && (
          <p className="game-results__summary">
            Ваше место — {results.currentPlayerResult.place}, баллов —{" "}
            {results.currentPlayerResult.score}.
          </p>
        )}
      </section>
    )
  }

  if (game.currentQuestion) {
    const question = game.currentQuestion
    const typeLabel =
      question.type === "multiple"
        ? "Несколько правильных вариантов"
        : "Один правильный вариант"
    const isOpen = game.phase === "question_open"
    const isWaitingNext = game.phase === "waiting_next_question"
    const allQuestionsShown = game.phase === "all_questions_shown"

    return (
      <section className="game-question" aria-live="polite">
        <header className="game-question__heading">
          <div>
            <p className="eyebrow">
              Вопрос {question.number} из {game.totalQuestions}
            </p>
            <h2>{question.text}</h2>
          </div>
          <span>{typeLabel}</span>
        </header>

        <div
          className={`game-question__timer ${
            isOpen ? "" : "game-question__timer--expired"
          }`}
        >
          <span>{isOpen ? "Осталось времени" : "Статус вопроса"}</span>
          <strong>
            {isOpen ? formatCountdown(countdownMs) : "Время вышло"}
          </strong>
        </div>

        {question.imageUrl && (
          <img
            className="game-question__image"
            src={question.imageUrl}
            alt={`Изображение к вопросу: ${question.text}`}
          />
        )}

        {isOrganizer ? (
          <ol className="game-question__options">
            {question.options.map((option) => (
              <li key={option.position}>
                <span aria-hidden="true">{option.position}</span>
                <p>{option.text}</p>
              </li>
            ))}
          </ol>
        ) : (
          <form
            className="game-answer"
            onSubmit={handleSubmitAnswer}
          >
            <fieldset
              className="game-answer__options"
              disabled={
                answerBusy ||
                !isOpen ||
                !game.answerState?.canSubmit
              }
            >
              <legend className="sr-only">
                {question.type === "multiple"
                  ? "Выберите один или несколько вариантов"
                  : "Выберите один вариант"}
              </legend>
              {question.options.map((option) => {
                const checked = selectedOptionKeys.includes(
                  option.answerKey,
                )

                return (
                  <label
                    className={`game-answer__option ${
                      checked ? "game-answer__option--selected" : ""
                    }`}
                    key={option.answerKey}
                  >
                    <input
                      checked={checked}
                      name={`answer-${game.answerVersion}`}
                      onChange={(event) =>
                        handleAnswerOption(
                          option.answerKey,
                          event.target.checked,
                          question.type,
                        )
                      }
                      type={
                        question.type === "multiple"
                          ? "checkbox"
                          : "radio"
                      }
                      value={option.answerKey}
                    />
                    <span aria-hidden="true">{option.position}</span>
                    <p>{option.text}</p>
                  </label>
                )
              })}
            </fieldset>

            {game.answerState?.submitted ? (
              <p
                className="game-answer__accepted"
                aria-live="polite"
              >
                Ответ принят
              </p>
            ) : (
              <button
                className="button button--orange"
                disabled={
                  answerBusy ||
                  !isOpen ||
                  !game.answerState?.canSubmit ||
                  selectedOptionKeys.length === 0
                }
                type="submit"
              >
                {answerBusy ? "Отправляем…" : "Ответить"}
              </button>
            )}

            {answerError && (
              <p
                className="form-message form-message--error"
                role="alert"
              >
                {answerError}
              </p>
            )}
          </form>
        )}

        {isWaitingNext && (
          <div className="game-question__next">
            <div>
              <p className="eyebrow">Время вышло</p>
              <h3>
                {isOrganizer
                  ? "Можно показать следующий вопрос"
                  : "Ожидаем следующий вопрос…"}
              </h3>
            </div>

            {isOrganizer &&
              (confirmation === "next" ? (
                <div className="game-waiting__confirm" role="group">
                  <strong>
                    Следующий вопрос станет виден всем участникам
                  </strong>
                  <div>
                    <button
                      className="button button--orange button--compact"
                      disabled={busy}
                      onClick={handleOpenNextQuestion}
                      type="button"
                    >
                      {busy ? "Показываем…" : "Показать"}
                    </button>
                    <button
                      className="button button--quiet button--compact"
                      disabled={busy}
                      onClick={() => setConfirmation(null)}
                      type="button"
                    >
                      Отмена
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="button button--orange"
                  disabled={busy}
                  onClick={() => setConfirmation("next")}
                  type="button"
                >
                  Показать следующий вопрос
                </button>
              ))}
          </div>
        )}

        {allQuestionsShown && (
          <div className="game-question__complete">
            <p className="eyebrow">Показ завершён</p>
            <h3>Все вопросы показаны</h3>
            <p>
              {isOrganizer
                ? "Завершите игру, чтобы зафиксировать результаты."
                : "Ожидаем, когда организатор завершит игру."}
            </p>
            {isOrganizer && (
              <button
                className="button button--orange"
                disabled={busy}
                onClick={handleFinishGame}
                type="button"
              >
                {busy ? "Подводим итоги…" : "Завершить игру"}
              </button>
            )}
          </div>
        )}

        {error && (
          <p className="form-message form-message--error" role="alert">
            {error}
          </p>
        )}
      </section>
    )
  }

  return (
    <section className="game-waiting" aria-live="polite">
      <span className="game-waiting__mark" aria-hidden="true">
        Q
      </span>
      <div>
        <p className="eyebrow">
          {isOrganizer ? "Квиз запущен" : "Квиз начался"}
        </p>
        <h2>
          {isOrganizer
            ? "Участники ожидают первый вопрос"
            : "Ожидаем первый вопрос…"}
        </h2>
        <p>
          {isOrganizer
            ? "Откройте первый вопрос, когда будете готовы."
            : "Организатор скоро покажет первый вопрос."}
        </p>

        {error && (
          <p className="form-message form-message--error" role="alert">
            {error}
          </p>
        )}

        {isOrganizer &&
          (confirmation === "first" ? (
            <div className="game-waiting__confirm" role="group">
              <strong>Вопрос станет виден всем участникам</strong>
              <div>
                <button
                  className="button button--orange button--compact"
                  disabled={busy}
                  onClick={handleOpenFirstQuestion}
                  type="button"
                >
                  {busy ? "Показываем…" : "Показать"}
                </button>
                <button
                  className="button button--quiet button--compact"
                  disabled={busy}
                  onClick={() => setConfirmation(null)}
                  type="button"
                >
                  Отмена
                </button>
              </div>
            </div>
          ) : (
            <button
              className="button button--orange"
              disabled={busy}
              onClick={() => setConfirmation("first")}
              type="button"
            >
              Показать первый вопрос
            </button>
          ))}
      </div>
    </section>
  )
}

export default function RoomLobbyPage({ code }) {
  const { loading: authLoading, user } = useAuth()
  const [lobby, setLobby] = useState(null)
  const [loadState, setLoadState] = useState("loading")
  const [error, setError] = useState("")
  const [confirmation, setConfirmation] = useState(null)
  const [busy, setBusy] = useState(false)
  const [copyState, setCopyState] = useState("")
  const [realtimeState, setRealtimeState] = useState("connecting")
  const pollingControl = useRef(null)

  useEffect(() => {
    if (!authLoading && !user) {
      window.location.replace(`/login?next=/rooms/${code}`)
    }
  }, [authLoading, code, user])

  useEffect(() => {
    if (authLoading || !user) {
      return
    }

    let stopped = false
    let running = false
    let refreshQueued = false
    let timer = null
    let scheduledDelay = null
    let controller = null
    let socket = null
    let socketConnected = false
    let subscribed = false
    let subscribeInFlight = false

    function stop() {
      stopped = true
      clearTimeout(timer)
      timer = null
      scheduledDelay = null
      controller?.abort()

      if (socket) {
        socket.emit("lobby:unsubscribe", { code })
        socket.removeAllListeners()
        socket.disconnect()
        socket = null
      }
    }

    function schedule() {
      if (!stopped && !document.hidden) {
        const delay =
          socketConnected && subscribed
            ? REALTIME_POLLING_DELAY_MS
            : FALLBACK_POLLING_DELAY_MS

        if (timer !== null && scheduledDelay === delay) {
          return
        }

        clearTimeout(timer)
        scheduledDelay = delay
        timer = window.setTimeout(() => {
          timer = null
          scheduledDelay = null
          loadLobby()
        }, delay)
      }
    }

    function requestRefresh() {
      if (stopped || document.hidden) {
        return
      }

      if (running) {
        refreshQueued = true
        return
      }

      loadLobby()
    }

    async function loadLobby({ scheduleAfter = true } = {}) {
      if (stopped || document.hidden) {
        return null
      }

      if (running) {
        refreshQueued = true
        return null
      }

      clearTimeout(timer)
      timer = null
      scheduledDelay = null
      running = true
      controller = new AbortController()

      try {
        const result = await getRoom(code, {
          signal: controller.signal,
        })

        if (stopped) {
          return
        }

        setLobby(result)
        setLoadState("ready")
        setError("")

        if (
          result.room.status === "cancelled" ||
          result.room.status === "in_progress"
        ) {
          stop()
          setRealtimeState("closed")
        } else if (socketConnected && !subscribed) {
          subscribe()
        }

        return result
      } catch (requestError) {
        if (requestError.name === "AbortError" || stopped) {
          return
        }

        setError(requestError.message)

        if (requestError instanceof ApiError) {
          if (requestError.status === 401) {
            stop()
            window.location.replace(`/login?next=/rooms/${code}`)
            return null
          }

          if (requestError.status === 404) {
            setLoadState("not-found")
            stop()
            return null
          }
        }

        setLoadState((current) =>
          current === "loading" ? "error" : current,
        )
        return null
      } finally {
        running = false
        controller = null

        if (!stopped && refreshQueued && !document.hidden) {
          refreshQueued = false
          queueMicrotask(requestRefresh)
        } else if (!stopped && scheduleAfter) {
          schedule()
        }
      }
    }

    function subscribe() {
      if (
        stopped ||
        !socket?.connected ||
        subscribed ||
        subscribeInFlight
      ) {
        return
      }

      subscribeInFlight = true
      socket.timeout(5000).emit(
        "lobby:subscribe",
        { code },
        (timeoutError, result) => {
          subscribeInFlight = false

          if (stopped) {
            return
          }

          if (timeoutError || !result?.ok) {
            subscribed = false
            setRealtimeState("fallback")

            if (result?.error?.code === "UNAUTHORIZED") {
              stop()
              window.location.replace(`/login?next=/rooms/${code}`)
              return
            }

            if (result?.error?.code === "ROOM_NOT_FOUND") {
              setError(result.error.message)
              setLoadState("not-found")
              stop()
              return
            }

            schedule()
            return
          }

          subscribed = true
          setRealtimeState("live")
          requestRefresh()
          schedule()
        },
      )
    }

    function startSocket() {
      if (stopped || socket) {
        return
      }

      socket = createLobbySocket()

      socket.on("connect", () => {
        socketConnected = true
        subscribed = false
        setRealtimeState("connecting")
        requestRefresh()
        subscribe()
        schedule()
      })

      socket.on("disconnect", () => {
        socketConnected = false
        subscribed = false

        if (!stopped) {
          setRealtimeState("fallback")
          schedule()
        }
      })

      socket.on("connect_error", (socketError) => {
        socketConnected = false
        subscribed = false

        if (socketError?.data?.code === "UNAUTHORIZED") {
          stop()
          window.location.replace(`/login?next=/rooms/${code}`)
          return
        }

        if (!stopped) {
          setRealtimeState("fallback")
          schedule()
        }
      })

      socket.on("lobby:changed", (event) => {
        if (event?.code === code) {
          requestRefresh()
        }
      })

      socket.on("lobby:cancelled", (event) => {
        if (event?.code === code) {
          requestRefresh()
        }
      })

      socket.on("lobby:started", (event) => {
        if (event?.code === code) {
          requestRefresh()
        }
      })

      socket.on("lobby:access_lost", (event) => {
        if (event?.code === code) {
          setError("Вы вышли из этой комнаты.")
          setLoadState("not-found")
          stop()
        }
      })

      socket.connect()
    }

    function handleVisibilityChange() {
      clearTimeout(timer)
      timer = null
      scheduledDelay = null

      if (document.hidden) {
        controller?.abort()
      } else if (!stopped) {
        requestRefresh()

        if (socketConnected && !subscribed) {
          subscribe()
        }
      }
    }

    pollingControl.current = { stop }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    loadLobby({ scheduleAfter: false }).then((initialLobby) => {
      if (
        !stopped &&
        initialLobby?.room.status !== "cancelled" &&
        initialLobby?.room.status !== "in_progress"
      ) {
        startSocket()
        schedule()
      }
    })

    return () => {
      stop()
      pollingControl.current = null
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [authLoading, code, user])

  if (authLoading || (loadState === "loading" && !lobby) || !user) {
    return (
      <main className="route-loading" aria-live="polite">
        <span className="route-loading__mark">Q</span>
        <p>Открываем комнату…</p>
      </main>
    )
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(lobby.room.code)
      setCopyState("Код скопирован")
    } catch {
      setCopyState("Не удалось скопировать. Выделите код вручную.")
    }
  }

  async function handleCancel() {
    setBusy(true)
    setError("")

    try {
      const result = await cancelRoom(lobby.room.code)
      pollingControl.current?.stop()
      setLobby(result)
      setConfirmation(null)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleLeave() {
    setBusy(true)
    setError("")

    try {
      await leaveRoom(lobby.room.code)
      pollingControl.current?.stop()
      window.location.assign("/dashboard")
    } catch (requestError) {
      setError(requestError.message)
      setBusy(false)
    }
  }

  async function handleStart() {
    setBusy(true)
    setError("")

    try {
      const result = await startRoom(lobby.room.code)
      pollingControl.current?.stop()
      setRealtimeState("closed")
      setLobby(result)
      setConfirmation(null)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  if (!lobby || loadState === "not-found") {
    return (
      <div className="page-shell lobby-page">
        <SiteHeader />
        <main className="lobby-error">
          <p className="eyebrow">Комната недоступна</p>
          <h1>Не удалось открыть lobby</h1>
          <p>{error || "Комната не найдена или доступ к ней закрыт."}</p>
          <a className="button" href="/dashboard">
            Вернуться в кабинет
          </a>
        </main>
      </div>
    )
  }

  const isOrganizer = lobby.viewer.role === "organizer"
  const isCancelled = lobby.room.status === "cancelled"
  const isInProgress = lobby.room.status === "in_progress"
  const realtimeLabel =
    realtimeState === "live"
      ? "Обновления в реальном времени"
      : realtimeState === "closed"
        ? "Обновления остановлены"
        : "Восстанавливаем соединение…"

  return (
    <div className="page-shell lobby-page">
      <SiteHeader />
      <main className="lobby">
        <section className="lobby__hero">
          <div>
            <p className="eyebrow">
              {isCancelled
                ? "Комната закрыта"
                : isInProgress
                  ? isOrganizer
                    ? "Квиз запущен"
                    : "Квиз начался"
                  : "Ожидание участников"}
            </p>
            <h1>{lobby.room.quiz.title}</h1>
            <p>
              {isCancelled
                ? isOrganizer
                  ? "Комната отменена. Квиз остался опубликованным."
                  : "Организатор отменил комнату"
                : isInProgress
                  ? "Текущее состояние игры отображается ниже."
                : "Страница обновляет состав комнаты автоматически."}
            </p>
            <div
              className={`lobby-realtime lobby-realtime--${realtimeState}`}
              aria-live="polite"
            >
              <span aria-hidden="true" />
              {realtimeLabel}
            </div>
          </div>
          <div className="lobby-code">
            <span>Код комнаты</span>
            <strong>{lobby.room.code}</strong>
            <button
              className="button button--quiet button--compact"
              onClick={handleCopy}
              type="button"
            >
              Скопировать код
            </button>
            {copyState && <small aria-live="polite">{copyState}</small>}
          </div>
        </section>

        {error && (
          <p className="form-message form-message--error" role="alert">
            {error}
          </p>
        )}

        {isInProgress ? (
          <GameStage
            code={lobby.room.code}
            isOrganizer={isOrganizer}
            onRealtimeState={setRealtimeState}
          />
        ) : (
        <section className="lobby__content">
          <div className="lobby-participants">
            <div className="lobby-participants__heading">
              <div>
                <p className="eyebrow">Состав lobby</p>
                <h2>Участники</h2>
              </div>
              <span>
                {participantCountLabel(lobby.room.participantsCount)}
              </span>
            </div>

            {lobby.room.participants.length === 0 ? (
              <div className="lobby-participants__empty">
                Пока никто не подключился. Покажите участникам код комнаты.
              </div>
            ) : (
              <ol className="lobby-participants__list">
                {lobby.room.participants.map((currentParticipant, index) => (
                  <li key={currentParticipant.id}>
                    <span aria-hidden="true">{index + 1}</span>
                    <strong>{currentParticipant.displayName}</strong>
                    {currentParticipant.isSelf && <em>Это вы</em>}
                  </li>
                ))}
              </ol>
            )}
          </div>

          <aside className="lobby-actions">
            <p className="eyebrow">Управление</p>
            <h2>
              {isCancelled ? "Комната отменена" : "Всё готово для ожидания"}
            </h2>
            <p>
              {isCancelled
                ? "Новые участники больше не смогут подключиться."
                : isOrganizer
                  ? "Запуск зафиксирует текущий состав игры и откроет экран ожидания первого вопроса."
                  : "Организатор запустит квиз, когда все участники будут готовы."}
            </p>

            {isCancelled ? (
              <a className="button" href="/dashboard">
                Вернуться в кабинет
              </a>
            ) : confirmation ? (
              <div
                className={`lobby-actions__confirm ${
                  confirmation === "start"
                    ? "lobby-actions__confirm--start"
                    : ""
                }`}
                role="group"
              >
                <strong>
                  {confirmation === "start"
                    ? "Начать квиз с текущим составом участников?"
                    : isOrganizer
                      ? "Отменить комнату для всех участников?"
                      : "Выйти из комнаты ожидания?"}
                </strong>
                <div>
                  <button
                    className={`button button--compact ${
                      confirmation === "start"
                        ? "button--orange"
                        : "button--danger"
                    }`}
                    disabled={busy}
                    onClick={
                      confirmation === "start"
                        ? handleStart
                        : isOrganizer
                          ? handleCancel
                          : handleLeave
                    }
                    type="button"
                  >
                    {busy
                      ? "Выполняем…"
                      : confirmation === "start"
                        ? "Да, начать"
                        : isOrganizer
                          ? "Да, отменить"
                          : "Да, выйти"}
                  </button>
                  <button
                    className="button button--quiet button--compact"
                    disabled={busy}
                    onClick={() => setConfirmation(null)}
                    type="button"
                  >
                    Остаться
                  </button>
                </div>
              </div>
            ) : isOrganizer ? (
              <div className="lobby-actions__buttons">
                <button
                  className="button button--orange"
                  disabled={busy || lobby.room.participantsCount === 0}
                  onClick={() => setConfirmation("start")}
                  type="button"
                >
                  Начать квиз
                </button>
                {lobby.room.participantsCount === 0 && (
                  <small>Для запуска нужен хотя бы один участник.</small>
                )}
                <button
                  className="button button--quiet"
                  disabled={busy}
                  onClick={() => setConfirmation("cancel")}
                  type="button"
                >
                  Отменить комнату
                </button>
              </div>
            ) : (
              <button
                className="button button--quiet"
                onClick={() => setConfirmation("leave")}
                type="button"
              >
                Выйти из комнаты
              </button>
            )}
          </aside>
        </section>
        )}
      </main>
    </div>
  )
}
