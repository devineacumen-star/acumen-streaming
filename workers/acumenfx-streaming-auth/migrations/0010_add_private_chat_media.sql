CREATE TABLE IF NOT EXISTS private_media (
  id TEXT PRIMARY KEY,
  conversation_id INTEGER NOT NULL,
  uploader_user_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  original_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES private_conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (uploader_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_private_media_conversation
  ON private_media (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_private_media_uploader
  ON private_media (uploader_user_id, created_at DESC);
