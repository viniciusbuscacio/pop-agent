import { resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHADOW = 'pop skill shadow:';
const ANNOUNCED = 'pop skills announced:';
export const LIMITS = { lineBytes: 1024 * 1024, inputBytes: 256 * 1024 * 1024, lines: 250_000 } as const;
type ObjectValue = Record<string, unknown>;
type Counts = Record<string, number>;
const counts = (): Counts => Object.create(null) as Counts;
function increment(target: Counts, key: string): void { target[key] = (target[key] ?? 0) + 1; }
function object(value: unknown): value is ObjectValue { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function text(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 256 && ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127); }
function integer(value: unknown, max = 1_000_000_000): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max; }
function slug(value: unknown): value is string { return text(value) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value); }

interface Diagnostic extends ObjectValue {
  status: string;
  packageVersion?: string;
  packageSha256?: string;
  eventId?: string;
  comparisonId?: string;
  revision?: string;
  k?: number;
  candidateCount?: number;
  candidateSlugs?: string[];
  historyCount?: number;
  relatedCount?: number;
  queryMs?: number;
}
function diagnostic(value: unknown): value is Diagnostic {
  if (!object(value) || !text(value['status']) || !/^[a-z][a-z0-9-]*$/.test(value['status']) ||
      (value['packageVersion'] !== undefined && !text(value['packageVersion'])) ||
      (value['packageSha256'] !== undefined && (!text(value['packageSha256']) || !/^[a-f0-9]{64}$/i.test(value['packageSha256'])))) return false;
  for (const key of ['eventId', 'comparisonId', 'revision']) if (value[key] !== undefined && !text(value[key])) return false;
  for (const key of ['k', 'candidateCount', 'historyCount', 'relatedCount', 'eligible']) {
    if (value[key] !== undefined && !integer(value[key], 20_000)) return false;
  }
  if (value['k'] === 0) return false;
  for (const key of ['queryMs', 'initMs']) {
    const n = value[key];
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 86_400_000)) return false;
  }
  if (value['candidateSlugs'] !== undefined && (!Array.isArray(value['candidateSlugs']) || value['candidateSlugs'].length > 20_000 || !value['candidateSlugs'].every(slug))) return false;
  if (value['status'] === 'routed') {
    if (!integer(value['candidateCount'], 20_000) || !Array.isArray(value['candidateSlugs']) ||
        value['candidateCount'] !== value['candidateSlugs'].length || new Set(value['candidateSlugs']).size !== value['candidateCount'] ||
        typeof value['queryMs'] !== 'number') return false;
    if (typeof value['k'] === 'number' && value['candidateCount'] > value['k']) return false;
  }
  return true;
}

