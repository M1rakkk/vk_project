import { useEffect, useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import SiteHeader from "../components/SiteHeader.jsx"
import {
  joinRoom,
  normalizeRoomCode,
  ROOM_CODE_PATTERN,
} from "../lib/rooms.js"

export default function JoinRoomPage() {
  const { loading, user } = useAuth()
  const [code, setCode] = useState("")
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!loading && !user) {
      window.location.replace("/login?next=/join")
      return
    }

    if (!loading && user?.role !== "participant") {
      window.location.replace("/dashboard")
    }
  }, [loading, user])

  if (loading || !user || user.role !== "participant") {
    return (
      <main className="route-loading" aria-live="polite">
        <span className="route-loading__mark">Q</span>
        <p>Открываем подключение…</p>
      </main>
    )
  }

  async function handleSubmit(event) {
    event.preventDefault()
    const normalizedCode = normalizeRoomCode(code)
    setCode(normalizedCode)
    setError("")

    if (!ROOM_CODE_PATTERN.test(normalizedCode)) {
      setError("Введите шестизначный код комнаты без I, O, 0 и 1.")
      return
    }

    setSubmitting(true)

    try {
      const result = await joinRoom(normalizedCode)
      window.location.assign(`/rooms/${result.room.code}`)
    } catch (requestError) {
      setError(requestError.message)
      setSubmitting(false)
    }
  }

  return (
    <div className="page-shell join-room-page">
      <SiteHeader />
      <main className="join-room">
        <section className="join-room__intro">
          <p className="eyebrow">Подключение к квизу</p>
          <h1>Введите код комнаты</h1>
          <p>
            Код состоит из шести символов. Его покажет организатор после
            создания комнаты ожидания.
          </p>
        </section>

        <form className="room-code-form" onSubmit={handleSubmit}>
          <label htmlFor="room-code">Код комнаты</label>
          <input
            autoComplete="off"
            autoFocus
            id="room-code"
            inputMode="text"
            maxLength={6}
            onChange={(event) => {
              setCode(normalizeRoomCode(event.target.value))
              setError("")
            }}
            placeholder="7KM3QP"
            spellCheck="false"
            value={code}
          />
          <small>Допустимы латинские буквы и цифры 2–9.</small>

          {error && (
            <p className="form-message form-message--error" role="alert">
              {error}
            </p>
          )}

          <button
            className="button button--orange"
            disabled={submitting}
            type="submit"
          >
            {submitting ? "Подключаем…" : "Присоединиться к квизу"}
          </button>
          <a className="text-link" href="/dashboard">
            Вернуться в кабинет
          </a>
        </form>
      </main>
    </div>
  )
}
