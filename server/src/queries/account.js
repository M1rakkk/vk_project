export function listOrganizedGameHistory(database, userId) {
  return database
    .prepare(
      `SELECT
         games.code AS room_code,
         games.quiz_title_snapshot AS quiz_title,
         games.finished_at,
         (
           SELECT COUNT(*)
           FROM game_questions
           WHERE game_questions.game_id = games.id
         ) AS total_questions,
         (
           SELECT COUNT(*)
           FROM players
           WHERE players.game_id = games.id
         ) AS player_count,
         COALESCE((
           SELECT MAX(game_results.score)
           FROM game_results
           WHERE game_results.game_id = games.id
         ), 0) AS top_score
       FROM games
       WHERE
         games.organizer_id = ?
         AND games.status = 'finished'
         AND games.finished_at IS NOT NULL
       ORDER BY
         julianday(games.finished_at) DESC,
         games.finished_at DESC,
         games.id DESC`,
    )
    .all(userId)
}

export function listParticipatedGameHistory(database, userId) {
  return database
    .prepare(
      `SELECT
         games.code AS room_code,
         games.quiz_title_snapshot AS quiz_title,
         games.finished_at,
         game_results.score,
         game_results.place,
         (
           SELECT COUNT(*)
           FROM game_questions
           WHERE game_questions.game_id = games.id
         ) AS total_questions
       FROM players
       INNER JOIN games ON games.id = players.game_id
       INNER JOIN game_results
         ON game_results.game_id = players.game_id
         AND game_results.player_id = players.id
       WHERE
         players.user_id = ?
         AND games.status = 'finished'
         AND games.finished_at IS NOT NULL
       ORDER BY
         julianday(games.finished_at) DESC,
         games.finished_at DESC,
         games.id DESC`,
    )
    .all(userId)
}
