import { useEffect, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import QuestionForm from "../components/QuestionForm.jsx"
import QuizEditorLayout from "../components/QuizEditorLayout.jsx"
import QuizReadinessPanel from "../components/QuizReadinessPanel.jsx"
import { ApiError } from "../lib/api.js"
import {
  createQuestion,
  deleteQuestionImage,
  deleteQuestion,
  listQuestions,
  reorderQuestions,
  uploadQuestionImage,
  updateQuestion,
} from "../lib/questions.js"
import {
  getQuizReadiness,
  publishQuiz,
  unpublishQuiz,
} from "../lib/quizzes.js"

const typeLabels = {
  single_choice: "Один ответ",
  multiple_choice: "Несколько ответов",
}

function questionCountLabel(count) {
  const lastTwo = count % 100
  const last = count % 10

  if (lastTwo >= 11 && lastTwo <= 14) {
    return `${count} вопросов`
  }

  if (last === 1) {
    return `${count} вопрос`
  }

  if (last >= 2 && last <= 4) {
    return `${count} вопроса`
  }

  return `${count} вопросов`
}

export default function QuestionsPage({ quizId }) {
  const { loading: authLoading, user } = useAuth()
  const [quiz, setQuiz] = useState(null)
  const [questions, setQuestions] = useState([])
  const [loadState, setLoadState] = useState("loading")
  const [pageError, setPageError] = useState("")
  const [formMode, setFormMode] = useState(null)
  const [confirmingDelete, setConfirmingDelete] = useState(null)
  const [deletingQuestion, setDeletingQuestion] = useState(null)
  const [reordering, setReordering] = useState(false)
  const [readiness, setReadiness] = useState(null)
  const [readinessError, setReadinessError] = useState("")

  useEffect(() => {
    if (!authLoading && !user) {
      window.location.replace(`/login?next=/quizzes/${quizId}/questions`)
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
    setLoadState("loading")
    setPageError("")

    Promise.all([listQuestions(quizId), getQuizReadiness(quizId)])
      .then(([result, loadedReadiness]) => {
        if (active) {
          setQuiz(result.quiz)
          setQuestions(result.questions)
          setReadiness(loadedReadiness)
          setLoadState("ready")
        }
      })
      .catch((error) => {
        if (!active) {
          return
        }

        setLoadState(
          error instanceof ApiError && error.status === 404
            ? "not-found"
            : "error",
        )
        setPageError(error.message)
      })

    return () => {
      active = false
    }
  }, [authLoading, quizId, user])

  if (authLoading || loadState === "loading" || !user) {
    return (
      <main className="route-loading" aria-live="polite">
        <span className="route-loading__mark">Q</span>
        <p>Загружаем вопросы…</p>
      </main>
    )
  }

  if (loadState !== "ready" || !quiz) {
    return (
      <QuizEditorLayout
        description={
          loadState === "not-found"
            ? "Возможно, квиз удалён или принадлежит другому организатору."
            : pageError
        }
        eyebrow={loadState === "not-found" ? "404" : "Ошибка"}
        step="Вопросы"
        title={loadState === "not-found" ? "Квиз не найден" : "Не удалось загрузить вопросы"}
      >
        <div className="quiz-load-error">
          <p>{pageError}</p>
          <a className="button" href="/dashboard">
            Вернуться в кабинет
          </a>
        </div>
      </QuizEditorLayout>
    )
  }

  async function refreshReadiness() {
    try {
      const nextReadiness = await getQuizReadiness(quizId)
      setReadiness(nextReadiness)
      setReadinessError("")
      return nextReadiness
    } catch (error) {
      setReadinessError(error.message)
      return null
    }
  }

  async function handleSave(details, selectedImage) {
    let savedQuestion

    if (formMode?.kind === "edit") {
      const { question } = await updateQuestion(
        quizId,
        formMode.question.id,
        details,
      )
      setQuestions((current) =>
        current.map((item) => (item.id === question.id ? question : item)),
      )
      savedQuestion = question
    } else {
      const { question } = await createQuestion(quizId, details)
      setQuestions((current) => [...current, question])
      savedQuestion = question
    }

    if (selectedImage) {
      try {
        const { question } = await uploadQuestionImage(
          quizId,
          savedQuestion.id,
          selectedImage,
        )
        setQuestions((current) =>
          current.map((item) => (item.id === question.id ? question : item)),
        )
      } catch (error) {
        await refreshReadiness()
        setFormMode({
          kind: "edit",
          question: savedQuestion,
          message: `Вопрос сохранён, но изображение загрузить не удалось: ${error.message}`,
        })
        return { keepOpen: true }
      }
    }

    await refreshReadiness()
    setFormMode(null)
    setPageError("")
    return { keepOpen: false }
  }

  async function handleImageDelete(questionId) {
    const { question } = await deleteQuestionImage(quizId, questionId)
    setQuestions((current) =>
      current.map((item) => (item.id === question.id ? question : item)),
    )
    setFormMode((current) =>
      current?.question?.id === question.id
        ? { ...current, question }
        : current,
    )
    await refreshReadiness()
    return question
  }

  async function handleDelete(questionId) {
    setDeletingQuestion(questionId)
    setPageError("")

    try {
      const result = await deleteQuestion(quizId, questionId)
      setQuestions(result.questions)
      setConfirmingDelete(null)
      await refreshReadiness()

      if (formMode?.question?.id === questionId) {
        setFormMode(null)
      }
    } catch (error) {
      setPageError(error.message)
    } finally {
      setDeletingQuestion(null)
    }
  }

  async function moveQuestion(index, direction) {
    const targetIndex = index + direction

    if (targetIndex < 0 || targetIndex >= questions.length || reordering) {
      return
    }

    const reordered = [...questions]
    ;[reordered[index], reordered[targetIndex]] = [
      reordered[targetIndex],
      reordered[index],
    ]

    setReordering(true)
    setPageError("")

    try {
      const result = await reorderQuestions(
        quizId,
        reordered.map((question) => question.id),
      )
      setQuestions(result.questions)
      await refreshReadiness()
    } catch (error) {
      setPageError(error.message)
    } finally {
      setReordering(false)
    }
  }

  async function handlePublish() {
    try {
      const result = await publishQuiz(quizId)
      setQuiz(result.quiz)
      setReadiness(result.readiness)
      setReadinessError("")
      setFormMode(null)
      setConfirmingDelete(null)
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
    await refreshReadiness()
  }

  const published = quiz.status === "published"

  return (
    <QuizEditorLayout
      description={
        published
          ? "Опубликованные вопросы и правильные ответы доступны владельцу только для просмотра."
          : "Создавайте текстовые вопросы, отмечайте правильные ответы и меняйте порядок."
      }
      eyebrow={published ? "Просмотр вопросов" : "Редактор вопросов"}
      step="Вопросы"
      title={quiz.title}
    >
      <QuizReadinessPanel
        error={readinessError}
        loading={!readiness}
        onPublish={handlePublish}
        onUnpublish={handleUnpublish}
        quiz={quiz}
        readiness={readiness}
      />

      <div className="questions-toolbar">
        <div>
          <strong>{questionCountLabel(questions.length)}</strong>
          <span>Максимум 50 вопросов в одном квизе</span>
        </div>
        {!published && (
          <button
            className="button button--orange"
            disabled={questions.length >= 50 || Boolean(formMode)}
            onClick={() => setFormMode({ kind: "new" })}
            type="button"
          >
            Добавить вопрос
            <span aria-hidden="true">+</span>
          </button>
        )}
      </div>

      {pageError && (
        <p className="form-message form-message--error" role="alert">
          {pageError}
        </p>
      )}

      {!published && formMode && (
        <QuestionForm
          initialQuestion={formMode.question}
          initialMessage={formMode.message}
          key={
            formMode.kind === "edit"
              ? `edit-${formMode.question.id}`
              : "new-question"
          }
          onCancel={() => setFormMode(null)}
          onDeleteImage={handleImageDelete}
          onSubmit={handleSave}
        />
      )}

      {questions.length === 0 && !formMode && (
        <div className="questions-empty">
          <span aria-hidden="true">01</span>
          <h2>Начните с первого вопроса</h2>
          <p>
            Добавьте текст, от двух до шести вариантов и отметьте правильные ответы.
          </p>
          {!published && (
            <button
              className="button"
              onClick={() => setFormMode({ kind: "new" })}
              type="button"
            >
              Добавить вопрос
            </button>
          )}
        </div>
      )}

      {questions.length > 0 && (
        <div className="questions-list">
          {questions.map((question, index) => (
            <article className="question-card" key={question.id}>
              <div className="question-card__heading">
                <span className="question-card__number">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <div>
                  <span className="question-type">{typeLabels[question.type]}</span>
                  <h2>{question.text}</h2>
                </div>
              </div>

              {question.image && (
                <div className="question-card__image">
                  <img
                    alt={`Иллюстрация к вопросу «${question.text}»`}
                    loading="lazy"
                    src={question.image.url}
                  />
                </div>
              )}

              <ol className="question-card__options">
                {question.options.map((option) => (
                  <li
                    className={option.isCorrect ? "is-correct" : ""}
                    key={option.id}
                  >
                    <span aria-hidden="true">{option.isCorrect ? "✓" : "·"}</span>
                    {option.text}
                  </li>
                ))}
              </ol>

              {!published && confirmingDelete === question.id ? (
                <div className="question-card__confirm" role="group" aria-label="Подтверждение удаления">
                  <p>Удалить этот вопрос и все его варианты?</p>
                  <div>
                    <button
                      className="button button--danger button--compact"
                      disabled={deletingQuestion === question.id}
                      onClick={() => handleDelete(question.id)}
                      type="button"
                    >
                      {deletingQuestion === question.id ? "Удаляем…" : "Да, удалить"}
                    </button>
                    <button
                      className="button button--quiet button--compact"
                      disabled={deletingQuestion === question.id}
                      onClick={() => setConfirmingDelete(null)}
                      type="button"
                    >
                      Отмена
                    </button>
                  </div>
                </div>
              ) : !published ? (
                <div className="question-card__actions">
                  <div className="question-order-actions">
                    <button
                      aria-label="Переместить вопрос выше"
                      disabled={index === 0 || reordering}
                      onClick={() => moveQuestion(index, -1)}
                      type="button"
                    >
                      ↑
                    </button>
                    <button
                      aria-label="Переместить вопрос ниже"
                      disabled={index === questions.length - 1 || reordering}
                      onClick={() => moveQuestion(index, 1)}
                      type="button"
                    >
                      ↓
                    </button>
                  </div>
                  <button
                    className="button button--quiet button--compact"
                    disabled={Boolean(formMode)}
                    onClick={() => {
                      setFormMode({ kind: "edit", question })
                      window.scrollTo({ top: 0, behavior: "smooth" })
                    }}
                    type="button"
                  >
                    Редактировать
                  </button>
                  <button
                    className="quiz-delete"
                    disabled={Boolean(formMode)}
                    onClick={() => setConfirmingDelete(question.id)}
                    type="button"
                  >
                    Удалить
                  </button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}

      <div className="questions-footer">
        <a className="button button--quiet" href="/dashboard">
          Вернуться в кабинет
        </a>
        <a className="text-link" href={`/quizzes/${quizId}/edit`}>
          {published ? "Просмотреть метаданные" : "Редактировать метаданные"}
        </a>
      </div>
    </QuizEditorLayout>
  )
}
