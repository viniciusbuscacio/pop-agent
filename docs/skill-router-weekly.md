# Offline weekly Skill Router metrics

`tools/skill_router_weekly.py` is an **opt-in offline report**, not a router,
server maintenance job or product Task. Python 3 stdlib on Linux and Node
>=22.19 are required. No installed Python/Node dependencies, LLM calls,
network calls, session reconstruction or `skill_read` inspection. The existing
[operational analyzer](skill-router-log-report.md) is invoked locally through
stdin. Nothing is installed or activated by running the tests.

## Run manually first

Use a private state directory **outside the owner's Files tree**. Output may be a dedicated folder in Files so the owner can read the report. Example placeholders:

```sh
python3 /opt/pop-source/tools/skill_router_weekly.py \
  --data-dir /srv/pop-data \
  --output-dir /var/lib/pop-router-weekly/reports \
  --state-dir /var/lib/pop-router-weekly/state \
  --analyzer /opt/pop-source/tools/skill-router-log-report.ts \
  --node /usr/bin/node \
  --unit pop-agent-service
```

Optional arguments:

- `--now 2026-11-29T00:00:00Z`: fixed UTC instant for repeatable analysis.
- `--journal-file /private/synthetic-journal.jsonl`: local JSONL instead of
  journalctl; accepts the analyzer's journal or archive envelope fields.
- `--labels /private/reviewed-labels.json`: explicit reviewed evidence below.

The two windows are `[now-7 days, now)` and `[now-14 days, now-7 days)`.
Collection uses `journalctl -u UNIT --since START --until END -o json` with
UTC and no pager, followed by exact half-open filtering. Only messages beginning
`pop skill shadow:` or `pop skills announced:` reach the analyzer; unrelated
journal output is never archived. Missing/invalid timestamps on router entries
fail collection rather than assigning them to a guessed week. Malformed router
payloads with valid envelopes are counted by the analyzer and warned about.

SQLite is opened with `mode=ro` and `query_only`; no migration or write is
attempted. Queries select only user-row IDs, chat IDs, creation times,
client/platform, chat pi-session IDs and optional task-run chat membership.
They do not select message text, tool output, client IPs, settings or secrets.
The connection uses one read transaction; journal and database collection are
not a single cross-source snapshot. Do not use `immutable=1` against a live WAL
database. Give the reporting account read/traverse access to the database,
its directory and existing WAL/SHM sidecars; if read-only WAL access is not
available, collection must fail, not fall back to a write-capable connection.

### Outputs and failure behavior

- `OUTPUT/weekly-latest.md`: Portuguese human summary, as requested.
- `OUTPUT/weekly-latest.json`: complete aggregates, windows and limitations.
- `STATE/last-success.json`: generated timestamp and SHA-256 for both reports.
- `STATE/weekly.lock`: advisory nonblocking lock; all jobs must share this state
  directory. A second concurrent job exits nonzero.

No hourly archive accumulates. Temporary files are private and staged on each destination mount, flushed and
atomically renamed. This works with systemd ReadWritePaths bind mounts and
separate state/output filesystems. No temporary file in output is deleted on
failure: it is retained for recoverable owner cleanup. Only private STATE
staging files are removed; STATE must remain outside Files. No user-content cleanup occurs.
Collection, validation, analyzer or rendering failures exit nonzero and leave
previous reports/last-success unchanged. An empty journal produces an explicit
warning, **not a healthy assessment**. An empty database is a valid zero-row
sample, not proof no activity occurred.

Each file replacement is atomic, not a transaction across three paths. A crash
or filesystem failure between renames may leave different generations; consumers
must verify both hashes against last-success before treating the set as complete.
A later successful run replaces the fixed filenames. Interrupted staging may
leave temporary files; no broad cleanup is performed. Keep output/state trusted,
non-shared directories (created with mode 0700; reports with mode 0600).

Collection/subprocess bounds: 60 seconds per subprocess, 256 MiB stdout, 250,000
lines and 1 MiB per line; database query deadline 30 seconds and at most 250,000
selected metadata rows. These limits fail closed, never truncate into a successful
report. Journal stdout includes unrelated lines in the collection bound, even
though those lines are discarded immediately. Labels are bounded to 256 MiB and
5,000 records. Use an absolute Node path for nonstandard installations; child
processes receive only a minimal PATH/locale/timezone environment, not provider
credentials or `NODE_OPTIONS`. Stderr and input data are not echoed on failure.

