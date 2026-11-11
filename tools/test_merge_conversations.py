"""Isolated fixtures only: python3 -m unittest discover -s tools -p 'test_merge_conversations.py'."""

from contextlib import closing, redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from merge_conversations import MergeError, backup_destination, main, merge


class MergeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source.db"
        self.destination = self.root / "destination.db"
        self.backup = self.root / "backup.db"
        migrations = Path(__file__).resolve().parents[1] / "server/migrations"
        for path in (self.source, self.destination):
            with closing(sqlite3.connect(path)) as db:
                for migration in ("002_chats.sql", "003_chat_summaries.sql",
                                  "005_messages_fts.sql", "016_chat_titles.sql"):
                    db.executescript((migrations / migration).read_text())
                db.executescript("""
                    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
                    INSERT INTO settings VALUES ('private', 'keep');
                """)
            self.chat(path, "existing", title="Owner title", session="owner-session")
            self.message(path, "original", "existing", date="2025-01-02")

    def execute(self, path, sql, args=()):
        with closing(sqlite3.connect(path)) as db:
            result = db.execute(sql, args).fetchall()
            db.commit()
            return result

    def chat(self, path, id, title="Imported title", session="source-session"):
        self.execute(path, """INSERT INTO chats
            (id, title, model, archived, pi_session_id, created_at, updated_at, summary, auto_title)
            VALUES (?, ?, 'model', 1, ?, '2025-01-01', '2025-01-02', 'summary', 0)""",
                     (id, title, session))

    def message(self, path, id, chat, date="2025-01-03", attachments="[]"):
        self.execute(path, """INSERT INTO messages
            (id, chat_id, role, content, created_at, attachments_json)
            VALUES (?, ?, 'user', 'searchableword', ?, ?)""", (id, chat, date, attachments))

    def populate(self):
        self.chat(self.source, "imported")
        self.message(self.source, "new", "imported", attachments='[{"path":"a"},{"path":"b"}]')
        self.message(self.source, "later", "existing", date="2025-01-05")
        self.message(self.source, "earlier", "existing", date="2024-01-01")
        self.execute(self.source, "UPDATE chats SET title='Source title', pi_session_id='different', updated_at='2099-01-01' WHERE id='existing'")
        for path in (self.source, self.destination):
            self.execute(path, "INSERT INTO chat_titles VALUES ('existing', 'Old', 0, 'auto', '2025-01-01')")
        for _ in range(2):
            self.execute(self.source, "INSERT INTO chat_titles VALUES ('imported', 'New', 1, 'manual', '2025-01-03')")
        self.execute(self.source, "UPDATE settings SET value='do not import'")

    def test_preview_apply_idempotence_metadata_and_fts(self):
        self.populate()
        original_source = self.source.read_bytes()
        original_destination = self.destination.read_bytes()
        preview = merge(self.source, self.destination)
        self.assertEqual((preview["new_chats"], preview["new_messages"], preview["new_chat_titles"]), (1, 3, 1))
        self.assertEqual(preview["new_message_attachments"], 2)
        self.assertEqual(preview["attachment_chat_ids"], ["imported"])
        self.assertEqual(preview["affected_chat_ids"], ["existing", "imported"])
        self.assertEqual(self.destination.read_bytes(), original_destination)
        before = self.execute(self.destination, "SELECT * FROM chats WHERE id='existing'")[0]
        result = merge(self.source, self.destination, apply=True, backup=self.backup)
        self.assertTrue(result["backup_created"])
        self.assertEqual(self.backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.execute(self.backup, "SELECT count(*) FROM messages"), [(1,)])
        self.assertEqual(self.execute(self.backup, "PRAGMA integrity_check"), [("ok",)])
        after = self.execute(self.destination, "SELECT * FROM chats WHERE id='existing'")[0]
        self.assertEqual(after[:6] + after[7:], before[:6] + before[7:])
        self.assertEqual(after[6], "2025-01-05")
        self.assertEqual(self.execute(self.destination, "SELECT pi_session_id, updated_at FROM chats WHERE id='imported'"), [("", "2025-01-03")])
        self.assertEqual(self.execute(self.destination, "SELECT count(*) FROM messages_fts WHERE messages_fts MATCH 'searchableword'"), [(4,)])
        self.assertEqual(self.execute(self.destination, "SELECT value FROM settings"), [("keep",)])
        self.assertEqual(self.source.read_bytes(), original_source)
        again = merge(self.source, self.destination, apply=True, backup=self.root / "second.db")
        self.assertEqual([again[key] for key in ("new_chats", "new_messages", "new_chat_titles", "new_message_attachments")], [0, 0, 0, 0])
        self.assertEqual(again["affected_chat_ids"], [])

    def test_each_conflict_refuses_without_content_or_backup(self):
        self.chat(self.source, "other")
        for column, value in (("chat_id", "other"), ("role", "assistant"),
                              ("content", "PRIVATE"), ("thinking", "PRIVATE"),
                              ("tools_json", '["PRIVATE"]'),
                              ("attachments_json", '["PRIVATE"]')):
            with self.subTest(column=column):
                old = self.execute(self.source, f"SELECT {column} FROM messages WHERE id='original'")[0][0]
                self.execute(self.source, f"UPDATE messages SET {column}=? WHERE id='original'", (value,))
                before = self.destination.read_bytes()
                stderr = io.StringIO()
                with redirect_stderr(stderr):
                    code = main([str(self.source), str(self.destination), "--apply", "--backup", str(self.backup)])
                self.assertEqual(code, 1)
                self.assertIn("1 conflicting message IDs", stderr.getvalue())
                self.assertNotIn("PRIVATE", stderr.getvalue())
                self.assertFalse(self.backup.exists())
                self.assertEqual(self.destination.read_bytes(), before)
                self.execute(self.source, f"UPDATE messages SET {column}=? WHERE id='original'", (old,))

    def test_schema_mismatch_refused_and_title_mismatch_skipped(self):
        self.execute(self.source, "ALTER TABLE chat_titles ADD COLUMN extra TEXT")
        self.assertTrue(merge(self.source, self.destination)["chat_titles_skipped"])
        self.execute(self.source, "ALTER TABLE messages ADD COLUMN extra TEXT")
        with self.assertRaisesRegex(MergeError, "schema mismatch: messages"):
            merge(self.source, self.destination)

    def test_backup_required_and_never_overwritten(self):
        self.populate()
        with self.assertRaisesRegex(MergeError, "requires --backup"):
            merge(self.source, self.destination, apply=True)
        self.backup.write_text("keep")
        with self.assertRaises(FileExistsError):
            merge(self.source, self.destination, apply=True, backup=self.backup)
        self.assertEqual(self.backup.read_text(), "keep")
        self.assertEqual(self.execute(self.destination, "SELECT count(*) FROM messages"), [(1,)])

    def test_failure_rolls_back_all_inserts_and_keeps_backup(self):
        self.populate()
        self.execute(self.destination, """CREATE TRIGGER fail_merge BEFORE INSERT ON messages
            BEGIN SELECT RAISE(ABORT, 'private trigger error'); END""")
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            code = main([str(self.source), str(self.destination), "--apply", "--backup", str(self.backup)])
        self.assertEqual(code, 1)
        self.assertNotIn("private trigger error", stderr.getvalue())
        self.assertEqual(self.execute(self.destination, "SELECT count(*) FROM chats"), [(1,)])
        self.assertEqual(self.execute(self.destination, "SELECT count(*) FROM messages"), [(1,)])
        self.assertEqual(self.execute(self.backup, "SELECT count(*) FROM messages"), [(1,)])

    def test_missing_destination_not_created_and_cli_json(self):
        missing = self.root / "missing.db"
        with self.assertRaises(FileNotFoundError):
            merge(self.source, missing)
        self.assertFalse(missing.exists())
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            self.assertEqual(main([str(self.source), str(self.destination)]), 0)
        self.assertEqual(json.loads(stdout.getvalue())["mode"], "dry-run")

    def test_foreign_key_violation_refused(self):
        self.message(self.source, "orphan", "missing")
        with self.assertRaisesRegex(MergeError, "foreign-key check failed"):
            merge(self.source, self.destination, apply=True, backup=self.backup)
        self.assertFalse(self.backup.exists())

    def test_backup_runs_while_destination_write_lock_is_held(self):
        def verify_lock(destination, backup):
            with closing(sqlite3.connect(destination, timeout=0)) as competitor:
                with self.assertRaisesRegex(sqlite3.OperationalError, "locked"):
                    competitor.execute("BEGIN IMMEDIATE")
            backup_destination(destination, backup)

        with patch("merge_conversations.backup_destination", side_effect=verify_lock) as snapshot:
            merge(self.source, self.destination, apply=True, backup=self.backup)
        snapshot.assert_called_once()

    def test_affected_active_or_queued_turns_refuse_but_unrelated_allow(self):
        self.populate()
        for table in ('chat_run_journal', 'queued_messages'):
            self.execute(self.destination, f'CREATE TABLE {table} (chat_id TEXT)')
            self.execute(self.destination, f'INSERT INTO {table} VALUES (\'existing\')')
            with self.assertRaisesRegex(MergeError, 'active or queued'):
                merge(self.source, self.destination, apply=True, backup=self.backup)
            self.assertFalse(self.backup.exists())
            self.execute(self.destination, f'DELETE FROM {table}')
        self.execute(self.destination, "INSERT INTO chat_run_journal VALUES ('unrelated')")
        result = merge(self.source, self.destination, apply=True, backup=self.backup)
        self.assertEqual(result['new_messages'], 3)

    def test_wal_backup_includes_committed_wal(self):
        with closing(sqlite3.connect(self.destination)) as writer:
            writer.execute("PRAGMA journal_mode=WAL")
            writer.execute("UPDATE settings SET value='wal value'")
            writer.commit()
            self.populate()
            merge(self.source, self.destination, apply=True, backup=self.backup)
            self.assertEqual(self.execute(self.backup, "SELECT value FROM settings"), [("wal value",)])
            self.assertEqual(self.execute(self.backup, "SELECT count(*) FROM messages"), [(1,)])


if __name__ == "__main__":
    unittest.main()
