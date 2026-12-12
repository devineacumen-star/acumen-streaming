CREATE TABLE IF NOT EXISTS private_conversation_hidden (
  conversation_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  hidden_before_message_id INTEGER NOT NULL DEFAULT 0,
  hidden_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, user_id),
  FOREIGN KEY (conversation_id) REFERENCES private_conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_private_conversation_hidden_user
  ON private_conversation_hidden (user_id, conversation_id);
