ALTER TABLE users ADD COLUMN username text;
CREATE UNIQUE INDEX users_username_key ON users (lower(username));
