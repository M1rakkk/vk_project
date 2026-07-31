const questionSelect = `
  SELECT
    id,
    quiz_id,
    text,
    image_url,
    image_mime_type,
    image_size_bytes,
    answer_type,
    position,
    created_at,
    updated_at
  FROM questions
`

function toStorageType(type) {
  return type === "multiple_choice" ? "multiple" : "single"
}

function toApiType(type) {
  return type === "multiple" ? "multiple_choice" : "single_choice"
}

function mapOption(row) {
  return {
    id: row.id,
    text: row.text,
    isCorrect: row.is_correct === 1,
    position: row.position,
  }
}

function mapQuestion(row, options = []) {
  if (!row) {
    return null
  }

  return {
    id: row.id,
    quizId: row.quiz_id,
    text: row.text,
    type: toApiType(row.answer_type),
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    image:
      typeof row.image_url === "string" &&
      typeof row.image_mime_type === "string" &&
      Number.isInteger(row.image_size_bytes)
        ? {
            url: `/api/quizzes/${row.quiz_id}/questions/${row.id}/image`,
            mime_type: row.image_mime_type,
            size: row.image_size_bytes,
          }
        : null,
    options,
  }
}

function listOptions(database, questionIds) {
  if (questionIds.length === 0) {
    return new Map()
  }

  const placeholders = questionIds.map(() => "?").join(", ")
  const rows = database
    .prepare(
      `SELECT id, question_id, text, is_correct, position
       FROM options
       WHERE question_id IN (${placeholders})
       ORDER BY question_id, position, id`,
    )
    .all(...questionIds)
  const optionsByQuestion = new Map()

  for (const row of rows) {
    const options = optionsByQuestion.get(row.question_id) ?? []
    options.push(mapOption(row))
    optionsByQuestion.set(row.question_id, options)
  }

  return optionsByQuestion
}

export function listQuestions(database, quizId) {
  const rows = database
    .prepare(
      `${questionSelect}
       WHERE quiz_id = ?
       ORDER BY position, id`,
    )
    .all(quizId)
  const optionsByQuestion = listOptions(
    database,
    rows.map((row) => row.id),
  )

  return rows.map((row) =>
    mapQuestion(row, optionsByQuestion.get(row.id) ?? []),
  )
}

export function findQuestion(database, quizId, questionId) {
  const row = database
    .prepare(
      `${questionSelect}
       WHERE id = ? AND quiz_id = ?`,
    )
    .get(questionId, quizId)

  if (!row) {
    return null
  }

  return mapQuestion(
    row,
    [...listOptions(database, [row.id]).values()][0] ?? [],
  )
}

export function findQuestionImage(database, quizId, questionId) {
  const row = database
    .prepare(
      `SELECT
         image_url AS filename,
         image_mime_type AS mime_type,
         image_size_bytes AS size
       FROM questions
       WHERE id = ? AND quiz_id = ?`,
    )
    .get(questionId, quizId)

  if (!row) {
    return null
  }

  return {
    filename: row.filename,
    mimeType: row.mime_type,
    size: row.size,
  }
}

export function setQuestionImage(database, quizId, questionId, image) {
  const result = database
    .prepare(
      `UPDATE questions
       SET
         image_url = ?,
         image_mime_type = ?,
         image_size_bytes = ?,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND quiz_id = ?`,
    )
    .run(
      image.filename,
      image.mimeType,
      image.size,
      questionId,
      quizId,
    )

  return result.changes === 1
}

export function clearQuestionImage(database, quizId, questionId) {
  const result = database
    .prepare(
      `UPDATE questions
       SET
         image_url = NULL,
         image_mime_type = NULL,
         image_size_bytes = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND quiz_id = ?`,
    )
    .run(questionId, quizId)

  return result.changes === 1
}

export function listQuestionImageFilenames(database, quizId) {
  return database
    .prepare(
      `SELECT image_url AS filename
       FROM questions
       WHERE quiz_id = ? AND image_url IS NOT NULL`,
    )
    .all(quizId)
    .map((row) => row.filename)
}

