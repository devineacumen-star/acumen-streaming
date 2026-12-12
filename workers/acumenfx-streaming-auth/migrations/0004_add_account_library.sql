CREATE TABLE IF NOT EXISTS account_library (
  user_id TEXT PRIMARY KEY,
  watchlist TEXT NOT NULL DEFAULT '[]',
  history TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_account_library_updated
  ON account_library (updated_at DESC);
