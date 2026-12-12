ALTER TABLE users ADD COLUMN nationality TEXT;
ALTER TABLE users ADD COLUMN gender TEXT;
ALTER TABLE users ADD COLUMN date_of_birth TEXT;
ALTER TABLE users ADD COLUMN residence TEXT;
ALTER TABLE users ADD COLUMN languages TEXT;
ALTER TABLE users ADD COLUMN interests TEXT;
ALTER TABLE users ADD COLUMN occupation TEXT;
ALTER TABLE users ADD COLUMN profile_visibility TEXT NOT NULL DEFAULT '{}';

-- New audience column avoids changing the existing SQLite CHECK constraint.
ALTER TABLE community_posts ADD COLUMN audience_v2 TEXT NOT NULL DEFAULT 'verified';
UPDATE community_posts SET audience_v2 = audience;

CREATE TABLE IF NOT EXISTS profile_visibility_members (
  owner_user_id TEXT NOT NULL,
  field_name TEXT NOT NULL,
  viewer_user_id TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, field_name, viewer_user_id),
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (viewer_user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_profile_visibility_members_viewer
  ON profile_visibility_members (viewer_user_id, owner_user_id);
CREATE INDEX IF NOT EXISTS idx_community_posts_audience_v2
  ON community_posts (audience_v2, status, id DESC);