export function listQuestionRecordsForReadiness(database, quizId) {
  const questions = database
    .prepare(
      `SELECT
         id,
         text,
         image_url,
         image_mime_type,
         image_size_bytes,
         answer_type,
         position
       FROM questions
       WHERE quiz_id = ?
       ORDER BY position, id`,
    )
    .all(quizId)
  const options = database
    .prepare(
      `SELECT
         options.question_id,
         options.text,
         options.is_correct,
         options.position
       FROM options
       INNER JOIN questions ON questions.id = options.question_id
       WHERE questions.quiz_id = ?
       ORDER BY options.question_id, options.position, options.id`,
    )
    .all(quizId)
  const optionsByQuestion = new Map()

  for (const option of options) {
    const current = optionsByQuestion.get(option.question_id) ?? []
    current.push(option)
    optionsByQuestion.set(option.question_id, current)
  }

  return questions.map((question) => ({
    ...question,
    options: optionsByQuestion.get(question.id) ?? [],
  }))
}

function insertOptions(database, questionId, options) {
  const insert = database.prepare(
    `INSERT INTO options (question_id, text, is_correct, position)
     VALUES (?, ?, ?, ?)`,
  )

  options.forEach((option, index) => {
    insert.run(questionId, option.text, option.isCorrect ? 1 : 0, index + 1)
  })
}

export function createQuestion(database, quizId, input) {
  const create = database.transaction(() => {
    const count = database
      .prepare("SELECT COUNT(*) AS count FROM questions WHERE quiz_id = ?")
      .get(quizId).count

    if (count >= 50) {
      return { limitReached: true }
    }

    const result = database
      .prepare(
        `INSERT INTO questions (
           quiz_id,
           text,
           answer_type,
           position,
           created_at,
           updated_at
         )
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      )
      .run(quizId, input.text, toStorageType(input.type), count + 1)

    insertOptions(database, result.lastInsertRowid, input.options)

    return {
      question: findQuestion(database, quizId, Number(result.lastInsertRowid)),
    }
  })

  return create()
}

export function updateQuestion(database, quizId, questionId, input) {
  const update = database.transaction(() => {
    const result = database
      .prepare(
        `UPDATE questions
         SET
           text = ?,
           answer_type = ?,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND quiz_id = ?`,
      )
      .run(input.text, toStorageType(input.type), questionId, quizId)

    if (result.changes !== 1) {
      return null
    }

    database
      .prepare("DELETE FROM options WHERE question_id = ?")
      .run(questionId)
    insertOptions(database, questionId, input.options)

    return findQuestion(database, quizId, questionId)
  })

  return update()
}

function resequenceQuestions(database, quizId, orderedIds) {
  if (orderedIds.length === 0) {
    return
  }

  const offset = orderedIds.length + 50

  database
    .prepare("UPDATE questions SET position = position + ? WHERE quiz_id = ?")
    .run(offset, quizId)

  const update = database.prepare(
    `UPDATE questions
     SET position = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND quiz_id = ?`,
  )

  orderedIds.forEach((questionId, index) => {
    update.run(index + 1, questionId, quizId)
  })
}

export function deleteQuestion(
  database,
  quizId,
  questionId,
  { onDelete } = {},
) {
  const remove = database.transaction(() => {
    const image = findQuestionImage(database, quizId, questionId)
    const result = database
      .prepare("DELETE FROM questions WHERE id = ? AND quiz_id = ?")
      .run(questionId, quizId)

    if (result.changes !== 1) {
      return false
    }

    const remainingIds = database
      .prepare(
        `SELECT id
         FROM questions
         WHERE quiz_id = ?
         ORDER BY position, id`,
      )
      .all(quizId)
      .map((row) => row.id)

    resequenceQuestions(database, quizId, remainingIds)
    onDelete?.(image)
    return true
  })

  return remove()
}

export function reorderQuestions(database, quizId, questionIds) {
  const reorder = database.transaction(() => {
    resequenceQuestions(database, quizId, questionIds)
    return listQuestions(database, quizId)
  })

  return reorder()
}
