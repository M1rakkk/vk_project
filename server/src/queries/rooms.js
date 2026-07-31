const roomSelect = `
  SELECT
    rooms.id,
    rooms.quiz_id,
    rooms.code,
    rooms.status,
    rooms.created_at,
    rooms.started_at,
    rooms.cancelled_at,
    quizzes.owner_id,
    quizzes.title AS quiz_title
  FROM rooms
  INNER JOIN quizzes ON quizzes.id = rooms.quiz_id
`

export function findRoomByCode(database, code) {
  return (
    database
      .prepare(`${roomSelect} WHERE rooms.code = ?`)
      .get(code) ?? null
  )
}

export function findRoomById(database, roomId) {
  return (
    database
      .prepare(`${roomSelect} WHERE rooms.id = ?`)
      .get(roomId) ?? null
  )
}

export function findLobbyByQuiz(database, quizId) {
  return (
    database
      .prepare(
        `${roomSelect}
         WHERE rooms.quiz_id = ? AND rooms.status = 'lobby'`,
      )
      .get(quizId) ?? null
  )
}

export function findActiveRoomByQuiz(database, quizId) {
  return (
    database
      .prepare(
        `${roomSelect}
         WHERE
           rooms.quiz_id = ?
           AND rooms.status IN ('lobby', 'in_progress')`,
      )
      .get(quizId) ?? null
  )
}

export function hasActiveRoomForQuiz(database, quizId) {
  return Boolean(
    database
      .prepare(
        `SELECT 1
         FROM rooms
         WHERE
           quiz_id = ?
           AND status IN ('lobby', 'in_progress')`,
      )
      .get(quizId),
  )
}

export function insertRoom(database, quizId, code) {
  const result = database
    .prepare(
      `INSERT INTO rooms (quiz_id, code, status)
       VALUES (?, ?, 'lobby')`,
    )
    .run(quizId, code)

  return findRoomById(database, result.lastInsertRowid)
}

export function listActiveRoomParticipants(database, roomId) {
  return database
    .prepare(
      `SELECT
         room_participants.id,
         room_participants.user_id,
         room_participants.joined_at,
         users.name AS display_name
       FROM room_participants
       INNER JOIN users ON users.id = room_participants.user_id
       WHERE
         room_participants.room_id = ?
         AND room_participants.left_at IS NULL
       ORDER BY
         room_participants.joined_at ASC,
         room_participants.id ASC`,
    )
    .all(roomId)
}

export function findRoomParticipant(database, roomId, userId) {
  return (
    database
      .prepare(
        `SELECT id, room_id, user_id, joined_at, left_at
         FROM room_participants
         WHERE room_id = ? AND user_id = ?`,
      )
      .get(roomId, userId) ?? null
  )
}

export function joinRoomParticipant(database, roomId, userId) {
  database
    .prepare(
      `INSERT INTO room_participants (room_id, user_id)
       VALUES (?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET
         joined_at = CASE
           WHEN room_participants.left_at IS NULL
             THEN room_participants.joined_at
           ELSE CURRENT_TIMESTAMP
         END,
         left_at = NULL`,
    )
    .run(roomId, userId)

  return findRoomParticipant(database, roomId, userId)
}

export function leaveRoomParticipant(database, roomId, userId) {
  return database
    .prepare(
      `UPDATE room_participants
       SET left_at = CURRENT_TIMESTAMP
       WHERE room_id = ? AND user_id = ? AND left_at IS NULL`,
    )
    .run(roomId, userId).changes === 1
}

export function cancelRoom(database, roomId) {
  const result = database
    .prepare(
      `UPDATE rooms
       SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'lobby'`,
    )
    .run(roomId)

  return result.changes === 1 ? findRoomById(database, roomId) : null
}

export function markRoomStarted(database, roomId) {
  const result = database
    .prepare(
      `UPDATE rooms
       SET status = 'in_progress', started_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'lobby'`,
    )
    .run(roomId)

  return result.changes === 1 ? findRoomById(database, roomId) : null
}
