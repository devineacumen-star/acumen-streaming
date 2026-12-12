ALTER TABLE community_comments ADD COLUMN parent_id INTEGER REFERENCES community_comments(id) ON DELETE SET NULL;
ALTER TABLE community_comments ADD COLUMN edited_at INTEGER;
ALTER TABLE community_comments ADD COLUMN media_id TEXT;

ALTER TABLE community_posts ADD COLUMN media_id TEXT;

ALTER TABLE community_post_comments ADD COLUMN parent_comment_id INTEGER REFERENCES community_post_comments(id) ON DELETE SET NULL;
ALTER TABLE community_post_comments ADD COLUMN edited_at INTEGER;
ALTER TABLE community_post_comments ADD COLUMN media_id TEXT;

CREATE INDEX IF NOT EXISTS idx_community_comments_parent
  ON community_comments (parent_id, id ASC);
CREATE INDEX IF NOT EXISTS idx_community_post_comments_parent
  ON community_post_comments (post_id, parent_comment_id, id ASC);

CREATE TABLE IF NOT EXISTS community_media (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  original_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_community_media_owner
  ON community_media (owner_user_id, created_at DESC);
