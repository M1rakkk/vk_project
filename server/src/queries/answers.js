export function findGameAnswer(database, playerId, gameQuestionId) {
  return (
    database
      .prepare(
        `SELECT
           id,
           game_id,
           player_id,
           game_question_id,
           submitted_at
         FROM game_answers
         WHERE player_id = ? AND game_question_id = ?`,
      )
      .get(playerId, gameQuestionId) ?? null
  )
}

export function listGameAnswerSelections(database, answerId) {
  return database
    .prepare(
      `SELECT
         game_answer_selections.game_option_id,
         game_option_answer_keys.answer_key
       FROM game_answer_selections
       INNER JOIN game_option_answer_keys
         ON game_option_answer_keys.game_option_id =
           game_answer_selections.game_option_id
       INNER JOIN game_options
         ON game_options.id = game_answer_selections.game_option_id
       WHERE game_answer_selections.answer_id = ?
       ORDER BY game_options.position, game_options.id`,
    )
    .all(answerId)
}

export function insertGameAnswer(
  database,
  {
    gameId,
    gameQuestionId,
    playerId,
    submittedAt,
  },
) {
  const result = database
    .prepare(
      `INSERT INTO game_answers (
         game_id,
         player_id,
         game_question_id,
         submitted_at
       )
       VALUES (?, ?, ?, ?)`,
    )
    .run(gameId, playerId, gameQuestionId, submittedAt)

  return Number(result.lastInsertRowid)
}

export function insertGameAnswerSelections(
  database,
  answerId,
  gameQuestionId,
  options,
) {
  const insert = database.prepare(
    `INSERT INTO game_answer_selections (
       answer_id,
       game_question_id,
       game_option_id
     )
     VALUES (?, ?, ?)`,
  )

  for (const option of options) {
    insert.run(answerId, gameQuestionId, option.id)
  }
}
