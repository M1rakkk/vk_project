const LATEST_SCHEMA_VERSION = 12

const roomTables = `
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL,
    code TEXT NOT NULL UNIQUE
      CHECK (
        typeof(code) = 'text'
        AND length(code) = 6
        AND code = upper(code)
        AND code NOT GLOB '*[^A-HJ-NP-Z2-9]*'
      ),
    status TEXT NOT NULL DEFAULT 'lobby'
      CHECK (status IN ('lobby', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    cancelled_at TEXT,
    CHECK (
      (status = 'lobby' AND cancelled_at IS NULL)
      OR (
        status = 'cancelled'
        AND typeof(cancelled_at) = 'text'
        AND length(cancelled_at) > 0
      )
    ),
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS room_participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    left_at TEXT,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE (room_id, user_id)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_code ON rooms(code);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_one_lobby_per_quiz
    ON rooms(quiz_id)
    WHERE status = 'lobby';
  CREATE INDEX IF NOT EXISTS idx_rooms_quiz ON rooms(quiz_id);
  CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms(status);
  CREATE INDEX IF NOT EXISTS idx_room_participants_room
    ON room_participants(room_id);
  CREATE INDEX IF NOT EXISTS idx_room_participants_user
    ON room_participants(user_id);
  CREATE INDEX IF NOT EXISTS idx_room_participants_active
    ON room_participants(room_id, joined_at, id)
    WHERE left_at IS NULL;
`

const gameStartTables = `
  CREATE TABLE IF NOT EXISTS game_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    answer_type TEXT NOT NULL
      CHECK (answer_type IN ('single', 'multiple')),
    position INTEGER NOT NULL CHECK (position > 0),
    image_filename TEXT,
    image_mime_type TEXT,
    image_size_bytes INTEGER,
    CHECK (
      (
        image_filename IS NULL
        AND image_mime_type IS NULL
        AND image_size_bytes IS NULL
      )
      OR (
        typeof(image_filename) = 'text'
        AND length(image_filename) BETWEEN 1 AND 100
        AND image_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
        AND typeof(image_size_bytes) = 'integer'
        AND image_size_bytes BETWEEN 1 AND 5242880
      )
    ),
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
    UNIQUE (game_id, position)
  );

  CREATE TABLE IF NOT EXISTS game_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_question_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
    position INTEGER NOT NULL CHECK (position > 0),
    FOREIGN KEY (game_question_id)
      REFERENCES game_questions(id) ON DELETE CASCADE,
    UNIQUE (game_question_id, position)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_games_room_unique
    ON games(room_id)
    WHERE room_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_game_questions_game
    ON game_questions(game_id, position);
  CREATE INDEX IF NOT EXISTS idx_game_options_question
    ON game_options(game_question_id, position);

  CREATE TRIGGER IF NOT EXISTS require_game_before_room_start
  BEFORE UPDATE OF status ON rooms
  WHEN
    NEW.status = 'in_progress'
    AND NOT EXISTS (
      SELECT 1
      FROM games
      WHERE games.room_id = NEW.id AND games.status = 'active'
    )
  BEGIN
    SELECT RAISE(ABORT, 'started room requires active game');
  END;

`

const gameProgressTables = `
  CREATE TABLE IF NOT EXISTS game_progress (
    game_id INTEGER PRIMARY KEY,
    current_game_question_id INTEGER UNIQUE,
    first_question_opened_at TEXT,
    CHECK (
      (
        current_game_question_id IS NULL
        AND first_question_opened_at IS NULL
      )
      OR (
        typeof(current_game_question_id) = 'integer'
        AND typeof(first_question_opened_at) = 'text'
        AND length(first_question_opened_at) > 0
      )
    ),
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
    FOREIGN KEY (current_game_question_id)
      REFERENCES game_questions(id) ON DELETE RESTRICT
  );

  CREATE INDEX IF NOT EXISTS idx_game_progress_question
    ON game_progress(current_game_question_id);

  CREATE TRIGGER IF NOT EXISTS create_game_progress
  AFTER INSERT ON games
  BEGIN
    INSERT INTO game_progress (game_id) VALUES (NEW.id);
  END;

  CREATE TRIGGER IF NOT EXISTS validate_game_progress_insert
  BEFORE INSERT ON game_progress
  WHEN
    NEW.current_game_question_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM game_questions
      WHERE
        game_questions.id = NEW.current_game_question_id
        AND game_questions.game_id = NEW.game_id
    )
  BEGIN
    SELECT RAISE(ABORT, 'current question must belong to game snapshot');
  END;

  CREATE TRIGGER IF NOT EXISTS validate_game_progress_update
  BEFORE UPDATE OF current_game_question_id, game_id ON game_progress
  WHEN
    NEW.current_game_question_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM game_questions
      WHERE
        game_questions.id = NEW.current_game_question_id
        AND game_questions.game_id = NEW.game_id
    )
  BEGIN
    SELECT RAISE(ABORT, 'current question must belong to game snapshot');
  END;

  CREATE TRIGGER IF NOT EXISTS protect_current_game_question
  BEFORE UPDATE OF game_id ON game_questions
  WHEN EXISTS (
    SELECT 1
    FROM game_progress
    WHERE game_progress.current_game_question_id = OLD.id
  )
  BEGIN
    SELECT RAISE(ABORT, 'current question cannot leave its game snapshot');
  END;
`

