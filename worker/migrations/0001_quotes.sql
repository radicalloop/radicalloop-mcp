CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  received INTEGER NOT NULL,
  client TEXT,
  payload TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX recent ON quotes(received);
CREATE INDEX client_recent ON quotes(client, received);
CREATE TABLE health (id INTEGER PRIMARY KEY, checked INTEGER NOT NULL);
