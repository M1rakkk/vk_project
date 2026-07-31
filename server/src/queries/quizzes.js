const quizSelect = `
  SELECT
    id,
    title,
    description,
    category,
    rules,
    answer_time_seconds,
    status,
    published_at,
    created_at,
    updated_at
  FROM quizzes
`

function mapQuiz(row) {
  if (!row) {
    return null
  }

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    rules: row.rules,
    answerTimeSeconds: row.answer_time_seconds,
    status: row.status,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function listQuizzesByOwner(database, ownerId) {
  return database
    .prepare(
      `${quizSelect}
       WHERE owner_id = ?
       ORDER BY created_at DESC, id DESC`,
    )
    .all(ownerId)
    .map(mapQuiz)
}

export function findQuizByOwner(database, quizId, ownerId) {
  return mapQuiz(
    database
      .prepare(
        `${quizSelect}
         WHERE id = ? AND owner_id = ?`,
      )
      .get(quizId, ownerId),
  )
}

export function createQuiz(database, ownerId, input) {
  const result = database
    .prepare(
      `INSERT INTO quizzes (
         owner_id,
         title,
         description,
         category,
         rules,
         answer_time_seconds,
         status
       )
       VALUES (?, ?, ?, ?, ?, ?, 'draft')`,
    )
    .run(
      ownerId,
      input.title,
      input.description,
      input.category,
      input.rules,
      input.answerTimeSeconds,
    )

  return findQuizByOwner(database, result.lastInsertRowid, ownerId)
}

export function updateQuiz(database, quizId, ownerId, input) {
  const columns = {
    title: "title",
    description: "description",
    category: "category",
    rules: "rules",
    answerTimeSeconds: "answer_time_seconds",
  }
  const assignments = []
  const values = []

  for (const [field, value] of Object.entries(input)) {
    assignments.push(`${columns[field]} = ?`)
    values.push(value)
  }

  assignments.push("updated_at = CURRENT_TIMESTAMP")
  values.push(quizId, ownerId)

  const result = database
    .prepare(
      `UPDATE quizzes
       SET ${assignments.join(", ")}
       WHERE id = ? AND owner_id = ?`,
    )
    .run(...values)

  return result.changes === 1
    ? findQuizByOwner(database, quizId, ownerId)
    : null
}

export function findQuizRecordByOwner(database, quizId, ownerId) {
  return (
    database
      .prepare(
        `SELECT
           id,
           owner_id,
           title,
           description,
           category,
           rules,
           answer_time_seconds,
           status,
           published_at,
           created_at,
           updated_at
         FROM quizzes
         WHERE id = ? AND owner_id = ?`,
      )
      .get(quizId, ownerId) ?? null
  )
}

export function markQuizPublished(database, quizId, ownerId) {
  const result = database
    .prepare(
      `UPDATE quizzes
       SET
         status = 'published',
         published_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND owner_id = ? AND status = 'draft'`,
    )
    .run(quizId, ownerId)

  return result.changes === 1
    ? findQuizByOwner(database, quizId, ownerId)
    : null
}

export function markQuizDraft(database, quizId, ownerId) {
  const result = database
    .prepare(
      `UPDATE quizzes
       SET
         status = 'draft',
         published_at = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND owner_id = ? AND status = 'published'`,
    )
    .run(quizId, ownerId)

  return result.changes === 1
    ? findQuizByOwner(database, quizId, ownerId)
    : null
}

export function deleteQuiz(database, quizId, ownerId, { onDelete } = {}) {
  const remove = database.transaction(() => {
    const images = database
      .prepare(
        `SELECT questions.image_url AS filename
         FROM questions
         INNER JOIN quizzes ON quizzes.id = questions.quiz_id
         WHERE
           questions.quiz_id = ?
           AND quizzes.owner_id = ?
           AND questions.image_url IS NOT NULL`,
      )
      .all(quizId, ownerId)
    const result = database
      .prepare("DELETE FROM quizzes WHERE id = ? AND owner_id = ?")
      .run(quizId, ownerId)

    if (result.changes !== 1) {
      return false
    }

    onDelete?.(images)
    return true
  })

  return remove()
}