function timestampUs(value: unknown): bigint | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || !/^\d{1,17}$/.test(value)) return undefined;
  const n = BigInt(value);
  return n <= 8_640_000_000_000_000_000n ? n : undefined;
}
class Window {
  private first: bigint | undefined;
  private last: bigint | undefined;
  missing = 0;
  add(at: bigint | undefined): void {
    if (at === undefined) { this.missing++; return; }
    if (this.first === undefined || at < this.first) this.first = at;
    if (this.last === undefined || at > this.last) this.last = at;
  }
  report() {
    return { firstTimestampUs: this.first?.toString() ?? null, lastTimestampUs: this.last?.toString() ?? null, missingTimestamps: this.missing };
  }
}
export function latency(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    n,
    median: n === 0 ? null : n % 2 ? sorted[Math.floor(n / 2)] : ((sorted[n / 2 - 1] ?? 0) + (sorted[n / 2] ?? 0)) / 2,
    p95: n === 0 ? null : sorted[Math.ceil(n * 0.95) - 1],
    max: n === 0 ? null : sorted[n - 1],
  };
}
type Mode = 'active' | 'shadow' | 'unknown';
function mode(event: Diagnostic): Mode { return event['mode'] === 'active' || event['mode'] === 'shadow' ? event['mode'] : 'unknown'; }
const SUCCESS = new Set(['routed', 'compared', 'ready']);
const NOT_EXECUTED = new Set(['notready', 'busy', 'stale', 'input-limit', 'model-unavailable']);
const FAILURE = new Set(['warning', 'mapping', 'query-error', 'query-timeout', 'wait-timeout', 'init-error', 'init-timeout', 'close-error', 'error', 'invalidprojection']);
function statusClass(status: string): string {
  if (SUCCESS.has(status)) return 'success';
  if (NOT_EXECUTED.has(status)) return 'not-executed';
  return FAILURE.has(status) ? 'failure' : 'unknown';
}
class RouterStats {
  events = 0;
  readonly window = new Window();
  readonly statuses = counts();
  readonly classes: Counts = { success: 0, failure: 0, 'not-executed': 0, unknown: 0 };
  readonly modes: Counts = { active: 0, shadow: 0, unknown: 0 };
  readonly revisions = counts();
  missingRevision = 0;
  missingEventId = 0;
  missingComparisonId = 0;
  readonly failed = new Set<string>();
  failureEvents = 0;
  unidentifiedFailureEvents = 0;
  readonly queryMs: number[] = [];
  readonly candidates = counts();
  readonly limits = counts();
  readonly history = counts();
  readonly related = counts();
  readonly slugs = counts();
  capHits = 0;
  missingCap = 0;
  empty = 0;
  missingHistory = 0;
  missingRelated = 0;
  add(event: Diagnostic, at: bigint | undefined): void {
    this.events++;
    this.window.add(at);
    increment(this.statuses, event.status);
    increment(this.classes, statusClass(event.status));
    increment(this.modes, mode(event));
    if (event.revision) increment(this.revisions, event.revision); else this.missingRevision++;
    if (!event.eventId) this.missingEventId++;
    if (!event.comparisonId) this.missingComparisonId++;
    if (statusClass(event.status) === 'failure') {
      this.failureEvents++;
      if (event.comparisonId) this.failed.add(event.comparisonId); else this.unidentifiedFailureEvents++;
    }
    if (event.status !== 'routed') return;
    this.queryMs.push(event.queryMs!);
    increment(this.candidates, String(event.candidateCount));
    if (event.candidateCount === 0) this.empty++;
    if (event.k === undefined) this.missingCap++;
    else {
      increment(this.limits, String(event.k));
      if (event.candidateCount === event.k) this.capHits++;
    }
    if (event.historyCount === undefined) this.missingHistory++; else increment(this.history, String(event.historyCount));
    if (event.relatedCount === undefined) this.missingRelated++; else increment(this.related, String(event.relatedCount));
    for (const selected of event.candidateSlugs!) increment(this.slugs, selected);
  }
  report() {
    return {
      events: this.events, timeWindow: this.window.report(), statusCounts: this.statuses, statusClassCounts: this.classes, modeCounts: this.modes,
      diagnosticRevisionCounts: this.revisions, missingRevision: this.missingRevision,
      missingEventId: this.missingEventId, missingComparisonId: this.missingComparisonId,
      failureEvents: this.failureEvents, distinctFailedAttemptsWithId: this.failed.size,
      unidentifiedFailureEvents: this.unidentifiedFailureEvents,
      routedQueryMs: latency(this.queryMs), candidateCountDistribution: this.candidates,
      candidateCapHits: this.capHits, routedMissingCap: this.missingCap, routedLimitDistribution: this.limits, emptySelections: this.empty,
      historyCountDistribution: this.history, routedMissingHistoryCount: this.missingHistory,
      relatedCountDistribution: this.related, routedMissingRelatedCount: this.missingRelated,
      selectedSlugFrequencies: this.slugs,
    };
  }
}
interface AnnouncementStats { turns: number; routedTotal: number; newTotal: number; zeroNewTurns: number }
function announcementStats(): AnnouncementStats { return { turns: 0, routedTotal: 0, newTotal: 0, zeroNewTurns: 0 }; }
function addAnnouncement(stats: AnnouncementStats, routed: number, added: number): void {
  stats.turns++; stats.routedTotal += routed; stats.newTotal += added; if (added === 0) stats.zeroNewTurns++;
}

