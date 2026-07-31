export function listGameSnapshotForScoring(database, gameId) {
  const rows = database
    .prepare(
      `SELECT
         game_questions.id AS question_id,
         game_questions.game_id,
         game_questions.text AS question_text,
         game_questions.answer_type,
         game_questions.position AS question_position,
         game_questions.image_filename,
         game_questions.image_mime_type,
         game_questions.image_size_bytes,
         game_options.id AS option_id,
         game_options.text AS option_text,
         game_options.is_correct,
         game_options.position AS option_position
       FROM game_questions
       LEFT JOIN game_options
         ON game_options.game_question_id = game_questions.id
       WHERE game_questions.game_id = ?
       ORDER BY
         game_questions.position,
         game_questions.id,
         game_options.position,
         game_options.id`,
    )
    .all(gameId)

  const questions = []

  for (const row of rows) {
    let question = questions.at(-1)

    if (!question || question.id !== row.question_id) {
      question = {
        answer_type: row.answer_type,
        game_id: row.game_id,
        id: row.question_id,
        image_filename: row.image_filename,
        image_mime_type: row.image_mime_type,
        image_size_bytes: row.image_size_bytes,
        options: [],
        position: row.question_position,
        text: row.question_text,
      }
      questions.push(question)
    }

    if (row.option_id !== null) {
      question.options.push({
        id: row.option_id,
        is_correct: row.is_correct,
        position: row.option_position,
        text: row.option_text,
      })
    }
  }

  return questions
}

export function listGamePlayersForResults(database, gameId) {
  return database
    .prepare(
      `SELECT id, game_id, user_id, display_name
       FROM players
       WHERE game_id = ?
       ORDER BY id`,
    )
    .all(gameId)
}

export function listGameAnswersForScoring(database, gameId) {
  const rows = database
    .prepare(
      `SELECT
         game_answers.id AS answer_id,
         game_answers.game_id,
         game_answers.player_id,
         game_answers.game_question_id,
         game_answers.submitted_at,
         game_answer_selections.game_option_id
       FROM game_answers
       LEFT JOIN game_answer_selections
         ON game_answer_selections.answer_id = game_answers.id
       WHERE game_answers.game_id = ?
       ORDER BY
         game_answers.id,
         game_answer_selections.game_option_id`,
    )
    .all(gameId)

  const answers = []

  for (const row of rows) {
    let answer = answers.at(-1)

    if (!answer || answer.id !== row.answer_id) {
      answer = {
        game_id: row.game_id,
        game_question_id: row.game_question_id,
        id: row.answer_id,
        optionIds: [],
        player_id: row.player_id,
        submitted_at: row.submitted_at,
      }
      answers.push(answer)
    }

    if (row.game_option_id !== null) {
      answer.optionIds.push(row.game_option_id)
    }
  }

  return answers
}

export function countGameQuestionWindows(database, gameId) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count
       FROM game_question_windows
       INNER JOIN game_questions
         ON game_questions.id = game_question_windows.game_question_id
       WHERE game_questions.game_id = ?`,
    )
    .get(gameId).count
}

export function insertGameAnswerScore(
  database,
  { answerId, gameId, gameQuestionId, playerId, points },
) {
  database
    .prepare(
      `INSERT INTO game_answer_scores (
         answer_id,
         game_id,
         player_id,
         game_question_id,
         points
       ) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(answerId, gameId, playerId, gameQuestionId, points)
}

export function insertGameResult(
  database,
  { gameId, place, playerId, score },
) {
  database
    .prepare(
      `INSERT INTO game_results (game_id, player_id, score, place)
       VALUES (?, ?, ?, ?)`,
    )
    .run(gameId, playerId, score, place)
}

export function markGameFinished(database, gameId, finishedAt) {
  return (
    database
      .prepare(
        `UPDATE games
         SET status = 'finished', finished_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .run(finishedAt, gameId).changes === 1
  )
}

export function listStoredGameResults(database, gameId) {
  return database
    .prepare(
      `SELECT
         game_results.game_id,
         game_results.player_id,
         game_results.score,
         game_results.place,
         players.user_id,
         players.display_name
       FROM game_results
       INNER JOIN players ON players.id = game_results.player_id
       WHERE game_results.game_id = ?
       ORDER BY
         game_results.place,
         players.display_name COLLATE NOCASE,
         players.id`,
    )
    .all(gameId)
}

export function countStoredAnswerScores(database, gameId) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count
       FROM game_answer_scores
       WHERE game_id = ?`,
    )
    .get(gameId).count
}
