import { useEffect, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import QuizEditorLayout from "../components/QuizEditorLayout.jsx"
import QuizForm from "../components/QuizForm.jsx"
import QuizReadinessPanel from "../components/QuizReadinessPanel.jsx"
import { ApiError } from "../lib/api.js"
import {
  getQuiz,
  getQuizReadiness,
  publishQuiz,
  unpublishQuiz,
  updateQuiz,
} from "../lib/quizzes.js"

export default function EditQuizPage({ quizId }) {
  const { loading: authLoading, user } = useAuth()
  const [quiz, setQuiz] = useState(null)
  const [loadState, setLoadState] = useState("loading")
  const [loadError, setLoadError] = useState("")
  const [readiness, setReadiness] = useState(null)
  const [readinessError, setReadinessError] = useState("")

  useEffect(() => {
    if (!authLoading && !user) {
      window.location.replace(`/login?next=/quizzes/${quizId}/edit`)
      return
    }

    if (!authLoading && user?.role !== "organizer") {
      window.location.replace("/dashboard")
      return
    }

    if (authLoading || user?.role !== "organizer") {
      return
    }

    let active = true

    Promise.all([getQuiz(quizId), getQuizReadiness(quizId)])
      .then(([{ quiz: loadedQuiz }, loadedReadiness]) => {
        if (active) {
          setQuiz(loadedQuiz)
          setReadiness(loadedReadiness)
          setLoadState("ready")
        }
      })
      .catch((error) => {
        if (!active) {
          return
        }

        setLoadState(error instanceof ApiError && error.status === 404 ? "not-found" : "error")
        setLoadError(error.message)
      })

    return () => {
      active = false
    }
  }, [authLoading, quizId, user])

  if (authLoading || loadState === "loading" || !user) {
    return (
      <main className="route-loading" aria-live="polite">
        <span className="route-loading__mark">Q</span>
        <p>Загружаем квиз…</p>
      </main>
    )
  }

  if (loadState !== "ready" || !quiz) {
    return (
      <QuizEditorLayout
        eyebrow={loadState === "not-found" ? "404" : "Ошибка"}
        title={loadState === "not-found" ? "Квиз не найден" : "Не удалось загрузить квиз"}
        description={
          loadState === "not-found"
            ? "Возможно, квиз удалён или принадлежит другому организатору."
            : loadError
        }
      >
        <div className="quiz-load-error">
          <p>{loadError}</p>
          <a className="button" href="/dashboard">
            Вернуться в кабинет
          </a>
        </div>
      </QuizEditorLayout>
    )
  }

  async function handleUpdate(details) {
    await updateQuiz(quizId, details)
    window.location.assign("/dashboard")
  }

  async function handlePublish() {
    try {
      const result = await publishQuiz(quizId)
      setQuiz(result.quiz)
      setReadiness(result.readiness)
      setReadinessError("")
    } catch (error) {
      if (error.details?.issues) {
        setReadiness({
          ready: false,
          summary: error.details.summary,
          issues: error.details.issues,
        })
      }

      throw error
    }
  }

  async function handleUnpublish() {
    const result = await unpublishQuiz(quizId)
    setQuiz(result.quiz)

    try {
      setReadiness(await getQuizReadiness(quizId))
      setReadinessError("")
    } catch (error) {
      setReadinessError(error.message)
    }
  }

  const published = quiz.status === "published"

  return (
    <QuizEditorLayout
      eyebrow={published ? "Просмотр" : "Редактирование"}
      title={quiz.title}
      description={
        published
          ? "Структура опубликованного квиза зафиксирована. Верните его в черновик, чтобы внести изменения."
          : "Измените метаданные черновика. Владелец и служебные поля защищены сервером."
      }
    >
      <QuizReadinessPanel
        error={readinessError}
        loading={!readiness}
        onPublish={handlePublish}
        onUnpublish={handleUnpublish}
        quiz={quiz}
        readiness={readiness}
      />
      <QuizForm
        initialValues={quiz}
        onSubmit={handleUpdate}
        readOnly={published}
        submitLabel="Сохранить изменения"
      />
    </QuizEditorLayout>
  )
}
