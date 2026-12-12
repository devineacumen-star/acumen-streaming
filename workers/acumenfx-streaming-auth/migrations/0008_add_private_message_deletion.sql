ALTER TABLE private_messages ADD COLUMN deleted_for_everyone_at INTEGER;
ALTER TABLE private_messages ADD COLUMN deleted_for_everyone_by TEXT;
CREATE TABLE IF NOT EXISTS private_message_hidden (
  message_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  hidden_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id),
  FOREIGN KEY (message_id) REFERENCES private_messages(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_private_message_hidden_user ON private_message_hidden (user_id, message_id);