const gameTimingTables = `
  CREATE TABLE IF NOT EXISTS game_question_windows (
    game_question_id INTEGER PRIMARY KEY,
    opened_at TEXT NOT NULL,
    deadline_at TEXT NOT NULL,
    CHECK (
      typeof(opened_at) = 'text'
      AND length(opened_at) > 0
      AND typeof(deadline_at) = 'text'
      AND length(deadline_at) > 0
      AND julianday(deadline_at) > julianday(opened_at)
    ),
    FOREIGN KEY (game_question_id)
      REFERENCES game_questions(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_game_question_windows_deadline
    ON game_question_windows(deadline_at);

  DROP TRIGGER IF EXISTS validate_game_progress_insert;
  DROP TRIGGER IF EXISTS validate_game_progress_update;

  CREATE TRIGGER validate_game_progress_insert
  BEFORE INSERT ON game_progress
  WHEN
    NOT (
      (
        NEW.current_game_question_id IS NULL
        AND NEW.first_question_opened_at IS NULL
        AND NEW.progress_version = 0
      )
      OR (
        NEW.current_game_question_id IS NOT NULL
        AND typeof(NEW.first_question_opened_at) = 'text'
        AND length(NEW.first_question_opened_at) > 0
        AND NEW.progress_version > 0
        AND EXISTS (
          SELECT 1
          FROM game_questions
          INNER JOIN game_question_windows
            ON game_question_windows.game_question_id = game_questions.id
          WHERE
            game_questions.id = NEW.current_game_question_id
            AND game_questions.game_id = NEW.game_id
            AND game_questions.position = NEW.progress_version
        )
      )
    )
  BEGIN
    SELECT RAISE(ABORT, 'current question must belong to game snapshot');
  END;

  CREATE TRIGGER validate_game_progress_update
  BEFORE UPDATE OF current_game_question_id, game_id, progress_version
  ON game_progress
  WHEN
    NOT (
      (
        NEW.current_game_question_id IS NULL
        AND NEW.first_question_opened_at IS NULL
        AND NEW.progress_version = 0
      )
      OR (
        NEW.current_game_question_id IS NOT NULL
        AND typeof(NEW.first_question_opened_at) = 'text'
        AND length(NEW.first_question_opened_at) > 0
        AND NEW.progress_version > 0
        AND EXISTS (
          SELECT 1
          FROM game_questions
          INNER JOIN game_question_windows
            ON game_question_windows.game_question_id = game_questions.id
          WHERE
            game_questions.id = NEW.current_game_question_id
            AND game_questions.game_id = NEW.game_id
            AND game_questions.position = NEW.progress_version
        )
      )
    )
  BEGIN
    SELECT RAISE(ABORT, 'current question must belong to game snapshot');
  END;

  DROP TRIGGER IF EXISTS validate_games_duration_insert;
  DROP TRIGGER IF EXISTS validate_games_duration_update;

  CREATE TRIGGER validate_games_duration_insert
  BEFORE INSERT ON games
  WHEN
    typeof(NEW.answer_time_seconds_snapshot) != 'integer'
    OR NEW.answer_time_seconds_snapshot NOT BETWEEN 5 AND 300
  BEGIN
    SELECT RAISE(ABORT, 'invalid game question duration');
  END;

  CREATE TRIGGER validate_games_duration_update
  BEFORE UPDATE OF answer_time_seconds_snapshot ON games
  WHEN
    typeof(NEW.answer_time_seconds_snapshot) != 'integer'
    OR NEW.answer_time_seconds_snapshot NOT BETWEEN 5 AND 300
  BEGIN
    SELECT RAISE(ABORT, 'invalid game question duration');
  END;
`

const legacyGameTables = `
  CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER,
    organizer_id INTEGER NOT NULL,
    code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'lobby'
      CHECK (status IN ('lobby', 'active', 'finished', 'cancelled')),
    quiz_title_snapshot TEXT NOT NULL,
    rules_snapshot TEXT NOT NULL DEFAULT '',
    answer_time_seconds_snapshot INTEGER NOT NULL,
    current_question_index INTEGER NOT NULL DEFAULT -1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TEXT,
    finished_at TEXT,
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE SET NULL,
    FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL,
    user_id INTEGER,
    display_name TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE (game_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL,
    player_id INTEGER NOT NULL,
    question_id INTEGER NOT NULL,
    selected_option_ids TEXT NOT NULL DEFAULT '[]',
    is_correct INTEGER NOT NULL DEFAULT 0 CHECK (is_correct IN (0, 1)),
    points INTEGER NOT NULL DEFAULT 0,
    response_time_ms INTEGER,
    answered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
    FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE,
    FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
    UNIQUE (player_id, question_id)
  );

  CREATE INDEX IF NOT EXISTS idx_games_organizer ON games(organizer_id);
  CREATE INDEX IF NOT EXISTS idx_games_status ON games(status);
  CREATE INDEX IF NOT EXISTS idx_players_game ON players(game_id);
  CREATE INDEX IF NOT EXISTS idx_players_user ON players(user_id);
  CREATE INDEX IF NOT EXISTS idx_answers_game ON answers(game_id);
`

const quizContentTables = `
  CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    image_url TEXT,
    image_mime_type TEXT,
    image_size_bytes INTEGER,
    answer_type TEXT NOT NULL DEFAULT 'single'
      CHECK (answer_type IN ('single', 'multiple')),
    position INTEGER NOT NULL DEFAULT 1 CHECK (position > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
    UNIQUE (quiz_id, position)
  );

  CREATE TABLE IF NOT EXISTS options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    is_correct INTEGER NOT NULL DEFAULT 0 CHECK (is_correct IN (0, 1)),
    position INTEGER NOT NULL DEFAULT 1 CHECK (position > 0),
    FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
    UNIQUE (question_id, position)
  );

  CREATE INDEX IF NOT EXISTS idx_questions_quiz ON questions(quiz_id);
  CREATE INDEX IF NOT EXISTS idx_options_question ON options(question_id);
`

const migrationToVersion2 = `
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
`

