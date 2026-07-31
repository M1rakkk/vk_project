export function findGameByRoom(database, roomId) {
  return (
    database
      .prepare(
        `SELECT
           id,
           room_id,
           quiz_id,
           organizer_id,
           code,
           status,
           quiz_title_snapshot,
           quiz_description_snapshot,
           quiz_category_snapshot,
           rules_snapshot,
           answer_time_seconds_snapshot,
           current_question_index,
           created_at,
           started_at,
           finished_at
         FROM games
         WHERE room_id = ?`,
      )
      .get(roomId) ?? null
  )
}

export function findGameWithProgressByRoom(database, roomId) {
  return (
    database
      .prepare(
        `SELECT
           games.id,
           games.room_id,
           games.organizer_id,
           games.status,
           games.finished_at,
           games.answer_time_seconds_snapshot,
           game_progress.game_id AS progress_game_id,
           game_progress.current_game_question_id,
           game_progress.first_question_opened_at,
           game_progress.progress_version,
           game_question_windows.opened_at AS question_opened_at,
           game_question_windows.deadline_at AS question_deadline_at
         FROM games
         LEFT JOIN game_progress ON game_progress.game_id = games.id
         LEFT JOIN game_question_windows
           ON game_question_windows.game_question_id =
             game_progress.current_game_question_id
         WHERE games.room_id = ?`,
      )
      .get(roomId) ?? null
  )
}

export function findGamePlayer(database, gameId, userId) {
  return (
    database
      .prepare(
        `SELECT id, game_id, user_id, display_name, joined_at
         FROM players
         WHERE game_id = ? AND user_id = ?`,
      )
      .get(gameId, userId) ?? null
  )
}

