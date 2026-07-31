export const QUESTION_TYPES = ["single_choice", "multiple_choice"]

const ALLOWED_QUESTION_FIELDS = new Set(["text", "type", "options"])
const ALLOWED_OPTION_FIELDS = new Set(["text", "isCorrect"])
const ALLOWED_REORDER_FIELDS = new Set(["questionIds"])

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function findUnknownField(object, allowedFields) {
  return Object.keys(object).find((key) => !allowedFields.has(key))
}

export function validateQuestionInput(input) {
  if (!isPlainObject(input)) {
    return { error: "Передайте данные вопроса в виде объекта." }
  }

  const unknownField = findUnknownField(input, ALLOWED_QUESTION_FIELDS)

  if (unknownField) {
    return { error: `Поле «${unknownField}» нельзя передавать.` }
  }

  if (typeof input.text !== "string") {
    return { error: "Текст вопроса должен быть текстом." }
  }

  const text = input.text.trim()

  if (text.length < 3 || text.length > 500) {
    return { error: "Текст вопроса должен содержать от 3 до 500 символов." }
  }

  if (!QUESTION_TYPES.includes(input.type)) {
    return { error: "Выберите одиночный или множественный тип ответа." }
  }

  if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 6) {
    return { error: "Добавьте от 2 до 6 вариантов ответа." }
  }

  const options = []

  for (const [index, option] of input.options.entries()) {
    if (!isPlainObject(option)) {
      return { error: `Вариант ${index + 1} должен быть объектом.` }
    }

    const unknownOptionField = findUnknownField(option, ALLOWED_OPTION_FIELDS)

    if (unknownOptionField) {
      return {
        error: `Поле «${unknownOptionField}» нельзя передавать в варианте ответа.`,
      }
    }

    if (typeof option.text !== "string") {
      return { error: `Текст варианта ${index + 1} должен быть текстом.` }
    }

    const optionText = option.text.trim()

    if (optionText.length < 1 || optionText.length > 200) {
      return {
        error: `Текст варианта ${index + 1} должен содержать от 1 до 200 символов.`,
      }
    }

    if (typeof option.isCorrect !== "boolean") {
      return {
        error: `Для варианта ${index + 1} укажите, является ли он правильным.`,
      }
    }

    options.push({
      text: optionText,
      isCorrect: option.isCorrect,
    })
  }

  const normalizedTexts = options.map((option) =>
    option.text.toLocaleLowerCase("ru-RU"),
  )

  if (new Set(normalizedTexts).size !== normalizedTexts.length) {
    return { error: "Варианты ответа не должны повторяться." }
  }

  const correctCount = options.filter((option) => option.isCorrect).length

  if (input.type === "single_choice" && correctCount !== 1) {
    return { error: "Для одиночного выбора отметьте ровно один правильный ответ." }
  }

  if (input.type === "multiple_choice" && correctCount < 2) {
    return {
      error: "Для множественного выбора отметьте минимум два правильных ответа.",
    }
  }

  return {
    data: {
      text,
      type: input.type,
      options,
    },
  }
}

export function validateQuestionOrder(input) {
  if (!isPlainObject(input)) {
    return { error: "Передайте порядок вопросов в виде объекта." }
  }

  const unknownField = findUnknownField(input, ALLOWED_REORDER_FIELDS)

  if (unknownField) {
    return { error: `Поле «${unknownField}» нельзя передавать.` }
  }

  if (
    !Array.isArray(input.questionIds) ||
    input.questionIds.length < 1 ||
    input.questionIds.length > 50
  ) {
    return { error: "Передайте полный список идентификаторов вопросов." }
  }

  if (
    input.questionIds.some(
      (id) => !Number.isSafeInteger(id) || id < 1,
    )
  ) {
    return { error: "Идентификаторы вопросов должны быть положительными целыми числами." }
  }

  if (new Set(input.questionIds).size !== input.questionIds.length) {
    return { error: "Идентификаторы вопросов не должны повторяться." }
  }

  return { data: { questionIds: input.questionIds } }
}