const quizValidationTriggers = `
  CREATE TRIGGER IF NOT EXISTS validate_quizzes_insert
  BEFORE INSERT ON quizzes
  WHEN
    typeof(NEW.owner_id) != 'integer'
    OR typeof(NEW.title) != 'text'
    OR length(trim(NEW.title)) NOT BETWEEN 3 AND 100
    OR typeof(NEW.description) != 'text'
    OR length(NEW.description) > 500
    OR NEW.category NOT IN ('Общее', 'IT', 'Кино', 'Музыка', 'История', 'Другое')
    OR typeof(NEW.rules) != 'text'
    OR length(NEW.rules) > 1500
    OR typeof(NEW.answer_time_seconds) != 'integer'
    OR NEW.answer_time_seconds NOT BETWEEN 5 AND 300
    OR NEW.status != 'draft'
  BEGIN
    SELECT RAISE(ABORT, 'invalid quiz metadata');
  END;

  CREATE TRIGGER IF NOT EXISTS validate_quizzes_update
  BEFORE UPDATE ON quizzes
  WHEN
    typeof(NEW.owner_id) != 'integer'
    OR typeof(NEW.title) != 'text'
    OR length(trim(NEW.title)) NOT BETWEEN 3 AND 100
    OR typeof(NEW.description) != 'text'
    OR length(NEW.description) > 500
    OR NEW.category NOT IN ('Общее', 'IT', 'Кино', 'Музыка', 'История', 'Другое')
    OR typeof(NEW.rules) != 'text'
    OR length(NEW.rules) > 1500
    OR typeof(NEW.answer_time_seconds) != 'integer'
    OR NEW.answer_time_seconds NOT BETWEEN 5 AND 300
    OR NEW.status != 'draft'
  BEGIN
    SELECT RAISE(ABORT, 'invalid quiz metadata');
  END;
`

const publishedQuizValidationTriggers = `
  DROP TRIGGER IF EXISTS validate_quizzes_insert;
  DROP TRIGGER IF EXISTS validate_quizzes_update;

  CREATE TRIGGER validate_quizzes_insert
  BEFORE INSERT ON quizzes
  WHEN
    typeof(NEW.owner_id) != 'integer'
    OR typeof(NEW.title) != 'text'
    OR length(trim(NEW.title)) NOT BETWEEN 3 AND 100
    OR typeof(NEW.description) != 'text'
    OR length(NEW.description) > 500
    OR NEW.category NOT IN ('Общее', 'IT', 'Кино', 'Музыка', 'История', 'Другое')
    OR typeof(NEW.rules) != 'text'
    OR length(NEW.rules) > 1500
    OR typeof(NEW.answer_time_seconds) != 'integer'
    OR NEW.answer_time_seconds NOT BETWEEN 5 AND 300
    OR NEW.status NOT IN ('draft', 'published')
    OR NOT (
      (NEW.status = 'draft' AND NEW.published_at IS NULL)
      OR (
        NEW.status = 'published'
        AND typeof(NEW.published_at) = 'text'
        AND length(NEW.published_at) > 0
      )
    )
  BEGIN
    SELECT RAISE(ABORT, 'invalid quiz metadata');
  END;

  CREATE TRIGGER validate_quizzes_update
  BEFORE UPDATE ON quizzes
  WHEN
    typeof(NEW.owner_id) != 'integer'
    OR typeof(NEW.title) != 'text'
    OR length(trim(NEW.title)) NOT BETWEEN 3 AND 100
    OR typeof(NEW.description) != 'text'
    OR length(NEW.description) > 500
    OR NEW.category NOT IN ('Общее', 'IT', 'Кино', 'Музыка', 'История', 'Другое')
    OR typeof(NEW.rules) != 'text'
    OR length(NEW.rules) > 1500
    OR typeof(NEW.answer_time_seconds) != 'integer'
    OR NEW.answer_time_seconds NOT BETWEEN 5 AND 300
    OR NEW.status NOT IN ('draft', 'published')
    OR NOT (
      (NEW.status = 'draft' AND NEW.published_at IS NULL)
      OR (
        NEW.status = 'published'
        AND typeof(NEW.published_at) = 'text'
        AND length(NEW.published_at) > 0
      )
    )
  BEGIN
    SELECT RAISE(ABORT, 'invalid quiz metadata');
  END;
`

const questionValidationTriggers = `
  CREATE TRIGGER IF NOT EXISTS validate_questions_insert
  BEFORE INSERT ON questions
  WHEN
    typeof(NEW.quiz_id) != 'integer'
    OR typeof(NEW.text) != 'text'
    OR length(trim(NEW.text)) NOT BETWEEN 3 AND 500
    OR NEW.answer_type NOT IN ('single', 'multiple')
    OR typeof(NEW.position) != 'integer'
    OR NEW.position < 1
    OR typeof(NEW.created_at) != 'text'
    OR length(NEW.created_at) = 0
    OR typeof(NEW.updated_at) != 'text'
    OR length(NEW.updated_at) = 0
  BEGIN
    SELECT RAISE(ABORT, 'invalid question');
  END;

  CREATE TRIGGER IF NOT EXISTS validate_questions_update
  BEFORE UPDATE ON questions
  WHEN
    typeof(NEW.quiz_id) != 'integer'
    OR typeof(NEW.text) != 'text'
    OR length(trim(NEW.text)) NOT BETWEEN 3 AND 500
    OR NEW.answer_type NOT IN ('single', 'multiple')
    OR typeof(NEW.position) != 'integer'
    OR NEW.position < 1
    OR typeof(NEW.created_at) != 'text'
    OR length(NEW.created_at) = 0
    OR typeof(NEW.updated_at) != 'text'
    OR length(NEW.updated_at) = 0
  BEGIN
    SELECT RAISE(ABORT, 'invalid question');
  END;

  CREATE TRIGGER IF NOT EXISTS validate_options_insert
  BEFORE INSERT ON options
  WHEN
    typeof(NEW.question_id) != 'integer'
    OR typeof(NEW.text) != 'text'
    OR length(trim(NEW.text)) NOT BETWEEN 1 AND 200
    OR NEW.is_correct NOT IN (0, 1)
    OR typeof(NEW.position) != 'integer'
    OR NEW.position < 1
  BEGIN
    SELECT RAISE(ABORT, 'invalid option');
  END;

  CREATE TRIGGER IF NOT EXISTS validate_options_update
  BEFORE UPDATE ON options
  WHEN
    typeof(NEW.question_id) != 'integer'
    OR typeof(NEW.text) != 'text'
    OR length(trim(NEW.text)) NOT BETWEEN 1 AND 200
    OR NEW.is_correct NOT IN (0, 1)
    OR typeof(NEW.position) != 'integer'
    OR NEW.position < 1
  BEGIN
    SELECT RAISE(ABORT, 'invalid option');
  END;
`

