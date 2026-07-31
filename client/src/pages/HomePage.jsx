import { useEffect, useState } from "react"
import SiteHeader from "../components/SiteHeader.jsx"

const features = [
  {
    number: "01",
    title: "Соберите",
    text: "Текст, изображения, один или несколько правильных ответов.",
  },
  {
    number: "02",
    title: "Запустите",
    text: "Участники входят по короткому коду и получают вопрос одновременно.",
  },
  {
    number: "03",
    title: "Увидьте волну",
    text: "Баллы, итоговый рейтинг и история остаются в одном месте.",
  },
]

export default function HomePage() {
  const [roomCode, setRoomCode] = useState("")
  const [connection, setConnection] = useState("Подключаем сервер")

  useEffect(() => {
    fetch("/api/health")
      .then((response) => {
        if (!response.ok) {
          throw new Error("Server unavailable")
        }
        return response.json()
      })
      .then(() => setConnection("Сервер готов"))
      .catch(() => setConnection("Сервер будет доступен после запуска"))

  }, [])

  function joinRoom(event) {
    event.preventDefault()
    const normalizedCode = roomCode.replace(/\D/g, "").slice(0, 6)
    window.location.assign(normalizedCode ? `/join?code=${normalizedCode}` : "/join")
  }

  return (
    <div className="page-shell">
      <SiteHeader />

      <main>
        <section className="hero">
          <div className="hero__copy">
            <p className="eyebrow">
              <span className="eyebrow__dot" />
              Живые учебные квизы
            </p>
            <h1>
              Вопросы, которые собирают всех
              <span> в одну волну.</span>
            </h1>
            <p className="hero__lead">
              Создайте квиз, поделитесь кодом и наблюдайте, как ответы превращаются
              в общий ритм группы.
            </p>
            <div className="hero__actions">
              <a className="button" href="/register">
                Создать первый квиз
                <span aria-hidden="true">→</span>
              </a>
              <a className="text-link" href="/login">
                У меня уже есть аккаунт
              </a>
            </div>
            <div className="connection-note">
              <span className="connection-note__pulse" />
              {connection}
            </div>
          </div>

          <div className="hero__demo" aria-label="Пример вопроса QuizWave">
            <div className="demo-card">
              <div className="demo-card__topline">
                <span className="live-pill">
                  <span />
                  Live
                </span>
                <span className="question-count">Вопрос 3 / 8</span>
              </div>
              <div className="timer" aria-label="Осталось 18 секунд">
                <span style={{ width: "72%" }} />
              </div>
              <p className="demo-card__category">Технологии · 18 сек</p>
              <h2>Что помогает сайту обновляться без перезагрузки страницы?</h2>
              <div className="answer-grid">
                <div className="answer-card answer-card--selected">
                  <span>A</span>
                  WebSocket
                </div>
                <div className="answer-card">
                  <span>B</span>
                  Архив ZIP
                </div>
                <div className="answer-card">
                  <span>C</span>
                  PDF
                </div>
                <div className="answer-card">
                  <span>D</span>
                  Таблица CSV
                </div>
              </div>
              <div className="demo-card__footer">
                <div className="avatars" aria-label="В комнате 24 участника">
                  <span>М</span>
                  <span>А</span>
                  <span>К</span>
                  <strong>+21</strong>
                </div>
                <span>Ответили 16 из 24</span>
              </div>
            </div>
            <div className="orange-orbit" aria-hidden="true" />
            <div className="blue-orbit" aria-hidden="true" />
          </div>
        </section>

        <section className="join-strip" aria-labelledby="join-title">
          <div>
            <p className="eyebrow eyebrow--light">Уже пригласили?</p>
            <h2 id="join-title">Подключайтесь к комнате</h2>
          </div>
          <form className="join-form" onSubmit={joinRoom}>
            <label className="sr-only" htmlFor="room-code">
              Код комнаты
            </label>
            <input
              id="room-code"
              inputMode="numeric"
              maxLength="6"
              onChange={(event) =>
                setRoomCode(event.target.value.replace(/\D/g, "").slice(0, 6))
              }
              placeholder="000 000"
              value={roomCode}
            />
            <button className="button button--orange" type="submit">
              Войти
            </button>
          </form>
        </section>

        <section className="features" id="features">
          <div className="section-heading">
            <p className="eyebrow">От идеи до результата</p>
            <h2>Простой путь для ведущего и группы</h2>
          </div>
          <div className="feature-grid">
            {features.map((feature) => (
              <article className="feature-card" key={feature.number}>
                <span>{feature.number}</span>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <span>QuizWave</span>
        <p>Первая волна проекта · учебный MVP</p>
      </footer>
    </div>
  )
}
