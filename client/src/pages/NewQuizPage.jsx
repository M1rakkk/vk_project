import { useEffect } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import QuizEditorLayout from "../components/QuizEditorLayout.jsx"
import QuizForm from "../components/QuizForm.jsx"
import { createQuiz } from "../lib/quizzes.js"

export default function NewQuizPage() {
  const { loading, user } = useAuth()

  useEffect(() => {
    if (!loading && !user) {
      window.location.replace("/login?next=/quizzes/new")
    } else if (!loading && user?.role !== "organizer") {
      window.location.replace("/dashboard")
    }
  }, [loading, user])

  if (loading || !user || user.role !== "organizer") {
    return (
      <main className="route-loading" aria-live="polite">
        <span className="route-loading__mark">Q</span>
        <p>Открываем редактор…</p>
      </main>
    )
  }

  async function handleCreate(details) {
    await createQuiz(details)
    window.location.assign("/dashboard")
  }

  return (
    <QuizEditorLayout
      eyebrow="Новый квиз"
      title="Задайте основу квиза"
      description="Сохраните метаданные, затем добавьте вопросы и проверьте готовность к публикации."
    >
      <QuizForm onSubmit={handleCreate} submitLabel="Создать квиз" />
    </QuizEditorLayout>
  )
}