## Operational is not quality

Operational output preserves the tested analyzer's package-version **and tarball
hash and explicit mode** grouping (unknown mode is never inferred from the log prefix), query-latency n/median/p95/max, status/failure counts, cap hits,
missing fields, event deduplication, announcement new totals and zero-new events.
The wrapper removes per-chat announcement IDs. Event counts are never claimed
to be distinct messages, and announcements are not attributed to package versions
without a join. Cap hits do not prove useful omissions; zero-new events can mean
skills were already in context. No percentages divide events by user messages.

Database origin counts mean **recorded client**, not human authorship. Null or
absent client/platform are explicitly `unknown`. `role=user` is not proof of
human origin. `taskRunChatUserRows` marks automation-associated chats only: a
later human message in such a chat cannot be declared automated. A missing
optional schema is reported as unavailable, not zero automation. Session IDs
are counted as present but never exported or used for heuristic joins.

Observed timestamp minima/maxima do not prove continuous retention. DB rows and
journal events can independently have gaps. Operational comparison requires router observations in both windows, known
modes and version/hash identities, and strictly equal observed identity sets.
Malformed diagnostics also prevent comparison. Announcement-only windows do not
qualify. The JSON explains why comparison is unavailable; any available delta
is observed event volume, not retention-normalized or causal performance.

The Portuguese summary comes first, with metadata inventory (not semantic
analysis), delivery-review and necessity-review sample sizes separately, and
counts for pertinent/noisy/optional/unclassified deliveries. Whole-population
new-skill reach is unavailable without a reliable message-to-announcement join.
Operation in the summary is restricted to the latest timestamp-known active
package/version/hash; no active identity is invented when absent or incomplete.
Cap percentages use only routed events with a known cap. Details retain both
windows and all observed package/mode groups. Empty latency samples render as
`indisponível`; top-five lists and comparisons use prose/tables, not embedded JSON.

## Reviewed quality labels (optional)

Labels are **manual evidence contracts**, not generated ground truth. A reviewer
must verify each turn's actual available context and new deliveries separately;
this tool does not reconstruct branches/compaction or infer relevance from reads.
No label/rationale/turn ID is copied to the report. Keep labels private. The JSON
below is a synthetic template, **not owner data**, and must not be used unchanged
against a real DB:

```json
{
  "schemaVersion": 1,
  "protocol": "manual-context-review-v1",
  "turns": [
    {
      "messageId": "synthetic-message-id",
      "chatId": "synthetic-chat-id",
      "reviewedAt": "2026-11-29T00:00:00Z",
      "rationale": "Synthetic example: reviewed active context and new announcements.",
      "expected": [["skill-a", "skill-b"], ["skill-c"]],
      "deliveredNew": ["skill-b", "skill-noise", "skill-unclassified"],
      "availableBefore": ["skill-c"],
      "classifications": {
        "skill-b": "pertinent",
        "skill-c": "pertinent",
        "skill-noise": "noise"
      },
      "evidenceVerified": true
    }
  ]
}
```

`turns: []` is a valid empty template. Every record must contain exactly the
shown fields. Root `protocol` is optional; other root keys are rejected. Duplicate
JSON keys, turn IDs, list slugs, empty/overlapping expected groups, unknown slugs
in classifications, and overlap of deliveredNew/availableBefore are rejected.
Every expected group is an alternative set: any one member suffices. `expected: null` means necessities were not reviewed (e.g. a noise-only review); it does not assert zero omissions. `expected: []` explicitly means no skill was necessary. Coverage/omission sample counts are separate from delivery-review counts. A slug
classified `noise` cannot appear in an expected group. Classifications are only
`pertinent`, `noise`, or `optional`; absent classifications remain unknown.

IDs must identify an actual user row with the exact chat ID. Labeled rows older than the reporting window are validated by ID but excluded from both weekly aggregates, so a retained label does not break later hourly runs.
Review time must be explicit UTC, no earlier than the message and no later than
`--now`. Unknown/deleted IDs fail validation; keep the evidence archive consistent with intentional deletion. `evidenceVerified` must
be boolean; false records are validated but **excluded** from quality metrics.
The tool cannot independently prove a human's attestation is correct.

