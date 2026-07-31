import { useEffect, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import SiteHeader from "../components/SiteHeader.jsx"
import { deleteQuiz, listQuizzes } from "../lib/quizzes.js"
import { createRoom } from "../lib/rooms.js"

const roleLabels = {
  organizer: "Организатор",
  participant: "Участник",
}

function formatQuizDate(value) {
  if (!value) {
    return "Дата не указана"
  }

  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`
  const date = new Date(normalized)

  if (Number.isNaN(date.getTime())) {
    return value
  }

  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date)
}

function quizCountLabel(count) {
  const lastTwo = count % 100
  const last = count % 10

  if (lastTwo >= 11 && lastTwo <= 14) {
    return `${count} квизов`
  }

  if (last === 1) {
    return `${count} квиз`
  }

  if (last >= 2 && last <= 4) {
    return `${count} квиза`
  }

  return `${count} квизов`
}

export default function DashboardPage() {
  const { loading, user } = useAuth()
  const [redirecting, setRedirecting] = useState(false)
  const [quizzes, setQuizzes] = useState([])
  const [quizState, setQuizState] = useState("idle")
  const [quizError, setQuizError] = useState("")
  const [confirmingDelete, setConfirmingDelete] = useState(null)
  const [deletingQuiz, setDeletingQuiz] = useState(null)
  const [creatingRoom, setCreatingRoom] = useState(null)

  useEffect(() => {
    if (!loading && !user) {
      setRedirecting(true)
      window.location.replace("/login?next=/dashboard")
    }
  }, [loading, user])

  useEffect(() => {
    if (loading || user?.role !== "organizer") {
      return
    }

    let active = true
    setQuizState("loading")
    setQuizError("")

    listQuizzes()
      .then(({ quizzes: ownedQuizzes }) => {
        if (active) {
          setQuizzes(ownedQuizzes)
          setQuizState("ready")
        }
      })
      .catch((error) => {
        if (active) {
          setQuizError(error.message)
          setQuizState("error")
        }
      })

    return () => {
      active = false
    }
  }, [loading, user])

  if (loading || !user) {
    return (
      <main className="route-loading" aria-live="polite">
        <span className="route-loading__mark">Q</span>
        <p>{redirecting ? "Перенаправляем на вход…" : "Открываем кабинет…"}</p>
      </main>
    )
  }

  const isOrganizer = user.role === "organizer"

  async function handleDelete(quizId) {
    setDeletingQuiz(quizId)
    setQuizError("")

    try {
      await deleteQuiz(quizId)
      setQuizzes((current) => current.filter((quiz) => quiz.id !== quizId))
      setConfirmingDelete(null)
    } catch (error) {
      setQuizError(error.message)
    } finally {
      setDeletingQuiz(null)
    }
  }

  async function handleCreateRoom(quizId) {
    setCreatingRoom(quizId)
    setQuizError("")

    try {
      const result = await createRoom(quizId)
      window.location.assign(`/rooms/${result.room.code}`)
    } catch (error) {
      setQuizError(error.message)
      setCreatingRoom(null)
    }
  }

  return (
    <div className="page-shell dashboard-page">
      <SiteHeader />
      <main className="dashboard">
        <section className="dashboard__welcome">
          <div>
            <p className="eyebrow">Личное пространство</p>
            <h1>{isOrganizer ? "Кабинет организатора" : "Кабинет участника"}</h1>
            <p>
              {isOrganizer
                ? `${user.name}, управляйте черновиками и опубликованными квизами.`
                : `${user.name}, ваш профиль готов к будущему подключению к комнатам.`}
            </p>
          </div>
          {isOrganizer ? (
            <a className="button button--orange" href="/quizzes/new">
              Создать квиз
              <span aria-hidden="true">+</span>
            </a>
          ) : (
            <span className="dashboard__role">{roleLabels[user.role]}</span>
          )}
        </section>

        {isOrganizer ? (
          <section className="quiz-library" aria-labelledby="quiz-library-title">
            <div className="quiz-library__heading">
              <div>
                <p className="eyebrow">Моя коллекция</p>
                <h2 id="quiz-library-title">Квизы</h2>
              </div>
              <span>{quizCountLabel(quizzes.length)}</span>
            </div>

            {quizError && (
              <p className="form-message form-message--error" role="alert">
                {quizError}
              </p>
            )}

            {quizState === "loading" && (
              <div className="quiz-list-state" aria-live="polite">
                Загружаем квизы…
              </div>
            )}

            {quizState === "ready" && quizzes.length === 0 && (
              <div className="quiz-empty">
                <span aria-hidden="true">Q</span>
                <h3>Пока здесь тихо</h3>
                <p>Создайте первый черновик: название, категория и правила уже сохранятся.</p>
                <a className="button" href="/quizzes/new">
                  Создать первый квиз
                </a>
              </div>
            )}

            {quizState === "ready" && quizzes.length > 0 && (
              <div className="quiz-list">
                {quizzes.map((quiz) => (
                  <article className="quiz-card" key={quiz.id}>
                    <div className="quiz-card__topline">
                      <span
                        className={`quiz-status quiz-status--${quiz.status}`}
                      >
                        {quiz.status === "published"
                          ? "Опубликован"
                          : "Черновик"}
                      </span>
                      <time dateTime={quiz.createdAt}>
                        {formatQuizDate(quiz.createdAt)}
                      </time>
                    </div>
                    <h3>{quiz.title}</h3>
                    <p>{quiz.description || "Описание пока не добавлено."}</p>
                    <dl className="quiz-card__meta">
                      <div>
                        <dt>Категория</dt>
                        <dd>{quiz.category}</dd>
                      </div>
                      <div>
                        <dt>Время</dt>
                        <dd>{quiz.answerTimeSeconds} сек</dd>
                      </div>
                      {quiz.publishedAt && (
                        <div>
                          <dt>Публикация</dt>
                          <dd>{formatQuizDate(quiz.publishedAt)}</dd>
                        </div>
                      )}
                    </dl>

                    {quiz.status === "draft" && confirmingDelete === quiz.id ? (
                      <div className="quiz-card__confirm" role="group" aria-label="Подтверждение удаления">
                        <p>Удалить «{quiz.title}»?</p>
                        <div>
                          <button
                            className="button button--danger button--compact"
                            disabled={deletingQuiz === quiz.id}
                            onClick={() => handleDelete(quiz.id)}
                            type="button"
                          >
                            {deletingQuiz === quiz.id ? "Удаляем…" : "Да, удалить"}
                          </button>
                          <button
                            className="button button--quiet button--compact"
                            disabled={deletingQuiz === quiz.id}
                            onClick={() => setConfirmingDelete(null)}
                            type="button"
                          >
                            Отмена
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="quiz-card__actions">
                        <a
                          className="button button--compact"
                          href={`/quizzes/${quiz.id}/questions`}
                        >
                          Вопросы
                        </a>
                        <a
                          className="button button--quiet button--compact"
                          href={`/quizzes/${quiz.id}/edit`}
                        >
                          {quiz.status === "published"
                            ? "Метаданные"
                            : "Редактировать"}
                        </a>
                        {quiz.status === "draft" && (
                          <button
                            className="quiz-delete"
                            onClick={() => setConfirmingDelete(quiz.id)}
                            type="button"
                          >
                            Удалить
                          </button>
                        )}
                        {quiz.status === "published" && (
                          <button
                            className="button button--orange button--compact"
                            disabled={creatingRoom !== null}
                            onClick={() => handleCreateRoom(quiz.id)}
                            type="button"
                          >
                            {creatingRoom === quiz.id
                              ? "Создаём…"
                              : "Создать комнату"}
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>
        ) : (
          <section className="dashboard-grid" aria-label="Данные аккаунта">
            <article className="profile-card">
              <p className="eyebrow">Профиль</p>
              <dl>
                <div>
                  <dt>Имя</dt>
                  <dd>{user.name}</dd>
                </div>
                <div>
                  <dt>Email</dt>
                  <dd>{user.email}</dd>
                </div>
                <div>
                  <dt>Роль</dt>
                  <dd>{roleLabels[user.role]}</dd>
                </div>
              </dl>
            </article>

            <article className="dashboard-placeholder dashboard-placeholder--join">
              <span aria-hidden="true">02</span>
              <h2>Готовы присоединиться?</h2>
              <p>
                Введите шестизначный код организатора и откройте комнату
                ожидания.
              </p>
              <a className="button button--orange" href="/join">
                Присоединиться к квизу
              </a>
            </article>
          </section>
        )}
      </main>
    </div>
  )
}
