import { useEffect, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import AuthLayout from "../components/AuthLayout.jsx"

export default function LoginPage() {
  const { loading, login, user } = useAuth()
  const [form, setForm] = useState({ email: "", password: "" })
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
      await login(form)
    } catch (requestError) {
      setError(requestError.message)
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      eyebrow="С возвращением"
      title="Продолжим с вашей волны"
      description="Войдите, чтобы открыть кабинет, историю и будущие квизы."
    >
      <div className="auth-card__heading">
        <p className="eyebrow">Вход в QuizWave</p>
        <h2>Рады видеть снова</h2>
        <p>
          Нет аккаунта? <a href="/register">Зарегистрируйтесь</a>
        </p>
      </div>

      <form className="auth-form" onSubmit={handleSubmit}>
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
            autoComplete="current-password"
            minLength="6"
            name="password"
            onChange={updateField}
            placeholder="Не менее 6 символов"
            required
            type="password"
            value={form.password}
          />
        </label>

        {error && (
          <p className="form-message form-message--error" role="alert">
            {error}
          </p>
        )}

        <button className="button auth-form__submit" disabled={submitting} type="submit">
          {submitting ? "Входим…" : "Войти"}
          {!submitting && <span aria-hidden="true">→</span>}
        </button>
      </form>
    </AuthLayout>
  )
}