const questionImageValidationTriggers = `
  DROP TRIGGER IF EXISTS validate_questions_insert;
  DROP TRIGGER IF EXISTS validate_questions_update;

  CREATE TRIGGER validate_questions_insert
  BEFORE INSERT ON questions
  WHEN
    typeof(NEW.quiz_id) != 'integer'
    OR typeof(NEW.text) != 'text'
    OR length(trim(NEW.text)) NOT BETWEEN 3 AND 500
    OR NEW.answer_type NOT IN ('single', 'multiple')
    OR typeof(NEW.position) != 'integer'
    OR NEW.position < 1
    OR typeof(NEW.created_at) != 'text'
    OR length(NEW.created_at) = 0
    OR typeof(NEW.updated_at) != 'text'
    OR length(NEW.updated_at) = 0
    OR NOT (
      (
        NEW.image_url IS NULL
        AND NEW.image_mime_type IS NULL
        AND NEW.image_size_bytes IS NULL
      )
      OR (
        typeof(NEW.image_url) = 'text'
        AND NEW.image_mime_type IS NULL
        AND NEW.image_size_bytes IS NULL
      )
      OR (
        typeof(NEW.image_url) = 'text'
        AND length(NEW.image_url) BETWEEN 1 AND 100
        AND NEW.image_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
        AND typeof(NEW.image_size_bytes) = 'integer'
        AND NEW.image_size_bytes BETWEEN 1 AND 5242880
      )
    )
  BEGIN
    SELECT RAISE(ABORT, 'invalid question');
  END;

  CREATE TRIGGER validate_questions_update
  BEFORE UPDATE ON questions
  WHEN
    typeof(NEW.quiz_id) != 'integer'
    OR typeof(NEW.text) != 'text'
    OR length(trim(NEW.text)) NOT BETWEEN 3 AND 500
    OR NEW.answer_type NOT IN ('single', 'multiple')
    OR typeof(NEW.position) != 'integer'
    OR NEW.position < 1
    OR typeof(NEW.created_at) != 'text'
    OR length(NEW.created_at) = 0
    OR typeof(NEW.updated_at) != 'text'
    OR length(NEW.updated_at) = 0
    OR NOT (
      (
        NEW.image_url IS NULL
        AND NEW.image_mime_type IS NULL
        AND NEW.image_size_bytes IS NULL
      )
      OR (
        typeof(NEW.image_url) = 'text'
        AND NEW.image_mime_type IS NULL
        AND NEW.image_size_bytes IS NULL
      )
      OR (
        typeof(NEW.image_url) = 'text'
        AND length(NEW.image_url) BETWEEN 1 AND 100
        AND NEW.image_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
        AND typeof(NEW.image_size_bytes) = 'integer'
        AND NEW.image_size_bytes BETWEEN 1 AND 5242880
      )
    )
  BEGIN
    SELECT RAISE(ABORT, 'invalid question');
  END;
`

function tableExists(database, tableName) {
  return Boolean(
    database
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(tableName),
  )
}

