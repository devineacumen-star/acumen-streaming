CREATE TABLE IF NOT EXISTS community_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content_type TEXT NOT NULL CHECK (content_type IN ('movie', 'tv', 'football')),
  target_id TEXT NOT NULL,
  target_title TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL,
  user_id TEXT,
  body TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_community_comments_target
  ON community_comments (content_type, target_id, status, id DESC);

CREATE TABLE IF NOT EXISTS community_comment_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id INTEGER NOT NULL,
  reporter_hash TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'Other',
  created_at INTEGER NOT NULL,
  UNIQUE (comment_id, reporter_hash),
  FOREIGN KEY (comment_id) REFERENCES community_comments(id) ON DELETE CASCADE
);
