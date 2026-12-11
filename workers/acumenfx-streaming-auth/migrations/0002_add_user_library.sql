CREATE TABLE IF NOT EXISTS user_library (
  user_id INTEGER PRIMARY KEY,
  watchlist TEXT NOT NULL DEFAULT '[]',
  history TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
