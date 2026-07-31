import { useEffect, useRef, useState } from "react"

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"]
const MAX_IMAGE_SIZE = 5 * 1024 * 1024

let optionKey = 0

function nextOptionKey() {
  optionKey += 1
  return `option-${optionKey}`
}

function createInitialOptions(question) {
  if (question?.options?.length) {
    return question.options.map((option) => ({
      key: `stored-option-${option.id}`,
      text: option.text,
      isCorrect: option.isCorrect,
    }))
  }

  return [
    { key: nextOptionKey(), text: "", isCorrect: true },
    { key: nextOptionKey(), text: "", isCorrect: false },
  ]
}

export default function QuestionForm({
  initialQuestion,
  initialMessage = "",
  onCancel,
  onDeleteImage,
  onSubmit,
}) {
  const [text, setText] = useState(initialQuestion?.text ?? "")
  const [type, setType] = useState(initialQuestion?.type ?? "single_choice")
  const [options, setOptions] = useState(() =>
    createInitialOptions(initialQuestion),
  )
  const [error, setError] = useState(initialMessage)
  const [saving, setSaving] = useState(false)
  const [savedImage, setSavedImage] = useState(initialQuestion?.image ?? null)
  const [selectedImage, setSelectedImage] = useState(null)
  const [previewUrl, setPreviewUrl] = useState("")
  const [confirmingImageDelete, setConfirmingImageDelete] = useState(false)
  const [imageBusy, setImageBusy] = useState(false)
  const imageInputRef = useRef(null)

  const editing = Boolean(initialQuestion)

  useEffect(
    () => () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl)
      }
    },
    [previewUrl],
  )

  function changeType(event) {
    const nextType = event.target.value
    setType(nextType)

    if (nextType === "single_choice") {
      setOptions((current) => {
        const selectedIndex = current.findIndex((option) => option.isCorrect)
        const keptIndex = selectedIndex === -1 ? 0 : selectedIndex

        return current.map((option, index) => ({
          ...option,
          isCorrect: index === keptIndex,
        }))
      })
    }
  }

  function updateOption(index, changes) {
    setOptions((current) =>
      current.map((option, optionIndex) =>
        optionIndex === index ? { ...option, ...changes } : option,
      ),
    )
  }

  function selectCorrectOption(index) {
    if (type === "single_choice") {
      setOptions((current) =>
        current.map((option, optionIndex) => ({
          ...option,
          isCorrect: optionIndex === index,
        })),
      )
      return
    }

    updateOption(index, { isCorrect: !options[index].isCorrect })
  }

  function addOption() {
    if (options.length >= 6) {
      return
    }

    setOptions((current) => [
      ...current,
      { key: nextOptionKey(), text: "", isCorrect: false },
    ])
  }

  function removeOption(index) {
    if (options.length <= 2) {
      return
    }

    setOptions((current) => {
      const remaining = current.filter((_, optionIndex) => optionIndex !== index)

      if (
        type === "single_choice" &&
        !remaining.some((option) => option.isCorrect)
      ) {
        remaining[0] = { ...remaining[0], isCorrect: true }
      }

      return remaining
    })
  }

  function clearSelectedImage() {
    setSelectedImage(null)
    setPreviewUrl("")

    if (imageInputRef.current) {
      imageInputRef.current.value = ""
    }
  }

  function selectImage(event) {
    const file = event.target.files?.[0]
    setError("")

    if (!file) {
      clearSelectedImage()
      return
    }

    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      clearSelectedImage()
      setError("Разрешены только изображения JPEG, PNG и WebP.")
      return
    }

    if (file.size > MAX_IMAGE_SIZE) {
      clearSelectedImage()
      setError("Изображение не должно превышать 5 МБ.")
      return
    }

    setSelectedImage(file)
    setPreviewUrl(URL.createObjectURL(file))
    setConfirmingImageDelete(false)
  }

  async function handleImageDelete() {
    if (!initialQuestion?.id || !onDeleteImage) {
      return
    }

    setImageBusy(true)
    setError("")

    try {
      const question = await onDeleteImage(initialQuestion.id)
      setSavedImage(question.image)
      setConfirmingImageDelete(false)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setImageBusy(false)
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError("")
    setSaving(true)

    try {
      const result = await onSubmit(
        {
          text,
          type,
          options: options.map((option) => ({
            text: option.text,
            isCorrect: option.isCorrect,
          })),
        },
        selectedImage,
      )

      if (result?.keepOpen) {
        setSaving(false)
      }
    } catch (requestError) {
      setError(requestError.message)
      setSaving(false)
    }
  }

  return (
    <form className="question-form" onSubmit={handleSubmit}>
      <div className="question-form__heading">
        <div>
          <p className="eyebrow">{editing ? "Редактирование" : "Новый вопрос"}</p>
          <h2>{editing ? "Измените вопрос" : "Добавьте вопрос"}</h2>
        </div>
        <span>{options.length} / 6 вариантов</span>
      </div>

      <label className="field">
        <span>Текст вопроса</span>
        <textarea
          maxLength="500"
          minLength="3"
          onChange={(event) => setText(event.target.value)}
          placeholder="Например, какой язык работает в браузере?"
          required
          rows="4"
          value={text}
        />
        <small>{text.length} / 500</small>
      </label>

      <section className="question-image-field" aria-labelledby="question-image-title">
        <div className="question-image-field__heading">
          <div>
            <h3 id="question-image-title">Изображение вопроса</h3>
            <p>Необязательно · JPEG, PNG или WebP · до 5 МБ</p>
          </div>
          <input
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            onChange={selectImage}
            ref={imageInputRef}
            type="file"
          />
          <button
            className="button button--quiet button--compact"
            disabled={saving || imageBusy}
            onClick={() => imageInputRef.current?.click()}
            type="button"
          >
            {selectedImage || savedImage
              ? "Заменить изображение"
              : "Выбрать изображение"}
          </button>
        </div>

        {(previewUrl || savedImage) && (
          <div className="question-image-preview">
            <img
              alt={`Иллюстрация к вопросу «${text || "Новый вопрос"}»`}
              src={previewUrl || savedImage.url}
            />
            <div>
              <strong>
                {selectedImage
                  ? selectedImage.name
                  : "Сохранённое изображение"}
              </strong>
              <span>
                {selectedImage
                  ? `${Math.max(1, Math.round(selectedImage.size / 1024))} КБ`
                  : `${Math.max(1, Math.round(savedImage.size / 1024))} КБ`}
              </span>
              {selectedImage ? (
                <button
                  className="quiz-delete"
                  disabled={saving || imageBusy}
                  onClick={clearSelectedImage}
                  type="button"
                >
                  Отменить выбор
                </button>
              ) : confirmingImageDelete ? (
                <div className="question-image-preview__confirm" role="group" aria-label="Подтверждение удаления изображения">
                  <p>Удалить изображение вопроса?</p>
                  <button
                    className="button button--danger button--compact"
                    disabled={imageBusy}
                    onClick={handleImageDelete}
                    type="button"
                  >
                    {imageBusy ? "Удаляем…" : "Да, удалить"}
                  </button>
                  <button
                    className="button button--quiet button--compact"
                    disabled={imageBusy}
                    onClick={() => setConfirmingImageDelete(false)}
                    type="button"
                  >
                    Отмена
                  </button>
                </div>
              ) : (
                <button
                  className="quiz-delete"
                  disabled={saving || imageBusy}
                  onClick={() => setConfirmingImageDelete(true)}
                  type="button"
                >
                  Удалить изображение
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      <label className="field">
        <span>Тип ответа</span>
        <select onChange={changeType} value={type}>
          <option value="single_choice">Один правильный ответ</option>
          <option value="multiple_choice">Несколько правильных ответов</option>
        </select>
        <small>
          {type === "single_choice"
            ? "Отметьте ровно один вариант"
            : "Отметьте минимум два варианта"}
        </small>
      </label>

      <fieldset className="question-options">
        <legend>Варианты ответа</legend>
        <div className="question-options__list">
          {options.map((option, index) => (
            <div className="question-option-row" key={option.key}>
              <label
                className={`correct-toggle${option.isCorrect ? " correct-toggle--selected" : ""}`}
                title="Правильный ответ"
              >
                <input
                  checked={option.isCorrect}
                  name={type === "single_choice" ? "correct-option" : undefined}
                  onChange={() => selectCorrectOption(index)}
                  type={type === "single_choice" ? "radio" : "checkbox"}
                />
                <span aria-hidden="true">{option.isCorrect ? "✓" : ""}</span>
                <span className="sr-only">
                  Вариант {index + 1} правильный
                </span>
              </label>
              <label className="field question-option-row__field">
                <span>Вариант {index + 1}</span>
                <input
                  maxLength="200"
                  onChange={(event) =>
                    updateOption(index, { text: event.target.value })
                  }
                  placeholder="Текст варианта"
                  required
                  value={option.text}
                />
              </label>
              <button
                aria-label={`Удалить вариант ${index + 1}`}
                className="question-option-row__remove"
                disabled={options.length <= 2}
                onClick={() => removeOption(index)}
                type="button"
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button
          className="question-options__add"
          disabled={options.length >= 6}
          onClick={addOption}
          type="button"
        >
          + Добавить вариант
        </button>
      </fieldset>

      {error && (
        <p className="form-message form-message--error" role="alert">
          {error}
        </p>
      )}

      <div className="quiz-form__actions">
        <button className="button" disabled={saving || imageBusy} type="submit">
          {saving
            ? "Сохраняем…"
            : editing
              ? "Сохранить вопрос"
              : "Добавить вопрос"}
        </button>
        <button
          className="button button--quiet"
          disabled={saving || imageBusy}
          onClick={onCancel}
          type="button"
        >
          Отмена
        </button>
      </div>
    </form>
  )
}