function addColumnIfMissing(database, tableName, columnName, definition) {
  const columns = database.pragma(`table_info(${tableName})`)

  if (!columns.some((column) => column.name === columnName)) {
    database.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`)
  }
}

function normalizePositions(database, tableName, parentColumn) {
  const rows = database
    .prepare(
      `SELECT id, ${parentColumn} AS parent_id, position
       FROM ${tableName}
       ORDER BY ${parentColumn}, position, id`,
    )
    .all()

  if (rows.length === 0) {
    return
  }

  const maximumPosition = Math.max(...rows.map((row) => row.position))
  const minimumPosition = Math.min(...rows.map((row) => row.position))
  const offset =
    Math.abs(Math.min(minimumPosition, 0)) + maximumPosition + rows.length + 1
  const moveAway = database.prepare(
    `UPDATE ${tableName} SET position = position + ?`,
  )
  const setPosition = database.prepare(
    `UPDATE ${tableName} SET position = ? WHERE id = ?`,
  )

  moveAway.run(offset)

  let currentParent = null
  let position = 0

  for (const row of rows) {
    if (row.parent_id !== currentParent) {
      currentParent = row.parent_id
      position = 1
    } else {
      position += 1
    }

    setPosition.run(position, row.id)
  }
}

export function migrateDatabase(database, schemaSql) {
  const currentVersion = database.pragma("user_version", { simple: true })

  if (currentVersion > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than ${LATEST_SCHEMA_VERSION}`,
    )
  }

  if (currentVersion === 0) {
    database.exec(schemaSql)
    return
  }

  if (currentVersion < 2) {
    const migrate = database.transaction(() => {
      database.exec(migrationToVersion2)
      database.pragma("user_version = 2")
    })

    migrate()
  }

  if (currentVersion < 3) {
    const migrate = database.transaction(() => {
      const columns = database.pragma("table_info(quizzes)")
      const hasStatusColumn = columns.some((column) => column.name === "status")

      if (!hasStatusColumn) {
        database.exec(
          "ALTER TABLE quizzes ADD COLUMN status TEXT NOT NULL DEFAULT 'draft' CHECK (status = 'draft')",
        )
      }

      database.exec(quizValidationTriggers)
      database.pragma("user_version = 3")
    })

    migrate()
  }

  if (currentVersion < 4) {
    const migrate = database.transaction(() => {
      if (tableExists(database, "questions")) {
        addColumnIfMissing(
          database,
          "questions",
          "created_at",
          "TEXT NOT NULL DEFAULT ''",
        )
        addColumnIfMissing(
          database,
          "questions",
          "updated_at",
          "TEXT NOT NULL DEFAULT ''",
        )
        database.exec(`
          UPDATE questions
          SET
            created_at = CASE
              WHEN length(created_at) = 0 THEN CURRENT_TIMESTAMP
              ELSE created_at
            END,
            updated_at = CASE
              WHEN length(updated_at) = 0 THEN CURRENT_TIMESTAMP
              ELSE updated_at
            END
        `)
        normalizePositions(database, "questions", "quiz_id")
      }

      if (tableExists(database, "options")) {
        normalizePositions(database, "options", "question_id")
      }

      if (
        tableExists(database, "questions") &&
        tableExists(database, "options")
      ) {
        database.exec(questionValidationTriggers)
      }

      database.pragma("user_version = 4")
    })

    migrate()
  }

  if (currentVersion < 5) {
    const migrate = database.transaction(() => {
      if (tableExists(database, "questions")) {
        addColumnIfMissing(
          database,
          "questions",
          "image_mime_type",
          "TEXT",
        )
        addColumnIfMissing(
          database,
          "questions",
          "image_size_bytes",
          "INTEGER",
        )
        database.exec(questionImageValidationTriggers)
      }

      database.pragma("user_version = 5")
    })

    migrate()
  }

  if (currentVersion < 6) {
    database.pragma("foreign_keys = OFF")

    try {
      const migrate = database.transaction(() => {
        const quizCount = database
          .prepare("SELECT COUNT(*) AS count FROM quizzes")
          .get().count

        database.exec(`
          DROP TRIGGER IF EXISTS validate_quizzes_insert;
          DROP TRIGGER IF EXISTS validate_quizzes_update;

          CREATE TABLE quizzes_v6 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'Общее'
              CHECK (category IN ('Общее', 'IT', 'Кино', 'Музыка', 'История', 'Другое')),
            rules TEXT NOT NULL DEFAULT '',
            answer_time_seconds INTEGER NOT NULL DEFAULT 20
              CHECK (answer_time_seconds BETWEEN 5 AND 120),
            status TEXT NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft', 'published')),
            published_at TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CHECK (
              (status = 'draft' AND published_at IS NULL)
              OR (
                status = 'published'
                AND typeof(published_at) = 'text'
                AND length(published_at) > 0
              )
            ),
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          );

          INSERT INTO quizzes_v6 (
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
          )
          SELECT
            id,
            owner_id,
            title,
            description,
            category,
            rules,
            answer_time_seconds,
            'draft',
            NULL,
            created_at,
            updated_at
          FROM quizzes;

          DROP TABLE quizzes;
          ALTER TABLE quizzes_v6 RENAME TO quizzes;
          CREATE INDEX idx_quizzes_owner ON quizzes(owner_id);
        `)

        database.exec(publishedQuizValidationTriggers)

        const migratedQuizCount = database
          .prepare("SELECT COUNT(*) AS count FROM quizzes")
          .get().count

        if (migratedQuizCount !== quizCount) {
          throw new Error("Quiz count changed during schema migration")
        }

        const foreignKeyIssues = database.pragma("foreign_key_check")

        if (foreignKeyIssues.length > 0) {
          throw new Error("Foreign key check failed during schema migration")
        }

        database.pragma("user_version = 6")
      })

      migrate()
    } finally {
      database.pragma("foreign_keys = ON")
    }
  }

  if (currentVersion < 7) {
    const migrate = database.transaction(() => {
      database.exec(roomTables)

      const foreignKeyIssues = database.pragma("foreign_key_check")

      if (foreignKeyIssues.length > 0) {
        throw new Error("Foreign key check failed during schema migration")
      }

      database.pragma("user_version = 7")
    })

    migrate()
  }

  if (currentVersion < 8) {
    database.pragma("foreign_keys = OFF")

    try {
      const migrate = database.transaction(() => {
        database.exec(quizContentTables)
        database.exec(questionValidationTriggers)
        database.exec(questionImageValidationTriggers)
        database.exec(legacyGameTables)

        const roomCount = database
          .prepare("SELECT COUNT(*) AS count FROM rooms")
          .get().count
        const participantCount = database
          .prepare("SELECT COUNT(*) AS count FROM room_participants")
          .get().count
        const gameCount = database
          .prepare("SELECT COUNT(*) AS count FROM games")
          .get().count
        const playerCount = database
          .prepare("SELECT COUNT(*) AS count FROM players")
          .get().count
        const answerCount = database
          .prepare("SELECT COUNT(*) AS count FROM answers")
          .get().count

        database.exec(`
          DROP INDEX IF EXISTS idx_rooms_code;
          DROP INDEX IF EXISTS idx_rooms_one_lobby_per_quiz;
          DROP INDEX IF EXISTS idx_rooms_one_active_per_quiz;
          DROP INDEX IF EXISTS idx_rooms_quiz;
          DROP INDEX IF EXISTS idx_rooms_status;

          CREATE TABLE rooms_v8 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            quiz_id INTEGER NOT NULL,
            code TEXT NOT NULL UNIQUE
              CHECK (
                typeof(code) = 'text'
                AND length(code) = 6
                AND code = upper(code)
                AND code NOT GLOB '*[^A-HJ-NP-Z2-9]*'
              ),
            status TEXT NOT NULL DEFAULT 'lobby'
              CHECK (status IN ('lobby', 'in_progress', 'cancelled')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            started_at TEXT,
            cancelled_at TEXT,
            CHECK (
              (
                status = 'lobby'
                AND started_at IS NULL
                AND cancelled_at IS NULL
              )
              OR (
                status = 'in_progress'
                AND typeof(started_at) = 'text'
                AND length(started_at) > 0
                AND cancelled_at IS NULL
              )
              OR (
                status = 'cancelled'
                AND started_at IS NULL
                AND typeof(cancelled_at) = 'text'
                AND length(cancelled_at) > 0
              )
            ),
            FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
          );

          INSERT INTO rooms_v8 (
            id,
            quiz_id,
            code,
            status,
            created_at,
            started_at,
            cancelled_at
          )
          SELECT
            id,
            quiz_id,
            code,
            status,
            created_at,
            NULL,
            cancelled_at
          FROM rooms;

          DROP TABLE rooms;
          ALTER TABLE rooms_v8 RENAME TO rooms;

          CREATE UNIQUE INDEX idx_rooms_code ON rooms(code);
          CREATE UNIQUE INDEX idx_rooms_one_active_per_quiz
            ON rooms(quiz_id)
            WHERE status IN ('lobby', 'in_progress');
          CREATE INDEX idx_rooms_quiz ON rooms(quiz_id);
          CREATE INDEX idx_rooms_status ON rooms(status);
        `)

        addColumnIfMissing(
          database,
          "games",
          "room_id",
          "INTEGER REFERENCES rooms(id) ON DELETE SET NULL",
        )
        addColumnIfMissing(
          database,
          "games",
          "quiz_description_snapshot",
          "TEXT NOT NULL DEFAULT ''",
        )
        addColumnIfMissing(
          database,
          "games",
          "quiz_category_snapshot",
          "TEXT NOT NULL DEFAULT 'Общее'",
        )

        database.exec(gameStartTables)

        const migratedCounts = {
          rooms: database.prepare("SELECT COUNT(*) AS count FROM rooms").get()
            .count,
          participants: database
            .prepare("SELECT COUNT(*) AS count FROM room_participants")
            .get().count,
          games: database.prepare("SELECT COUNT(*) AS count FROM games").get()
            .count,
          players: database
            .prepare("SELECT COUNT(*) AS count FROM players")
            .get().count,
          answers: database
            .prepare("SELECT COUNT(*) AS count FROM answers")
            .get().count,
        }

        if (
          migratedCounts.rooms !== roomCount ||
          migratedCounts.participants !== participantCount ||
          migratedCounts.games !== gameCount ||
          migratedCounts.players !== playerCount ||
          migratedCounts.answers !== answerCount
        ) {
          throw new Error("Game start migration changed existing row counts")
        }

        const foreignKeyIssues = database.pragma("foreign_key_check")

        if (foreignKeyIssues.length > 0) {
          throw new Error("Foreign key check failed during schema migration")
        }

        database.pragma("user_version = 8")
      })

      migrate()
    } finally {
      database.pragma("foreign_keys = ON")
    }
  }

  if (currentVersion < 9) {
    const migrate = database.transaction(() => {
      database.exec(gameProgressTables)
      database
        .prepare(
          `INSERT OR IGNORE INTO game_progress (game_id)
           SELECT id FROM games`,
        )
        .run()

      const missingProgress = database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM games
           LEFT JOIN game_progress ON game_progress.game_id = games.id
           WHERE game_progress.game_id IS NULL`,
        )
        .get().count

      if (missingProgress !== 0) {
        throw new Error("Game progress migration missed existing games")
      }

      const foreignKeyIssues = database.pragma("foreign_key_check")

      if (foreignKeyIssues.length > 0) {
        throw new Error("Foreign key check failed during game progress migration")
      }

      database.pragma("user_version = 9")
    })

    migrate()
  }

  if (currentVersion < 10) {
    database.pragma("foreign_keys = OFF")

    try {
      const migrate = database.transaction(() => {
        const counts = {
          games: database.prepare("SELECT COUNT(*) AS count FROM games").get()
            .count,
          progress: database
            .prepare("SELECT COUNT(*) AS count FROM game_progress")
            .get().count,
          quizzes: database
            .prepare("SELECT COUNT(*) AS count FROM quizzes")
            .get().count,
        }

        database.exec(`
          DROP TRIGGER IF EXISTS validate_quizzes_insert;
          DROP TRIGGER IF EXISTS validate_quizzes_update;

          CREATE TABLE quizzes_v10 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'Общее'
              CHECK (category IN ('Общее', 'IT', 'Кино', 'Музыка', 'История', 'Другое')),
            rules TEXT NOT NULL DEFAULT '',
            answer_time_seconds INTEGER NOT NULL DEFAULT 30
              CHECK (answer_time_seconds BETWEEN 5 AND 300),
            status TEXT NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft', 'published')),
            published_at TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CHECK (
              (status = 'draft' AND published_at IS NULL)
              OR (
                status = 'published'
                AND typeof(published_at) = 'text'
                AND length(published_at) > 0
              )
            ),
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          );

          INSERT INTO quizzes_v10 (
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
          )
          SELECT
            id,
            owner_id,
            title,
            description,
            category,
            rules,
            CASE
              WHEN
                typeof(answer_time_seconds) = 'integer'
                AND answer_time_seconds BETWEEN 5 AND 300
              THEN answer_time_seconds
              ELSE 30
            END,
            status,
            published_at,
            created_at,
            updated_at
          FROM quizzes;

          DROP TABLE quizzes;
          ALTER TABLE quizzes_v10 RENAME TO quizzes;
          CREATE INDEX idx_quizzes_owner ON quizzes(owner_id);
        `)

        database.exec(publishedQuizValidationTriggers)

        database.exec(`
          UPDATE games
          SET answer_time_seconds_snapshot = 30
          WHERE
            typeof(answer_time_seconds_snapshot) != 'integer'
            OR answer_time_seconds_snapshot NOT BETWEEN 5 AND 300
        `)

        addColumnIfMissing(
          database,
          "game_progress",
          "progress_version",
          "INTEGER NOT NULL DEFAULT 0 CHECK (progress_version >= 0)",
        )

        database.exec(`
          CREATE TABLE IF NOT EXISTS game_question_windows (
            game_question_id INTEGER PRIMARY KEY,
            opened_at TEXT NOT NULL,
            deadline_at TEXT NOT NULL,
            CHECK (
              typeof(opened_at) = 'text'
              AND length(opened_at) > 0
              AND typeof(deadline_at) = 'text'
              AND length(deadline_at) > 0
              AND julianday(deadline_at) > julianday(opened_at)
            ),
            FOREIGN KEY (game_question_id)
              REFERENCES game_questions(id) ON DELETE CASCADE
          );

          INSERT OR IGNORE INTO game_question_windows (
            game_question_id,
            opened_at,
            deadline_at
          )
          SELECT
            game_progress.current_game_question_id,
            game_progress.first_question_opened_at,
            strftime(
              '%Y-%m-%dT%H:%M:%fZ',
              game_progress.first_question_opened_at,
              '+' || games.answer_time_seconds_snapshot || ' seconds'
            )
          FROM game_progress
          INNER JOIN games ON games.id = game_progress.game_id
          WHERE game_progress.current_game_question_id IS NOT NULL;

          UPDATE game_progress
          SET progress_version = CASE
            WHEN current_game_question_id IS NULL THEN 0
            ELSE 1
          END;
        `)

        database.exec(gameTimingTables)

        const migratedCounts = {
          games: database.prepare("SELECT COUNT(*) AS count FROM games").get()
            .count,
          progress: database
            .prepare("SELECT COUNT(*) AS count FROM game_progress")
            .get().count,
          quizzes: database
            .prepare("SELECT COUNT(*) AS count FROM quizzes")
            .get().count,
        }

        if (
          migratedCounts.games !== counts.games ||
          migratedCounts.progress !== counts.progress ||
          migratedCounts.quizzes !== counts.quizzes
        ) {
          throw new Error("Game timing migration changed existing row counts")
        }

        const invalidProgress = database
          .prepare(
            `SELECT COUNT(*) AS count
             FROM game_progress
             LEFT JOIN game_question_windows
               ON game_question_windows.game_question_id =
                 game_progress.current_game_question_id
             WHERE
               (
                 game_progress.current_game_question_id IS NULL
                 AND (
                   game_progress.first_question_opened_at IS NOT NULL
                   OR game_progress.progress_version != 0
                 )
               )
               OR (
                 game_progress.current_game_question_id IS NOT NULL
                 AND (
                   game_progress.first_question_opened_at IS NULL
                   OR game_progress.progress_version != 1
                   OR game_question_windows.game_question_id IS NULL
                 )
               )`,
          )
          .get().count

        if (invalidProgress !== 0) {
          throw new Error("Game timing migration produced invalid progress")
        }

        const integrity = database.pragma("integrity_check", {
          simple: true,
        })
        const foreignKeyIssues = database.pragma("foreign_key_check")

        if (integrity !== "ok" || foreignKeyIssues.length > 0) {
          throw new Error("Database check failed during game timing migration")
        }

        database.pragma("user_version = 10")
      })

      migrate()
    } finally {
      database.pragma("foreign_keys = ON")
    }
  }

  if (currentVersion < 11) {
    const migrate = database.transaction(() => {
      const counts = {
        games: database.prepare("SELECT COUNT(*) AS count FROM games").get()
          .count,
        options: database
          .prepare("SELECT COUNT(*) AS count FROM game_options")
          .get().count,
        progress: database
          .prepare("SELECT COUNT(*) AS count FROM game_progress")
          .get().count,
        windows: database
          .prepare("SELECT COUNT(*) AS count FROM game_question_windows")
          .get().count,
      }

      database.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_players_id_game_unique
          ON players(id, game_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_game_questions_id_game_unique
          ON game_questions(id, game_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_game_options_id_question_unique
          ON game_options(id, game_question_id);

        CREATE TABLE IF NOT EXISTS game_option_answer_keys (
          game_option_id INTEGER PRIMARY KEY,
          answer_key TEXT NOT NULL UNIQUE,
          CHECK (
            typeof(answer_key) = 'text'
            AND length(answer_key) = 32
            AND answer_key NOT GLOB '*[^A-Za-z0-9_-]*'
          ),
          FOREIGN KEY (game_option_id)
            REFERENCES game_options(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS game_answers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          game_id INTEGER NOT NULL,
          player_id INTEGER NOT NULL,
          game_question_id INTEGER NOT NULL,
          submitted_at TEXT NOT NULL,
          CHECK (
            typeof(submitted_at) = 'text'
            AND length(submitted_at) > 0
            AND julianday(submitted_at) IS NOT NULL
          ),
          FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
          FOREIGN KEY (player_id, game_id)
            REFERENCES players(id, game_id) ON DELETE CASCADE,
          FOREIGN KEY (game_question_id, game_id)
            REFERENCES game_questions(id, game_id) ON DELETE CASCADE,
          UNIQUE (player_id, game_question_id)
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_game_answers_id_question_unique
          ON game_answers(id, game_question_id);

        CREATE TABLE IF NOT EXISTS game_answer_selections (
          answer_id INTEGER NOT NULL,
          game_question_id INTEGER NOT NULL,
          game_option_id INTEGER NOT NULL,
          PRIMARY KEY (answer_id, game_option_id),
          FOREIGN KEY (answer_id, game_question_id)
            REFERENCES game_answers(id, game_question_id) ON DELETE CASCADE,
          FOREIGN KEY (game_option_id, game_question_id)
            REFERENCES game_options(id, game_question_id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_game_answers_game
          ON game_answers(game_id);
        CREATE INDEX IF NOT EXISTS idx_game_answers_player
          ON game_answers(player_id);
        CREATE INDEX IF NOT EXISTS idx_game_answers_question
          ON game_answers(game_question_id);
        CREATE INDEX IF NOT EXISTS idx_game_answer_selections_option
          ON game_answer_selections(game_option_id);

        INSERT INTO game_option_answer_keys (
          game_option_id,
          answer_key
        )
        SELECT
          game_options.id,
          quizwave_answer_key()
        FROM game_options
        LEFT JOIN game_option_answer_keys
          ON game_option_answer_keys.game_option_id = game_options.id
        WHERE game_option_answer_keys.game_option_id IS NULL;

        CREATE TRIGGER IF NOT EXISTS create_game_option_answer_key
        AFTER INSERT ON game_options
        BEGIN
          INSERT INTO game_option_answer_keys (
            game_option_id,
            answer_key
          )
          VALUES (
            NEW.id,
            quizwave_answer_key()
          );
        END;
      `)

      const migratedCounts = {
        games: database.prepare("SELECT COUNT(*) AS count FROM games").get()
          .count,
        keys: database
          .prepare(
            "SELECT COUNT(*) AS count FROM game_option_answer_keys",
          )
          .get().count,
        options: database
          .prepare("SELECT COUNT(*) AS count FROM game_options")
          .get().count,
        progress: database
          .prepare("SELECT COUNT(*) AS count FROM game_progress")
          .get().count,
        windows: database
          .prepare("SELECT COUNT(*) AS count FROM game_question_windows")
          .get().count,
      }

      if (
        migratedCounts.games !== counts.games ||
        migratedCounts.options !== counts.options ||
        migratedCounts.keys !== counts.options ||
        migratedCounts.progress !== counts.progress ||
        migratedCounts.windows !== counts.windows
      ) {
        throw new Error("Game answer migration changed existing data")
      }

      const duplicateKeys = database
        .prepare(
          `SELECT COUNT(*) AS count
           FROM (
             SELECT answer_key
             FROM game_option_answer_keys
             GROUP BY answer_key
             HAVING COUNT(*) > 1
           )`,
        )
        .get().count
      const integrity = database.pragma("integrity_check", {
        simple: true,
      })
      const foreignKeyIssues = database.pragma("foreign_key_check")

      if (
        duplicateKeys !== 0 ||
        integrity !== "ok" ||
        foreignKeyIssues.length > 0
      ) {
        throw new Error("Database check failed during game answer migration")
      }

      database.pragma("user_version = 11")
    })

    migrate()
  }

  if (currentVersion < 12) {
    const migrate = database.transaction(() => {
      const counts = {
        answers: database
          .prepare("SELECT COUNT(*) AS count FROM game_answers")
          .get().count,
        games: database.prepare("SELECT COUNT(*) AS count FROM games").get()
          .count,
        options: database
          .prepare("SELECT COUNT(*) AS count FROM game_options")
          .get().count,
        players: database
          .prepare("SELECT COUNT(*) AS count FROM players")
          .get().count,
        progress: database
          .prepare("SELECT COUNT(*) AS count FROM game_progress")
          .get().count,
        selections: database
          .prepare(
            "SELECT COUNT(*) AS count FROM game_answer_selections",
          )
          .get().count,
        windows: database
          .prepare("SELECT COUNT(*) AS count FROM game_question_windows")
          .get().count,
      }

      database.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_game_answers_full_identity
          ON game_answers(id, game_id, player_id, game_question_id);

        CREATE TABLE IF NOT EXISTS game_answer_scores (
          answer_id INTEGER PRIMARY KEY,
          game_id INTEGER NOT NULL,
          player_id INTEGER NOT NULL,
          game_question_id INTEGER NOT NULL,
          points INTEGER NOT NULL CHECK (points IN (0, 1)),
          FOREIGN KEY (
            answer_id,
            game_id,
            player_id,
            game_question_id
          ) REFERENCES game_answers(
            id,
            game_id,
            player_id,
            game_question_id
          ) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS game_results (
          game_id INTEGER NOT NULL,
          player_id INTEGER NOT NULL,
          score INTEGER NOT NULL CHECK (score >= 0),
          place INTEGER NOT NULL CHECK (place > 0),
          PRIMARY KEY (game_id, player_id),
          FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
          FOREIGN KEY (player_id, game_id)
            REFERENCES players(id, game_id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_game_answer_scores_game
          ON game_answer_scores(game_id);
        CREATE INDEX IF NOT EXISTS idx_game_results_leaderboard
          ON game_results(game_id, place, score DESC);
      `)

      const migratedCounts = {
        answers: database
          .prepare("SELECT COUNT(*) AS count FROM game_answers")
          .get().count,
        games: database.prepare("SELECT COUNT(*) AS count FROM games").get()
          .count,
        options: database
          .prepare("SELECT COUNT(*) AS count FROM game_options")
          .get().count,
        players: database
          .prepare("SELECT COUNT(*) AS count FROM players")
          .get().count,
        progress: database
          .prepare("SELECT COUNT(*) AS count FROM game_progress")
          .get().count,
        selections: database
          .prepare(
            "SELECT COUNT(*) AS count FROM game_answer_selections",
          )
          .get().count,
        windows: database
          .prepare("SELECT COUNT(*) AS count FROM game_question_windows")
          .get().count,
      }

      if (
        Object.entries(counts).some(
          ([name, count]) => migratedCounts[name] !== count,
        )
      ) {
        throw new Error("Game result migration changed existing data")
      }

      const integrity = database.pragma("integrity_check", {
        simple: true,
      })
      const foreignKeyIssues = database.pragma("foreign_key_check")

      if (integrity !== "ok" || foreignKeyIssues.length > 0) {
        throw new Error("Database check failed during game result migration")
      }

      database.pragma("user_version = 12")
    })

    migrate()
  }
}

export { LATEST_SCHEMA_VERSION }