Quality is computed solely over verified records:

- Turns receiving new summaries and their percentage within the evaluated sample only.
- Exact evaluated count, total user rows, unlabeled, unverified and unevaluated
  counts, and evaluated/total sample coverage.
- Needed-group coverage from `availableBefore UNION deliveredNew`; omissions
  counted as groups, affected turns and distinct chats; top five missing groups.
- New deliveries classified pertinent/noise/optional/unclassified; total and
  classified denominators reported separately. When any new delivery is
  unclassified, human output uses counts only and noise/pertinence percentages
  are null in JSON. For fully classified deliveries the denominator includes
  optional deliveries; `deliveryClassificationComplete` and
  `deliveryPercentageDenominator` make this scope explicit.
- Noise occurrences per evaluated turn and percentage of evaluated turns with
  at least one new noise delivery (rates stay null for partial classification);
  top five newly delivered noise slugs.

A zero denominator produces JSON `null`, never 0% or 100%. Counts of zero in an
empty evaluated sample are not a population assessment. Unclassified deliveries
are not assumed pertinent/noise. Manual nonrandom sampling and reviewer bias are
explicit; no extrapolation to all traffic is warranted.

Quality comparison requires a nonempty explicit `protocol` applying to records
in **both** weeks and at least one verified turn in each; otherwise it is
`notComparable`. Reusing the same protocol asserts identical review rules, not
matched cohorts or statistical significance. Change the identifier when rules
change. A coverage delta still remains null when either needed-group denominator
is zero. Equal schema versions alone do not establish comparable quality.

## Optional hourly systemd preparation — do not activate before review

This is a standalone operator timer, **not** a product Task (which would call a
model). Have the owner review paths, read-only permissions, retention and resource
limits. The account needs journal read access (often `systemd-journal` group) and
read-only DB/WAL access, not provider secrets. Group membership may permit reading
other host journal entries; approve that privilege explicitly. The code filters
by the configured unit and never stores unrelated lines.

Example `/etc/systemd/system/pop-router-weekly.service`:

```ini
[Unit]
Description=Offline weekly Skill Router report (no model calls)

[Service]
Type=oneshot
User=pop-router-metrics
Group=pop-router-metrics
SupplementaryGroups=systemd-journal
UMask=0077
StateDirectory=pop-router-weekly
StateDirectoryMode=0700
ExecStart=/usr/bin/python3 /opt/pop-source/tools/skill_router_weekly.py --data-dir /srv/pop-data --output-dir /var/lib/pop-router-weekly/reports --state-dir /var/lib/pop-router-weekly/state --analyzer /opt/pop-source/tools/skill-router-log-report.ts --node /usr/bin/node --unit pop-agent-service
ProtectSystem=strict
ProtectHome=true
ReadOnlyPaths=/srv/pop-data /opt/pop-source
ReadWritePaths=/var/lib/pop-router-weekly
PrivateTmp=true
PrivateNetwork=true
NoNewPrivileges=true
TimeoutStartSec=5min
MemoryMax=1G
```

Example `/etc/systemd/system/pop-router-weekly.timer`:

```ini
[Unit]
Description=Refresh rolling weekly Skill Router report hourly

[Timer]
OnCalendar=hourly
Persistent=true
Unit=pop-router-weekly.service

[Install]
WantedBy=timers.target
```

After review only, an administrator can install these files, provision read-only
ACLs for the dedicated account, run `systemd-analyze verify` on the actual units,
then `systemctl daemon-reload` and `systemctl enable --now pop-router-weekly.timer`.
Those commands are documentation only; this change does not execute them. Inspect
service exit status and last-success hashes/timestamp; an old report must not be
mistaken for a fresh successful run. `Persistent=true` catches a missed calendar
activation after downtime; it does not backfill hourly report archives.

## Synthetic validation

```sh
python3 -m unittest discover -s tools -p 'test_skill_router_weekly.py' -v
python3 tools/skill_router_weekly.py --help
```

Tests use temporary SQLite/journal/label fixtures and the actual Node analyzer;
they never access the production database, journal, router or network. They cover
alternatives, existing context, missing labels, unknown origins, window edges,
strict validation, empty journals, comparison rules, locks, bounds, subprocess
failure, deterministic output and preservation of previous successful reports.
