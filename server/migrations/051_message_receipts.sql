-- Receipt lifetime follows the chat, not the queue/run or a retry TTL.
CREATE TABLE message_receipts (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  client_message_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  acceptance_json TEXT NOT NULL,
  PRIMARY KEY (chat_id, client_message_id)
);
ALTER TABLE messages ADD COLUMN client_message_id TEXT;
ALTER TABLE queued_messages ADD COLUMN client_message_id TEXT;
