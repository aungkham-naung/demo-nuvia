CREATE TABLE IF NOT EXISTS messages (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  source_id     INT NULL,              -- id from the Hugging Face dataset
  text          TEXT NOT NULL,
  answer_label    VARCHAR(40) NULL,      -- dataset comes with an answer key
  embedding     VECTOR(1024) NULL,     -- from Voyage
  ai_label      VARCHAR(40) NULL,
  ai_confidence FLOAT NULL,
  ai_reason     TEXT NULL,
  neighbors     JSON NULL,             -- the 5 similar examples used for this decision
  status        ENUM('seed','queued','pending','reviewed') NOT NULL DEFAULT 'queued',
  final_label   VARCHAR(40) NULL,      -- what a human (or the answer key) says it is
  review_note   TEXT NULL,             -- the "why" when the AI was wrong
  reviewed_at   DATETIME NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source        VARCHAR(20) NOT NULL DEFAULT 'dataset',  -- 'dataset' or 'manual'
  UNIQUE KEY uq_source (source_id),
  KEY idx_status (status)
);