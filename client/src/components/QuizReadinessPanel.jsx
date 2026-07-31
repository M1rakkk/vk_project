import { useState } from "react"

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

export default function QuizReadinessPanel({
  error,
  loading,
  onPublish,
  onUnpublish,
  quiz,
  readiness,
}) {
  const [confirmation, setConfirmation] = useState(null)
  const [actionError, setActionError] = useState("")
  const [busy, setBusy] = useState(false)
  const published = quiz.status === "published"

  async function runAction(action) {
    setBusy(true)
    setActionError("")

    try {
      await action()
      setConfirmation(null)
    } catch (requestError) {
      setActionError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className={`quiz-readiness${readiness?.ready ? " quiz-readiness--ready" : ""}`}
      aria-labelledby="quiz-readiness-title"
    >
      <div className="quiz-readiness__heading">
        <div>
          <p className="eyebrow">Проверка структуры</p>
          <h2 id="quiz-readiness-title">Готовность квиза</h2>
        </div>
        {readiness && (
          <span className={`quiz-status quiz-status--${quiz.status}`}>
            {published ? "Опубликован" : "Черновик"}
          </span>
        )}
      </div>

      {loading && (
        <p className="quiz-readiness__loading" aria-live="polite">
          Проверяем квиз…
        </p>
      )}

      {!loading && error && (
        <p className="form-message form-message--error" role="alert">
          {error}
        </p>
      )}

      {!loading && readiness && (
        <>
          <dl className="quiz-readiness__summary">
            <div>
              <dt>Вопросы</dt>
              <dd>{questionCountLabel(readiness.summary.questions_count)}</dd>
            </div>
            <div>
              <dt>С изображениями</dt>
              <dd>{readiness.summary.questions_with_images}</dd>
            </div>
          </dl>

          {readiness.ready ? (
            <p className="quiz-readiness__success">
              <span aria-hidden="true">✓</span>
              Квиз готов к публикации
            </p>
          ) : (
            <div className="quiz-readiness__issues">
              <strong>Что нужно исправить</strong>
              <ul>
                {readiness.issues.map((item, index) => (
                  <li key={`${item.code}-${item.question_id ?? "quiz"}-${index}`}>
                    {item.message}
                    {item.question_id
                      ? ` Вопрос №${item.question_id}.`
                      : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {actionError && (
            <p className="form-message form-message--error" role="alert">
              {actionError}
            </p>
          )}

          {confirmation === "publish" && (
            <div className="quiz-readiness__confirm" role="group" aria-label="Подтверждение публикации">
              <p>После публикации редактирование квиза будет недоступно.</p>
              <div>
                <button
                  className="button button--orange button--compact"
                  disabled={busy}
                  onClick={() => runAction(onPublish)}
                  type="button"
                >
                  {busy ? "Публикуем…" : "Да, опубликовать"}
                </button>
                <button
                  className="button button--quiet button--compact"
                  disabled={busy}
                  onClick={() => setConfirmation(null)}
                  type="button"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {confirmation === "unpublish" && (
            <div className="quiz-readiness__confirm" role="group" aria-label="Подтверждение возврата в черновик">
              <p>Вернуть квиз в черновик и снова разрешить редактирование?</p>
              <div>
                <button
                  className="button button--compact"
                  disabled={busy}
                  onClick={() => runAction(onUnpublish)}
                  type="button"
                >
                  {busy ? "Возвращаем…" : "Да, вернуть"}
                </button>
                <button
                  className="button button--quiet button--compact"
                  disabled={busy}
                  onClick={() => setConfirmation(null)}
                  type="button"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {!confirmation && (
            <div className="quiz-readiness__actions">
              {published ? (
                <button
                  className="button button--quiet"
                  onClick={() => setConfirmation("unpublish")}
                  type="button"
                >
                  Вернуть в черновик
                </button>
              ) : (
                <button
                  className="button button--orange"
                  disabled={!readiness.ready}
                  onClick={() => setConfirmation("publish")}
                  type="button"
                >
                  Опубликовать
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
