# Offline Skill Router log report

Run with Node >=22.19 (no installed dependencies needed). The tool reads only
stdin and writes one JSON report to stdout; it does not open a database, start
the router, read the vault, contact the network or change the server.

Use the actual systemd unit name and explicit UTC bounds for repeatable samples:

```sh
set -o pipefail
journalctl -u pop-agent-service --utc \
  --since '2026-11-28 00:00:00 UTC' --until '2026-11-29 00:00:00 UTC' \
  --output=json --no-pager |
  node tools/skill-router-log-report.ts > /private/path/router-report.json
```

Or analyze an already authorized, local archive:

```sh
node tools/skill-router-log-report.ts < /private/path/router.jsonl
```

Each JSONL envelope can use journal fields `MESSAGE`, `__REALTIME_TIMESTAMP`,
`_PID`, or archive fields `message`, `timestampUs`, `pid`. Timestamp units are
Unix microseconds (prefer decimal strings to preserve precision). PID is optional
and is never used to join records. Missing timestamps are counted; invalid
supplied timestamps/PIDs make a router line malformed. The report's time windows
are observed envelope minima/maxima, not the requested journal bounds or the
router's internal timestamp. Missing events and journal rotation cannot be
reconstructed.

Only messages starting with `pop skill shadow:` (JSON diagnostics) or
`pop skills announced: chat=ID routed=N new=M` (followed by M space-separated
slugs, no literal brackets) are analyzed. Unrelated logs are ignored. Recognizable
router-shaped lines with invalid JSON/schema are counted as malformed, not
silently included in statistics. Missing package version/hash is retained as
unknown (JSON null); supplied versions must be nonempty and supplied package
SHA-256 values must have 64 hex digits. Routed events require nonnegative `queryMs`, candidate
count and matching unique slugs. Optional measured counts must be nonnegative.
Unknown fields are ignored, never copied to output.

## Reading the JSON

- `input` preserves valid router line counts, duplicate event IDs, standalone
  announcement line counts, ignored lines and malformed router lines.
- `overall` and `packages` aggregate unique diagnostic events. `packageModes`
  further splits exact version/hash pairs by explicit `active`, `shadow` or
  `unknown` mode. Missing/unrecognized mode is never inferred from the legacy
  event prefix. `modeCounts` exposes this split, including unknowns.
  `latestActiveObservation` selects the latest timestamp-known active diagnostic,
  not the greatest version string; missing identity stays null. Package groups
  use **both** version and tarball SHA-256; revision counts are diagnostic vault
  revisions, not release versions. Missing revisions/IDs are explicit counters.
- `eventId` deduplication is global, first valid occurrence wins. Missing IDs
  are retained without heuristic deduplication. `statusCounts` and `failureEvents`
  are event counts, **not turn counts**.
- `statusClassCounts` explicitly classifies `routed`, historical `compared` and
  `ready` as success; `notready`, `busy`, `stale`, `input-limit` and
  `model-unavailable` as not-executed; `warning`, `mapping`, `query-error`,
  `query-timeout`, `wait-timeout`, `init-error`, `init-timeout`, `close-error`,
  `error` and `invalidprojection` as failure. Every other status remains unknown,
  even with a comparison ID or fallback field. Raw status counts are retained.
- `distinctFailedAttemptsWithId` counts unique `comparisonId` values on explicitly
  classified failures. Thus `query-error` and `wait-timeout` for one attempt
  count once while both failure events remain counted. Without an ID, failures
  (including lifecycle failures) are `unidentifiedFailureEvents`, never invented
  distinct attempts. `missingComparisonId` includes lifecycle events where its
  absence is normal. Group counts need not sum to overall distinct attempts if
  an ID spans packages or modes.
- `routedQueryMs` covers routed events only: n, arithmetic median, nearest-rank
  p95 (`ceil(0.95*n)`, one-based), max; empty samples have null metrics. It is
  query latency, not end-to-end chat latency or failed-attempt latency.
- Candidate-count distribution, empty selections, cap hits (`candidateCount ===
  k`), history/related count distributions and selected-slug frequencies cover
  routed events only. Missing optional fields have separate counters. A cap hit
  does not prove that a useful skill was excluded.
- `announcements` is standalone, including routed/new totals, zero-new turns and
  per-chat counts. There is **no reliable shared ID to join announcements to
  route events or attribute them to package versions**. Announcements have no
  event ID and are not deduplicated; overlapping archives may inflate them.

These logs provide no ground-truth labels: this report does not measure recall,
precision or usefulness. Selected routing-metadata/body byte counts are not
injected tokens, actual model reads or cost, and are deliberately not aggregated.

## Bounds and privacy

Input is bounded to 1 MiB per line, 256 MiB total and 250,000 lines per run.
Crossing a bound aborts with nonzero exit and no report; split the UTC window.
Exact percentile samples and dedup IDs are held in memory within those bounds.
Counts/slugs per event are capped at 20,000; identifiers at 256 characters;
latencies at one day. These are parser safety limits, not router policy changes.

Processing is offline, but **not anonymization**. Reports retain skill slugs,
chat IDs, revisions, package identities and timestamps, which may be sensitive.
Full journal exports can contain unrelated private material. Use owner-approved
sources and private destinations; do not commit raw logs, owner data or reports.
Do not infer conversation content from these diagnostics. All tests use synthetic
fixtures only.

```sh
npx vitest run tools/skill-router-log-report.test.ts
```
