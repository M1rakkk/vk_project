import { useEffect, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import SiteHeader from "../components/SiteHeader.jsx"
import { getAccountHistory } from "../lib/account.js"
import { ApiError } from "../lib/api.js"

function formatFinishedAt(value) {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return "Дата завершения не указана"
  }

  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

function OrganizedGameCard({ game }) {
  return (
    <article className="history-card">
      <div className="history-card__heading">
        <div>
          <p className="history-card__code">Комната {game.roomCode}</p>
          <h3>{game.quizTitle}</h3>
        </div>
        <time dateTime={game.finishedAt}>
          {formatFinishedAt(game.finishedAt)}
        </time>
      </div>
      <dl className="history-card__metrics">
        <div>
          <dt>Участников</dt>
          <dd>{game.playerCount}</dd>
        </div>
        <div>
          <dt>Вопросов</dt>
          <dd>{game.totalQuestions}</dd>
        </div>
        <div>
          <dt>Лучший результат</dt>
          <dd>{game.topScore}</dd>
        </div>
      </dl>
      <a className="text-link" href={`/rooms/${game.roomCode}`}>
        Открыть результаты
      </a>
    </article>
  )
}

function ParticipatedGameCard({ game }) {
  return (
    <article className="history-card">
      <div className="history-card__heading">
        <div>
          <p className="history-card__code">Комната {game.roomCode}</p>
          <h3>{game.quizTitle}</h3>
        </div>
        <time dateTime={game.finishedAt}>
          {formatFinishedAt(game.finishedAt)}
        </time>
      </div>
      {game.isWinner && (
        <span className="history-card__winner">Победитель</span>
      )}
      <dl className="history-card__metrics">
        <div>
          <dt>Баллы</dt>
          <dd>{game.score}</dd>
        </div>
        <div>
          <dt>Место</dt>
          <dd>{game.place}</dd>
        </div>
        <div>
          <dt>Вопросов</dt>
          <dd>{game.totalQuestions}</dd>
        </div>
      </dl>
      <a className="text-link" href={`/rooms/${game.roomCode}`}>
        Открыть результаты
      </a>
    </article>
  )
}

function EmptyHistory({ children }) {
  return (
    <div className="history-empty">
      <span aria-hidden="true">Q</span>
      <p>{children}</p>
    </div>
  )
}

export default function AccountPage() {
  const { loading: authLoading, user } = useAuth()
  const [history, setHistory] = useState(null)
  const [state, setState] = useState("loading")
  const [error, setError] = useState("")
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!authLoading && !user) {
      window.location.replace("/login?next=/account")
    }
  }, [authLoading, user])

  useEffect(() => {
    if (authLoading || !user) {
      return undefined
    }

    const controller = new AbortController()
    setState("loading")
    setError("")

    getAccountHistory({ signal: controller.signal })
      .then((result) => {
        setHistory(result)
        setState("ready")
      })
      .catch((requestError) => {
        if (requestError.name === "AbortError") {
          return
        }

        if (requestError instanceof ApiError && requestError.status === 401) {
          window.location.replace("/login?next=/account")
          return
        }

        setError(requestError.message)
        setState("error")
      })

    return () => controller.abort()
  }, [authLoading, reloadKey, user])

  if (authLoading || !user) {
    return (
      <main className="route-loading" aria-live="polite">
        <span className="route-loading__mark">Q</span>
        <p>Открываем личный кабинет…</p>
      </main>
    )
  }

  return (
    <div className="page-shell account-page">
      <SiteHeader />
      <main className="account-history">
        <section className="account-history__intro">
          <p className="eyebrow">История игр</p>
          <h1>Личный кабинет</h1>
          <p>{user.name}, здесь сохраняются только завершённые игры.</p>
        </section>

        {state === "loading" && (
          <div className="history-loading" aria-live="polite">
            Загружаем историю…
          </div>
        )}

        {state === "error" && (
          <section className="history-error" role="alert">
            <p>{error}</p>
            <button
              className="button button--compact"
              onClick={() => setReloadKey((value) => value + 1)}
              type="button"
            >
              Повторить
            </button>
          </section>
        )}

        {state === "ready" && history && (
          <div className="history-sections">
            <section aria-labelledby="organized-games-title">
              <div className="history-section__heading">
                <div>
                  <p className="eyebrow">Организатор</p>
                  <h2 id="organized-games-title">Проведённые квизы</h2>
                </div>
                <span>{history.organizedGames.length}</span>
              </div>
              {history.organizedGames.length === 0 ? (
                <EmptyHistory>
                  Завершённых игр в роли организатора пока нет.
                </EmptyHistory>
              ) : (
                <div className="history-list">
                  {history.organizedGames.map((game) => (
                    <OrganizedGameCard
                      game={game}
                      key={`${game.roomCode}-${game.finishedAt}`}
                    />
                  ))}
                </div>
              )}
            </section>

            <section aria-labelledby="participated-games-title">
              <div className="history-section__heading">
                <div>
                  <p className="eyebrow">Участник</p>
                  <h2 id="participated-games-title">Участие в квизах</h2>
                </div>
                <span>{history.participatedGames.length}</span>
              </div>
              {history.participatedGames.length === 0 ? (
                <EmptyHistory>
                  Завершённых игр в роли участника пока нет.
                </EmptyHistory>
              ) : (
                <div className="history-list">
                  {history.participatedGames.map((game) => (
                    <ParticipatedGameCard
                      game={game}
                      key={`${game.roomCode}-${game.finishedAt}`}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  )
}