export function countGameQuestions(database, gameId) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count
       FROM game_questions
       WHERE game_id = ?`,
    )
    .get(gameId).count
}

export function findFirstGameQuestion(database, gameId) {
  return (
    database
      .prepare(
        `SELECT
           id,
           game_id,
           text,
           answer_type,
           position,
           image_filename,
           image_mime_type,
           image_size_bytes
         FROM game_questions
         WHERE game_id = ?
         ORDER BY position, id
         LIMIT 1`,
      )
      .get(gameId) ?? null
  )
}

export function findGameQuestionByPosition(database, gameId, position) {
  return (
    database
      .prepare(
        `SELECT
           id,
           game_id,
           text,
           answer_type,
           position,
           image_filename,
           image_mime_type,
           image_size_bytes
         FROM game_questions
         WHERE game_id = ? AND position = ?`,
      )
      .get(gameId, position) ?? null
  )
}

export function findGameQuestion(database, gameId, questionId) {
  return (
    database
      .prepare(
        `SELECT
           id,
           game_id,
           text,
           answer_type,
           position,
           image_filename,
           image_mime_type,
           image_size_bytes
         FROM game_questions
         WHERE game_id = ? AND id = ?`,
      )
      .get(gameId, questionId) ?? null
  )
}

export function listGameQuestionOptions(database, questionId) {
  return database
    .prepare(
      `SELECT
         game_options.id,
         game_options.text,
         game_options.is_correct,
         game_options.position,
         game_option_answer_keys.answer_key
       FROM game_options
       LEFT JOIN game_option_answer_keys
         ON game_option_answer_keys.game_option_id = game_options.id
       WHERE game_options.game_question_id = ?
       ORDER BY game_options.position, game_options.id`,
    )
    .all(questionId)
}

export function setCurrentGameQuestion(
  database,
  gameId,
  questionId,
  openedAt,
  deadlineAt,
) {
  database
    .prepare(
      `INSERT INTO game_question_windows (
         game_question_id,
         opened_at,
         deadline_at
       )
       VALUES (?, ?, ?)`,
    )
    .run(questionId, openedAt, deadlineAt)

  const result = database
    .prepare(
      `UPDATE game_progress
       SET
         current_game_question_id = ?,
         first_question_opened_at = ?,
         progress_version = 1
       WHERE
         game_id = ?
         AND current_game_question_id IS NULL
         AND first_question_opened_at IS NULL
         AND progress_version = 0`,
    )
    .run(questionId, openedAt, gameId)

  if (result.changes !== 1) {
    database
      .prepare(
        `DELETE FROM game_question_windows
         WHERE game_question_id = ?`,
      )
      .run(questionId)
  }

  return result.changes === 1
}

export function advanceCurrentGameQuestion(
  database,
  {
    currentQuestionId,
    deadlineAt,
    expectedVersion,
    gameId,
    nextQuestionId,
    openedAt,
  },
) {
  database
    .prepare(
      `INSERT INTO game_question_windows (
         game_question_id,
         opened_at,
         deadline_at
       )
       VALUES (?, ?, ?)`,
    )
    .run(nextQuestionId, openedAt, deadlineAt)

  const result = database
    .prepare(
      `UPDATE game_progress
       SET
         current_game_question_id = ?,
         progress_version = progress_version + 1
       WHERE
         game_id = ?
         AND current_game_question_id = ?
         AND progress_version = ?`,
    )
    .run(
      nextQuestionId,
      gameId,
      currentQuestionId,
      expectedVersion,
    )

  if (result.changes !== 1) {
    database
      .prepare(
        `DELETE FROM game_question_windows
         WHERE game_question_id = ?`,
      )
      .run(nextQuestionId)
  }

  return result.changes === 1
}

export function listPendingQuestionDeadlines(database) {
  return database
    .prepare(
      `SELECT
         rooms.id AS room_id,
         rooms.code,
         games.id AS game_id,
         game_progress.current_game_question_id,
         game_question_windows.deadline_at
       FROM rooms
       INNER JOIN games ON games.room_id = rooms.id
       INNER JOIN game_progress ON game_progress.game_id = games.id
       INNER JOIN game_question_windows
         ON game_question_windows.game_question_id =
           game_progress.current_game_question_id
       WHERE rooms.status = 'in_progress' AND games.status = 'active'`,
    )
    .all()
}

export function findCurrentQuestionDeadline(
  database,
  gameId,
  gameQuestionId,
) {
  return (
    database
      .prepare(
        `SELECT
           rooms.id AS room_id,
           rooms.code,
           rooms.status AS room_status,
           games.status AS game_status,
           game_question_windows.deadline_at
         FROM games
         INNER JOIN rooms ON rooms.id = games.room_id
         INNER JOIN game_progress ON game_progress.game_id = games.id
         INNER JOIN game_question_windows
           ON game_question_windows.game_question_id =
             game_progress.current_game_question_id
         WHERE
           games.id = ?
           AND games.status = 'active'
           AND game_progress.current_game_question_id = ?`,
      )
      .get(gameId, gameQuestionId) ?? null
  )
}

export function createGame(database, { organizerId, quiz, room }) {
  const result = database
    .prepare(
      `INSERT INTO games (
         room_id,
         quiz_id,
         organizer_id,
         code,
         status,
         quiz_title_snapshot,
         quiz_description_snapshot,
         quiz_category_snapshot,
         rules_snapshot,
         answer_time_seconds_snapshot,
         current_question_index,
         started_at
       )
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, -1, CURRENT_TIMESTAMP)`,
    )
    .run(
      room.id,
      quiz.id,
      organizerId,
      room.code,
      quiz.title,
      quiz.description,
      quiz.category,
      quiz.rules,
      quiz.answer_time_seconds,
    )

  return findGameByRoom(database, room.id) ?? {
    id: Number(result.lastInsertRowid),
  }
}

export function createGameSnapshot(database, gameId, questions) {
  const insertQuestion = database.prepare(
    `INSERT INTO game_questions (
       game_id,
       text,
       answer_type,
       position,
       image_filename,
       image_mime_type,
       image_size_bytes
     )
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  const insertOption = database.prepare(
    `INSERT INTO game_options (
       game_question_id,
       text,
       is_correct,
       position
     )
     VALUES (?, ?, ?, ?)`,
  )

  for (const question of questions) {
    const result = insertQuestion.run(
      gameId,
      question.text,
      question.answer_type,
      question.position,
      question.image_url,
      question.image_mime_type,
      question.image_size_bytes,
    )
    const gameQuestionId = Number(result.lastInsertRowid)

    for (const option of question.options) {
      insertOption.run(
        gameQuestionId,
        option.text,
        option.is_correct,
        option.position,
      )
    }
  }
}

export function createGamePlayers(database, gameId, participants) {
  const insert = database.prepare(
    `INSERT INTO players (
       game_id,
       user_id,
       display_name,
       score,
       joined_at
     )
     VALUES (?, ?, ?, 0, ?)`,
  )

  for (const participant of participants) {
    insert.run(
      gameId,
      participant.user_id,
      participant.display_name,
      participant.joined_at,
    )
  }
}