/** Pure aggregation of supplied logs; no runtime imports or external I/O. */
export class SkillRouterLogReport {
  private readonly overall = new RouterStats();
  private readonly packages = new Map<string, { packageVersion: string | null; packageSha256: string | null; stats: RouterStats }>();
  private readonly packageModes = new Map<string, { packageVersion: string | null; packageSha256: string | null; mode: Mode; stats: RouterStats }>();
  private latestActive: { packageVersion: string | null; packageSha256: string | null; mode: 'active'; timestampUs: string } | null = null;
  private readonly seen = new Set<string>();
  private readonly window = new Window();
  private readonly announcedWindow = new Window();
  private readonly announced = announcementStats();
  private readonly chats = new Map<string, AnnouncementStats>();
  private readonly input = { lines: 0, ignoredLines: 0, malformedRouterLines: 0, routerEventLines: 0, duplicateEventIds: 0, announcementLines: 0 };
  private bytes = 0;
  addLine(line: string): void {
    const size = Buffer.byteLength(line);
    this.bytes += size;
    if (size > LIMITS.lineBytes || this.bytes > LIMITS.inputBytes || this.input.lines >= LIMITS.lines) throw new Error('Input limit exceeded; split the UTC window.');
    this.input.lines++;
    let envelope: unknown;
    try { envelope = JSON.parse(line) as unknown; } catch {
      if (line.includes(SHADOW) || line.includes(ANNOUNCED)) this.input.malformedRouterLines++;
      else this.input.ignoredLines++;
      return;
    }
    const message = object(envelope) ? envelope['MESSAGE'] ?? envelope['message'] : undefined;
    if (typeof message !== 'string' || (!message.startsWith(SHADOW) && !message.startsWith(ANNOUNCED))) {
      this.input.ignoredLines++; return;
    }
    const malformed = (): void => { this.input.malformedRouterLines++; };
    if (!object(envelope)) { malformed(); return; }
    const rawTime = envelope['__REALTIME_TIMESTAMP'] ?? envelope['timestampUs'];
    const at = timestampUs(rawTime);
    const pid = envelope['_PID'] ?? envelope['pid'];
    if ((rawTime !== undefined && at === undefined) || (pid !== undefined && !(integer(pid) || (typeof pid === 'string' && /^\d{1,10}$/.test(pid))))) { malformed(); return; }
    if (message.startsWith(SHADOW)) {
      let event: unknown;
      try { event = JSON.parse(message.slice(SHADOW.length)) as unknown; } catch { malformed(); return; }
      if (!diagnostic(event)) { malformed(); return; }
      this.input.routerEventLines++;
      if (event.eventId) {
        if (this.seen.has(event.eventId)) { this.input.duplicateEventIds++; return; }
        this.seen.add(event.eventId);
      }
      this.window.add(at);
      this.overall.add(event, at);
      const key = JSON.stringify([event.packageVersion, event.packageSha256]);
      let group = this.packages.get(key);
      if (!group) {
        group = { packageVersion: event.packageVersion ?? null, packageSha256: event.packageSha256 ?? null, stats: new RouterStats() };
        this.packages.set(key, group);
      }
      group.stats.add(event, at);
      const observedMode = mode(event);
      const modeKey = JSON.stringify([event.packageVersion, event.packageSha256, observedMode]);
      let modeGroup = this.packageModes.get(modeKey);
      if (!modeGroup) {
        modeGroup = { packageVersion: event.packageVersion ?? null, packageSha256: event.packageSha256 ?? null, mode: observedMode, stats: new RouterStats() };
        this.packageModes.set(modeKey, modeGroup);
      }
      modeGroup.stats.add(event, at);
      if (observedMode === 'active' && at !== undefined && (!this.latestActive || at > BigInt(this.latestActive.timestampUs))) {
        this.latestActive = { packageVersion: event.packageVersion ?? null, packageSha256: event.packageSha256 ?? null, mode: 'active', timestampUs: at.toString() };
      }
      return;
    }
    const match = /^pop skills announced: chat=([^\s=]{1,256}) routed=(\d{1,5}) new=(\d{1,5})(?: (.+))?$/.exec(message);
    if (!match) { malformed(); return; }
    const chat = match[1]!;
    const routed = Number(match[2]);
    const added = Number(match[3]);
    const slugs = match[4]?.split(' ') ?? [];
    if (!text(chat) || routed > 20_000 || added > routed || slugs.length !== added || !slugs.every(slug) || new Set(slugs).size !== added) { malformed(); return; }
    this.input.announcementLines++;
    this.window.add(at); this.announcedWindow.add(at);
    addAnnouncement(this.announced, routed, added);
    let stats = this.chats.get(chat);
    if (!stats) { stats = announcementStats(); this.chats.set(chat, stats); }
    addAnnouncement(stats, routed, added);
  }
  report() {
    return {
      schemaVersion: 1, input: { ...this.input }, timeWindow: this.window.report(), overall: this.overall.report(),
      packages: [...this.packages.values()].sort((a, b) => `${a.packageVersion}:${a.packageSha256}`.localeCompare(`${b.packageVersion}:${b.packageSha256}`))
        .map(({ packageVersion, packageSha256, stats }) => ({ packageVersion, packageSha256, ...stats.report() })),
      packageModes: [...this.packageModes.values()].sort((a, b) => JSON.stringify([a.packageVersion, a.packageSha256, a.mode]).localeCompare(JSON.stringify([b.packageVersion, b.packageSha256, b.mode])))
        .map(({ stats, ...identity }) => ({ ...identity, ...stats.report() })),
      latestActiveObservation: this.latestActive,
      announcements: { ...this.announced, timeWindow: this.announcedWindow.report(), joinedToRouterEvents: false,
        perChat: Object.fromEntries([...this.chats].sort(([a], [b]) => a.localeCompare(b))) },
    };
  }
}

