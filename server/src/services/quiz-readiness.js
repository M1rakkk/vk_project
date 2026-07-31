import {
  findQuizByOwner,
  findQuizRecordByOwner,
  markQuizDraft,
  markQuizPublished,
} from "../queries/quizzes.js"
import { listQuestionRecordsForReadiness } from "../queries/questions.js"
import { hasActiveRoomForQuiz } from "../queries/rooms.js"
import { isSafeQuestionImageFilename } from "../storage/question-images.js"
import { inspectQuestionImage } from "../validation/question-images.js"
import { validateQuizInput } from "../validation/quizzes.js"

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
])

function issue(code, message, questionId) {
  return {
    code,
    message,
    ...(questionId ? { question_id: questionId } : {}),
  }
}

function hasSequentialPositions(items) {
  return items.every((item, index) => item.position === index + 1)
}

function validateImage(question, storage, issues) {
  const metadata = [
    question.image_url,
    question.image_mime_type,
    question.image_size_bytes,
  ]
  const presentCount = metadata.filter((value) => value !== null).length

  if (presentCount === 0) {
    return false
  }

  if (presentCount !== metadata.length) {
    issues.push(
      issue(
        "IMAGE_METADATA_INCONSISTENT",
        "Метаданные изображения заполнены не полностью.",
        question.id,
      ),
    )
    return false
  }

  if (!isSafeQuestionImageFilename(question.image_url)) {
    issues.push(
      issue(
        "IMAGE_FILENAME_INVALID",
        "Изображение вопроса имеет недопустимое внутреннее имя.",
        question.id,
      ),
    )
    return false
  }

  if (!ALLOWED_IMAGE_MIME_TYPES.has(question.image_mime_type)) {
    issues.push(
      issue(
        "IMAGE_MIME_INVALID",
        "Изображение вопроса имеет неподдерживаемый формат.",
        question.id,
      ),
    )
    return false
  }

  let buffer

  try {
    buffer = storage.read(question.image_url)
  } catch {
    issues.push(
      issue(
        "IMAGE_FILE_UNAVAILABLE",
        "Не удалось проверить изображение вопроса.",
        question.id,
      ),
    )
    return false
  }

  if (!buffer) {
    issues.push(
      issue(
        "IMAGE_FILE_MISSING",
        "Файл изображения вопроса не найден.",
        question.id,
      ),
    )
    return false
  }

  if (
    !Number.isInteger(question.image_size_bytes) ||
    question.image_size_bytes !== buffer.length
  ) {
    issues.push(
      issue(
        "IMAGE_SIZE_MISMATCH",
        "Размер изображения не соответствует сохранённым метаданным.",
        question.id,
      ),
    )
    return false
  }

  const inspection = inspectQuestionImage(buffer)

  if (
    inspection.error ||
    inspection.format.mimeType !== question.image_mime_type
  ) {
    issues.push(
      issue(
        "IMAGE_CONTENT_INVALID",
        "Содержимое изображения не соответствует сохранённому формату.",
        question.id,
      ),
    )
    return false
  }

  return true
}

