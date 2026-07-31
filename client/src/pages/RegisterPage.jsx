import { useEffect, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import AuthLayout from "../components/AuthLayout.jsx"

const roles = [
  {
    value: "organizer",
    label: "Организатор",
    description: "Создаёт квизы и проводит игры",
  },
  {
    value: "participant",
    label: "Участник",
    description: "Подключается, отвечает и смотрит историю",
  },
]

export default function RegisterPage() {
  const { loading, register, user } = useAuth()
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    role: "participant",
  })
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!loading && user) {
      window.location.replace("/dashboard")
    }
  }, [loading, user])

  function updateField(event) {
    setForm((current) => ({
      ...current,
      [event.target.name]: event.target.value,
    }))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError("")
    setSubmitting(true)

    try {
      await register(form)
    } catch (requestError) {
      setError(requestError.message)
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      eyebrow="Новый аккаунт"
      title="Выберите свою роль в QuizWave"
      description="Один аккаунт хранит ваши будущие квизы, игры и результаты."
    >
      <div className="auth-card__heading">
        <p className="eyebrow">Регистрация</p>
        <h2>Начните за минуту</h2>
        <p>
          Уже есть аккаунт? <a href="/login">Войдите</a>
        </p>
      </div>

      <form className="auth-form" onSubmit={handleSubmit}>
        <label className="field">
          <span>Имя</span>
          <input
            autoComplete="name"
            maxLength="100"
            name="name"
            onChange={updateField}
            placeholder="Как к вам обращаться"
            required
            value={form.name}
          />
        </label>

        <label className="field">
          <span>Email</span>
          <input
            autoComplete="email"
            name="email"
            onChange={updateField}
            placeholder="name@example.com"
            required
            type="email"
            value={form.email}
          />
        </label>

        <label className="field">
          <span>Пароль</span>
          <input
            autoComplete="new-password"
            maxLength="128"
            minLength="6"
            name="password"
            onChange={updateField}
            placeholder="Не менее 6 символов"
            required
            type="password"
            value={form.password}
          />
        </label>

        <fieldset className="role-fieldset">
          <legend>Роль</legend>
          <div className="role-options">
            {roles.map((role) => (
              <label
                className={`role-option ${
                  form.role === role.value ? "role-option--selected" : ""
                }`}
                key={role.value}
              >
                <input
                  checked={form.role === role.value}
                  name="role"
                  onChange={updateField}
                  type="radio"
                  value={role.value}
                />
                <span className="role-option__mark" aria-hidden="true" />
                <span>
                  <strong>{role.label}</strong>
                  <small>{role.description}</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {error && (
          <p className="form-message form-message--error" role="alert">
            {error}
          </p>
        )}

        <button className="button auth-form__submit" disabled={submitting} type="submit">
          {submitting ? "Создаём аккаунт…" : "Зарегистрироваться"}
          {!submitting && <span aria-hidden="true">→</span>}
        </button>
      </form>
    </AuthLayout>
  )
}
