ALTER TABLE private_media ADD COLUMN message_id INTEGER REFERENCES private_messages(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_private_media_message
  ON private_media (message_id)
  WHERE message_id IS NOT NULL;
