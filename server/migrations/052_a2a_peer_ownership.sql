-- Previously every inbound row belonged to the one shared legacy credential.
ALTER TABLE a2a_inbound_tasks RENAME TO a2a_inbound_tasks_legacy;
CREATE TABLE a2a_inbound_tasks (
  id TEXT PRIMARY KEY, peer_id TEXT NOT NULL, message_id TEXT NOT NULL,
  context_id TEXT NOT NULL, chat_id TEXT NOT NULL, run_id TEXT NOT NULL,
  digest TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL,
  response_text TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(peer_id, message_id)
);
INSERT INTO a2a_inbound_tasks
  SELECT id, 'legacy', message_id, context_id, chat_id, run_id, digest,
         created_at, state, response_text, updated_at FROM a2a_inbound_tasks_legacy;
DROP TABLE a2a_inbound_tasks_legacy;
CREATE INDEX idx_a2a_inbound_context ON a2a_inbound_tasks(peer_id, context_id);
CREATE INDEX idx_a2a_inbound_run ON a2a_inbound_tasks(run_id);

-- Snapshot the authenticated display name; never relabel old messages later.
ALTER TABLE messages ADD COLUMN a2a_peer_name TEXT;

-- Re-pair each caller explicitly; never copy the old shared credential.
DELETE FROM secrets WHERE key = 'a2a.server-key';
