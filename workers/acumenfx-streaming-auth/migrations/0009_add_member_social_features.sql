ALTER TABLE users ADD COLUMN bio TEXT;
ALTER TABLE community_posts ADD COLUMN audience TEXT NOT NULL DEFAULT 'public'
  CHECK (audience IN ('public', 'friends', 'friends_of_friends', 'custom'));

CREATE TABLE IF NOT EXISTS friendships (
  user_low_id TEXT NOT NULL,
  user_high_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_low_id, user_high_id),
  CHECK (user_low_id < user_high_id),
  FOREIGN KEY (user_low_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_high_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS friend_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id TEXT NOT NULL,
  addressee_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (requester_id <> addressee_id),
  FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (addressee_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_friend_requests_incoming
  ON friend_requests (addressee_id, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_friend_requests_outgoing
  ON friend_requests (requester_id, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_friendships_high
  ON friendships (user_high_id, user_low_id);

CREATE TABLE IF NOT EXISTS community_post_audience_members (
  post_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id),
  FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