/** Bound bytes before decoding/JSON parsing, including lines with no newline. */
export async function analyzeStream(input: AsyncIterable<Uint8Array>) {
  const analyzer = new SkillRouterLogReport();
  let pending = Buffer.alloc(0);
  let bytes = 0;
  for await (const chunk of input) {
    bytes += chunk.byteLength;
    if (bytes > LIMITS.inputBytes) throw new Error('Input limit exceeded; split the UTC window.');
    let start = 0;
    const buffer = Buffer.from(chunk);
    for (let i = 0; i < buffer.length; i++) {
      if (buffer[i] !== 10) continue;
      if (pending.length + i - start > LIMITS.lineBytes) throw new Error('Line limit exceeded.');
      analyzer.addLine(Buffer.concat([pending, buffer.subarray(start, i)]).toString('utf8'));
      pending = Buffer.alloc(0); start = i + 1;
    }
    if (pending.length + buffer.length - start > LIMITS.lineBytes) throw new Error('Line limit exceeded.');
    pending = Buffer.concat([pending, buffer.subarray(start)]);
  }
  if (pending.length) analyzer.addLine(pending.toString('utf8'));
  return analyzer.report();
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) {
  if (process.argv.length > 2) {
    console.error('Usage: node tools/skill-router-log-report.ts < journal.jsonl');
    process.exitCode = process.argv[2] === '--help' && process.argv.length === 3 ? 0 : 1;
  } else {
    try { console.log(JSON.stringify(await analyzeStream(process.stdin), null, 2)); }
    catch { console.error('Skill Router report failed: invalid or excessive input, or input read failure. See docs/skill-router-log-report.md.'); process.exitCode = 1; }
  }
}
