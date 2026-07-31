export const QUIZ_CATEGORIES = [
  "Общее",
  "IT",
  "Кино",
  "Музыка",
  "История",
  "Другое",
]

const ALLOWED_FIELDS = new Set([
  "title",
  "description",
  "category",
  "rules",
  "answerTimeSeconds",
])

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function hasOwn(object, key) {
  return Object.hasOwn(object, key)
}

function validateText(value, { fieldName, maximum, minimum = 0, required = false }) {
  if (typeof value !== "string") {
    return { error: `${fieldName} должно быть текстом.` }
  }

  const normalized = value.trim()

  if (required && normalized.length === 0) {
    return { error: `${fieldName} обязательно.` }
  }

  if (normalized.length < minimum || normalized.length > maximum) {
    return {
      error: `${fieldName} должно содержать от ${minimum} до ${maximum} символов.`,
    }
  }

  return { value: normalized }
}

export function validateQuizInput(input, { partial = false } = {}) {
  if (!isPlainObject(input)) {
    return { error: "Передайте данные квиза в виде объекта." }
  }

  const inputKeys = Object.keys(input)
  const unknownField = inputKeys.find((key) => !ALLOWED_FIELDS.has(key))

  if (unknownField) {
    return { error: `Поле «${unknownField}» нельзя передавать.` }
  }

  if (partial && inputKeys.length === 0) {
    return { error: "Укажите хотя бы одно поле для изменения." }
  }

  const data = {}

  if (!partial || hasOwn(input, "title")) {
    const title = validateText(input.title, {
      fieldName: "Название",
      minimum: 3,
      maximum: 100,
      required: true,
    })

    if (title.error) {
      return { error: title.error }
    }

    data.title = title.value
  }

  if (!partial || hasOwn(input, "description")) {
    const description = validateText(
      hasOwn(input, "description") ? input.description : "",
      {
        fieldName: "Описание",
        maximum: 500,
      },
    )

    if (description.error) {
      return { error: description.error }
    }

    data.description = description.value
  }

  if (!partial || hasOwn(input, "category")) {
    if (
      typeof input.category !== "string" ||
      !QUIZ_CATEGORIES.includes(input.category)
    ) {
      return { error: "Выберите категорию из списка." }
    }

    data.category = input.category
  }

  if (!partial || hasOwn(input, "rules")) {
    const rules = validateText(hasOwn(input, "rules") ? input.rules : "", {
      fieldName: "Правила",
      maximum: 1500,
    })

    if (rules.error) {
      return { error: rules.error }
    }

    data.rules = rules.value
  }

  if (!partial || hasOwn(input, "answerTimeSeconds")) {
    const answerTimeSeconds = hasOwn(input, "answerTimeSeconds")
      ? input.answerTimeSeconds
      : 30

    if (
      !Number.isInteger(answerTimeSeconds) ||
      answerTimeSeconds < 5 ||
      answerTimeSeconds > 300
    ) {
      return { error: "Время ответа должно быть целым числом от 5 до 300 секунд." }
    }

    data.answerTimeSeconds = answerTimeSeconds
  }

  return { data }
}
