#!/usr/bin/env python3
"""Merge conversation history only. Quiesce affected chats; copy attachments separately.

Usage: python3 tools/merge_conversations.py SOURCE DESTINATION [--apply --backup PATH]
The default is a read-only JSON preview. Backups are plaintext, owner-only SQLite
snapshots and must use a new path. No sessions, files, settings or queues migrate.
"""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys


class MergeError(Exception):
    """A safe, content-free diagnostic."""


CONFLICT_COLUMNS = (
    "chat_id", "role", "content", "thinking", "tools_json", "attachments_json"
)
TITLE_COLUMNS = ("chat_id", "title", "turn", "source", "created_at")


def connect(path, writable=False):
    path = Path(path).resolve(strict=True)
    return sqlite3.connect(path.as_uri() + ("?mode=rw" if writable else "?mode=ro"),
                           uri=True, isolation_level=None, timeout=5)


def schema(db, table):
    return db.execute(f'PRAGMA table_xinfo("{table}")').fetchall()


def check(db):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise MergeError("Database integrity check failed")
    if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
        raise MergeError("Database foreign-key check failed")


def rows(db, table, columns):
    names = ", ".join('"' + name.replace('"', '""') + '"' for name in columns)
    return [dict(zip(columns, row)) for row in
            db.execute(f'SELECT {names} FROM "{table}" ORDER BY rowid')]


def insert(db, table, columns, row):
    names = ", ".join('"' + name.replace('"', '""') + '"' for name in columns)
    placeholders = ", ".join("?" for _ in columns)
    db.execute(f'INSERT INTO "{table}" ({names}) VALUES ({placeholders})',
               [row[name] for name in columns])


def backup_destination(destination, backup):
    # Reserve a new owner-only file; never overwrite an existing file or symlink.
    fd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    try:
        # Using the writer connection's backup API inside its transaction hangs.
        # The separate reader sees the committed pre-merge state while our
        # BEGIN IMMEDIATE prevents any other writer from changing it.
        with closing(connect(destination)) as reader, closing(connect(backup, True)) as target:
            reader.backup(target)
            check(target)
    except BaseException:
        Path(backup).unlink()
        raise


def merge(source, destination, *, apply=False, backup=None):
    source = Path(source).resolve(strict=True)
    destination = Path(destination).resolve(strict=True)
    if source.samefile(destination):
        raise MergeError("Source and destination must be different files")
    if apply and backup is None:
        raise MergeError("--apply requires --backup with a new file path")
    with closing(connect(source)) as src, closing(connect(destination, apply)) as dst:
        src.execute("PRAGMA foreign_keys = ON")
        dst.execute("PRAGMA foreign_keys = ON")
        src.execute("BEGIN")
        dst.execute("BEGIN IMMEDIATE" if apply else "BEGIN")
        try:
            check(src)
            check(dst)
            columns = {}
            required = {
                "chats": {"id", "pi_session_id", "updated_at"},
                "messages": {"id", "created_at", *CONFLICT_COLUMNS},
            }
            for table in ("chats", "messages"):
                definition = schema(src, table)
                if not definition or definition != schema(dst, table):
                    raise MergeError(f"Column schema mismatch: {table}")
                columns[table] = [col[1] for col in definition if col[6] == 0]
                if not required[table].issubset(columns[table]):
                    raise MergeError(f"Required columns missing: {table}")

            old_chats = {row["id"]: row for row in rows(dst, "chats", columns["chats"])}
            new_chats = [row for row in rows(src, "chats", columns["chats"])
                         if row["id"] not in old_chats]
            old_messages = {row["id"]: row for row in rows(dst, "messages", columns["messages"])}
            new_messages = []
            conflicts = 0
            for row in rows(src, "messages", columns["messages"]):
                old = old_messages.get(row["id"])
                if old is None:
                    new_messages.append(row)
                elif any(row[key] != old[key] for key in CONFLICT_COLUMNS):
                    conflicts += 1
            if conflicts:
                raise MergeError(f"Refusing merge: {conflicts} conflicting message IDs")

            title_schema = schema(src, "chat_titles")
            merge_titles = bool(title_schema) and title_schema == schema(dst, "chat_titles")
            merge_titles = merge_titles and [col[1] for col in title_schema] == list(TITLE_COLUMNS)
            new_titles = []
            if merge_titles:
                seen = {tuple(row.values()) for row in rows(dst, "chat_titles", TITLE_COLUMNS)}
                for row in rows(src, "chat_titles", TITLE_COLUMNS):
                    key = tuple(row.values())
                    if key not in seen:
                        seen.add(key)
                        new_titles.append(row)

            attachment_count = 0
            attachment_chats = set()
            for row in new_messages:
                try:
                    attachments = json.loads(row["attachments_json"])
                except (TypeError, ValueError):
                    raise MergeError("Invalid new-message attachments JSON") from None
                if not isinstance(attachments, list):
                    raise MergeError("New-message attachments must be a JSON array")
                attachment_count += len(attachments)
                if attachments:
                    attachment_chats.add(row["chat_id"])
            affected = {row["id"] for row in new_chats}
            affected.update(row["chat_id"] for row in new_messages + new_titles)
            report = {
                "mode": "apply" if apply else "dry-run",
                "new_chats": len(new_chats),
                "new_messages": len(new_messages),
                "new_chat_titles": len(new_titles),
                "chat_titles_skipped": not merge_titles,
                "new_message_attachments": attachment_count,
                "attachment_chat_ids": sorted(attachment_chats),
                "affected_chat_ids": sorted(affected),
                "backup_created": False,
            }
            if apply:
                # Check under the write reservation: no affected conversation may
                # have an executing or queued turn while its history changes.
                for table in ("chat_run_journal", "queued_messages"):
                    if schema(dst, table):
                        busy = {row[0] for row in dst.execute(f'SELECT chat_id FROM "{table}"')}
                        if busy & affected:
                            raise MergeError("Affected conversations have active or queued turns")
                backup_destination(destination, backup)
                report["backup_created"] = True
                for row in new_chats:
                    row["pi_session_id"] = ""
                    insert(dst, "chats", columns["chats"], row)
                for row in new_messages:
                    insert(dst, "messages", columns["messages"], row)
                    dst.execute("UPDATE chats SET updated_at = max(updated_at, ?) WHERE id = ?",
                                (row["created_at"], row["chat_id"]))
                for row in new_titles:
                    insert(dst, "chat_titles", TITLE_COLUMNS, row)
                check(dst)
                dst.execute("COMMIT")
            else:
                dst.execute("ROLLBACK")
            return report
        except BaseException:
            if dst.in_transaction:
                dst.execute("ROLLBACK")
            raise
        finally:
            src.execute("ROLLBACK")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("destination")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--backup", type=Path)
    args = parser.parse_args(argv)
    try:
        report = merge(args.source, args.destination, apply=args.apply, backup=args.backup)
    except MergeError as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error):
        # SQLite errors (including trigger errors) may contain private content.
        print(json.dumps({"error": "Database or filesystem operation failed; merge not committed"}),
              file=sys.stderr)
        return 1
    print(json.dumps(report, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