function validateQuestion(question, issues) {
  if (!["single", "multiple"].includes(question.answer_type)) {
    issues.push(
      issue(
        "QUESTION_TYPE_INVALID",
        "У вопроса выбран недопустимый тип ответа.",
        question.id,
      ),
    )
  }

  if (
    typeof question.text !== "string" ||
    question.text.trim().length < 3 ||
    question.text.trim().length > 500
  ) {
    issues.push(
      issue(
        "QUESTION_TEXT_INVALID",
        "Текст вопроса должен содержать от 3 до 500 символов.",
        question.id,
      ),
    )
  }

  if (question.options.length < 2 || question.options.length > 6) {
    issues.push(
      issue(
        "OPTION_COUNT_INVALID",
        "У вопроса должно быть от 2 до 6 вариантов ответа.",
        question.id,
      ),
    )
  }

  if (!hasSequentialPositions(question.options)) {
    issues.push(
      issue(
        "OPTION_POSITIONS_INVALID",
        "Позиции вариантов ответа должны идти последовательно.",
        question.id,
      ),
    )
  }

  const validOptionTexts = question.options.every(
    (option) =>
      typeof option.text === "string" &&
      option.text.trim().length >= 1 &&
      option.text.trim().length <= 200,
  )

  if (!validOptionTexts) {
    issues.push(
      issue(
        "OPTION_TEXT_INVALID",
        "Тексты вариантов ответа должны быть заполнены.",
        question.id,
      ),
    )
  }

  const normalizedTexts = question.options.map((option) =>
    typeof option.text === "string"
      ? option.text.trim().toLocaleLowerCase("ru-RU")
      : "",
  )

  if (new Set(normalizedTexts).size !== normalizedTexts.length) {
    issues.push(
      issue(
        "DUPLICATE_OPTIONS",
        "Варианты ответа не должны повторяться.",
        question.id,
      ),
    )
  }

  const correctCount = question.options.filter(
    (option) => option.is_correct === 1,
  ).length

  if (question.answer_type === "single" && correctCount !== 1) {
    issues.push(
      issue(
        "SINGLE_CORRECT_COUNT_INVALID",
        "У вопроса с одиночным выбором должен быть ровно один правильный ответ.",
        question.id,
      ),
    )
  }

  if (question.answer_type === "multiple" && correctCount < 2) {
    issues.push(
      issue(
        "MULTIPLE_CORRECT_COUNT_INVALID",
        "У вопроса с множественным выбором должно быть минимум два правильных ответа.",
        question.id,
      ),
    )
  }
}

export function checkQuizReadiness({
  database,
  ownerId,
  quizId,
  storage,
}) {
  const quiz = findQuizRecordByOwner(database, quizId, ownerId)

  if (!quiz) {
    return null
  }

  const questions = listQuestionRecordsForReadiness(database, quizId)
  const issues = []
  let questionsWithImages = 0
  const metadataValidation = validateQuizInput({
    title: quiz.title,
    description: quiz.description,
    category: quiz.category,
    rules: quiz.rules,
    answerTimeSeconds: quiz.answer_time_seconds,
  })

  if (metadataValidation.error) {
    issues.push(
      issue(
        "QUIZ_METADATA_INVALID",
        "Метаданные квиза не соответствуют правилам заполнения.",
      ),
    )
  }

  if (questions.length === 0) {
    issues.push(
      issue("NO_QUESTIONS", "Добавьте хотя бы один вопрос."),
    )
  }

  if (questions.length > 50) {
    issues.push(
      issue(
        "TOO_MANY_QUESTIONS",
        "В квизе может быть не более 50 вопросов.",
      ),
    )
  }

  if (!hasSequentialPositions(questions)) {
    issues.push(
      issue(
        "QUESTION_POSITIONS_INVALID",
        "Позиции вопросов должны идти последовательно.",
      ),
    )
  }

  for (const question of questions) {
    validateQuestion(question, issues)

    if (validateImage(question, storage, issues)) {
      questionsWithImages += 1
    }
  }

  return {
    ready: issues.length === 0,
    summary: {
      questions_count: questions.length,
      questions_with_images: questionsWithImages,
    },
    issues,
  }
}

export function publishQuiz({
  database,
  ownerId,
  quizId,
  storage,
}) {
  const publish = database.transaction(() => {
    const quiz = findQuizByOwner(database, quizId, ownerId)

    if (!quiz) {
      return { state: "not-found" }
    }

    if (quiz.status === "published") {
      return { state: "already-published" }
    }

    const readiness = checkQuizReadiness({
      database,
      ownerId,
      quizId,
      storage,
    })

    if (!readiness.ready) {
      return { state: "not-ready", readiness }
    }

    return {
      state: "published",
      quiz: markQuizPublished(database, quizId, ownerId),
      readiness,
    }
  })

  return publish.immediate()
}

export function unpublishQuiz({ database, ownerId, quizId }) {
  const unpublish = database.transaction(() => {
    const quiz = findQuizByOwner(database, quizId, ownerId)

    if (!quiz) {
      return { state: "not-found" }
    }

    if (quiz.status !== "published") {
      return { state: "not-published" }
    }

    if (hasActiveRoomForQuiz(database, quizId)) {
      return { state: "active-room" }
    }

    return {
      state: "draft",
      quiz: markQuizDraft(database, quizId, ownerId),
    }
  })

  return unpublish.immediate()
}
