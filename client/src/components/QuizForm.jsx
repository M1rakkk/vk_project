import { useState } from "react"
import { QUIZ_CATEGORIES } from "../lib/quizzes.js"

const DEFAULT_VALUES = {
  title: "",
  description: "",
  category: "Общее",
  rules: "",
  answerTimeSeconds: 30,
}

export default function QuizForm({
  initialValues = DEFAULT_VALUES,
  onSubmit,
  readOnly = false,
  submitLabel,
}) {
  const [form, setForm] = useState({
    title: initialValues.title ?? "",
    description: initialValues.description ?? "",
    category: initialValues.category ?? "Общее",
    rules: initialValues.rules ?? "",
    answerTimeSeconds: String(initialValues.answerTimeSeconds ?? 30),
  })
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)

  function updateField(event) {
    setForm((current) => ({
      ...current,
      [event.target.name]: event.target.value,
    }))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError("")
    setSaving(true)

    try {
      await onSubmit({
        ...form,
        answerTimeSeconds: Number(form.answerTimeSeconds),
      })
    } catch (requestError) {
      setError(requestError.message)
      setSaving(false)
    }
  }

  return (
    <form className="quiz-form" onSubmit={handleSubmit}>
      <div className="quiz-form__row quiz-form__row--wide">
        <label className="field">
          <span>Название</span>
          <input
            disabled={readOnly}
            maxLength="100"
            minLength="3"
            name="title"
            onChange={updateField}
            placeholder="Например, Музыкальная волна"
            required
            value={form.title}
          />
          <small>{form.title.length} / 100</small>
        </label>
      </div>

      <div className="quiz-form__row quiz-form__row--wide">
        <label className="field">
          <span>Краткое описание</span>
          <textarea
            disabled={readOnly}
            maxLength="500"
            name="description"
            onChange={updateField}
            placeholder="О чём этот квиз и для кого он создан"
            rows="4"
            value={form.description}
          />
          <small>{form.description.length} / 500</small>
        </label>
      </div>

      <div className="quiz-form__row">
        <label className="field">
          <span>Категория</span>
          <select
            disabled={readOnly}
            name="category"
            onChange={updateField}
            required
            value={form.category}
          >
            {QUIZ_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Время на вопрос, секунд</span>
          <input
            disabled={readOnly}
            inputMode="numeric"
            max="300"
            min="5"
            name="answerTimeSeconds"
            onChange={updateField}
            required
            step="1"
            type="number"
            value={form.answerTimeSeconds}
          />
          <small>От 5 до 300 секунд</small>
        </label>
      </div>

      <div className="quiz-form__row quiz-form__row--wide">
        <label className="field">
          <span>Правила</span>
          <textarea
            disabled={readOnly}
            maxLength="1500"
            name="rules"
            onChange={updateField}
            placeholder="Коротко объясните формат и порядок игры"
            rows="7"
            value={form.rules}
          />
          <small>{form.rules.length} / 1500</small>
        </label>
      </div>

      <div className="quiz-form__status">
        <span>Статус</span>
        <strong className={`quiz-status--${initialValues.status ?? "draft"}`}>
          {initialValues.status === "published" ? "Опубликован" : "Черновик"}
        </strong>
        <p>
          {readOnly
            ? "Опубликованные метаданные доступны только для просмотра."
            : "Поля статуса изменяются только через действие публикации."}
        </p>
      </div>

      {error && (
        <p className="form-message form-message--error" role="alert">
          {error}
        </p>
      )}

      <div className="quiz-form__actions">
        {!readOnly && (
          <button className="button" disabled={saving} type="submit">
            {saving ? "Сохраняем…" : submitLabel}
          </button>
        )}
        <a className="button button--quiet" href="/dashboard">
          {readOnly ? "Вернуться в кабинет" : "Отмена"}
        </a>
        {readOnly && initialValues.id && (
          <a
            className="text-link"
            href={`/quizzes/${initialValues.id}/questions`}
          >
            Просмотреть вопросы
          </a>
        )}
      </div>
    </form>
  )
}
