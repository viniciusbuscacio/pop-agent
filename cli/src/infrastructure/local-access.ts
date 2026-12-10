import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir, hostname, arch, platform } from 'node:os';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_CHUNK_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
const MAX_TIMEOUT_SECONDS = 86_400;
const MAX_COMPLETED_CALLS = 1_024;
const LOCAL_LEASE_MS = 45_000;
/** Shorter than the server's 30-second minimum heartbeat removal. */
const HTTP_RETRY_WINDOW_MS = 30_000;
const HTTP_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000];
const WSS_RETRY_MS = 5 * 60_000;
const WSS_RETRY_MAX_MS = 60 * 60_000;
const WSS_PROBE_TIMEOUT_MS = 10_000;

export interface LocalAccessOptions {
  url: string;
  token: string | (() => string);
  version: string;
  role?: 'interactive' | 'background';
  onEvent?: (event: LocalAccessEvent) => void;
  reconnectDelayMs?: number;
  /** Test override; production uses the protocol's 45-second local lease. */
  localLeaseMs?: number;
  /** Test override; includes HTTP response bodies and WebSocket attachment. */
  requestTimeoutMs?: number;
  /** Test override; how long one long-poll request may be repeated. */
  httpRetryWindowMs?: number;
  /** Test override; pause between repeats of one long-poll request. */
  httpRetryDelayMs?: number;
  /** Test override; first wait before long polling tries WebSocket again. */
  wssRetryMs?: number;
  fetch?: typeof globalThis.fetch;
}

export type LocalAccessEvent =
  | { kind: 'attached'; connectionId: string; transport: 'wss' | 'https-long-poll' }
  | { kind: 'access-policy'; enabled: boolean }
  | { kind: 'behind'; server: string; install: string }
  | { kind: 'outdated'; minimum: string; server: string; install: string }
  | { kind: 'authentication-required' }
  | { kind: 'ran'; command: string }
  | { kind: 'closed' }
  | { kind: 'transport'; transport: 'wss' | 'https-long-poll' };

interface CallFrame {
  kind: 'call';
  callId: string;
  tool: string;
  input: unknown;
}

interface PollEnvelope {
  seq: number;
  frame: Record<string, unknown>;
}

export class LocalAccess {
  private socket: WebSocket | undefined;
  private id: string | undefined;
  private accessEnabled = false;
  private refused = false;
  private generation = 0;
  private rejectedToken: string | undefined;
  private attachedCredential = '';
  private shouldConnect = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private socketLeaseTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempt = 0;
  private outageReported = false;
  private preAttachFailures = 0;
  private transport: 'wss' | 'https-long-poll' = 'wss';
  private pollAbort: AbortController | undefined;
  private attemptAbort = new AbortController();
  private lastHttpSuccess = 0;
  private readonly children = new Map<string, ChildProcess>();
  private readonly completedCalls = new Map<string, Record<string, unknown>>();
  private eventCounter = 0;
  private httpEventChain: Promise<void> = Promise.resolve();
  private readonly runningCalls = new Set<string>();
  private wssProbe: WebSocket | undefined;
  private wssProbeTimer: ReturnType<typeof setTimeout> | undefined;
  private wssRetryDelayMs: number | undefined;
  private returnedToWebSocket = false;

  constructor(private readonly options: LocalAccessOptions) {}

  /** Internal credential state; never part of status events or logs. */
  get rejectedCredential(): string | undefined { return this.rejectedToken; }

  get connectionId(): string | undefined {
    return this.accessEnabled ? this.id : undefined;
  }

  connect(): void {
    if (this.shouldConnect || this.rejectedToken === this.token()) return;
    this.shouldConnect = true;
    this.refused = false;
    this.rejectedToken = undefined;
    this.open();
  }

  setAccessEnabled(enabled: boolean): void {
    if (this.id === undefined) return;
    const frame = { kind: 'set_access', enabled };
    if (this.transport === 'https-long-poll') {
      void this.queueHttpEvents([frame]).catch(() => undefined);
    } else if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(frame));
    }
  }

  close(): void {
    this.generation += 1;
    this.shouldConnect = false;
    if (this.reconnectTimer !== undefined) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.clearSocketLease();
    this.clearWssProbe();
    this.attemptAbort.abort();
    this.pollAbort?.abort();
    this.pollAbort = undefined;
    this.socket?.terminate();
    this.socket = undefined;
    this.id = undefined;
    this.accessEnabled = false;
    this.killAll();
  }

  private open(): void {
    if (!this.shouldConnect || this.refused) return;
    this.generation += 1;
    this.attemptAbort.abort();
    this.attemptAbort = new AbortController();
    this.httpEventChain = Promise.resolve();
    if (this.transport === 'https-long-poll') void this.openPolling();
    else this.openSocket();
  }

  private openSocket(): void {
    const url = `${this.options.url.replace(/^http/, 'ws')}/v1/local-tools`;
    const token = this.token();
    const socket = new WebSocket(url, {
      headers: { authorization: `Bearer ${token}` },
      handshakeTimeout: this.options.requestTimeoutMs ?? LOCAL_LEASE_MS,
    });
    this.socket = socket;
    this.armSocketLease(socket, this.options.requestTimeoutMs ?? LOCAL_LEASE_MS);
    let attached = false;

    socket.on('open', () => {
      if (this.socket === socket) socket.send(JSON.stringify(this.attachFrame()));
    });
    socket.on('message', (data: Buffer | string) => {
      if (this.socket !== socket || this.refused) return;
      const frame = parseObject(String(data));
      if (frame === undefined) return;
      if (frame['kind'] === 'closing' && (frame['code'] === 'session_revoked' || frame['code'] === 'session_expired')) {
        this.authenticationRequired(token);
        return;
      }
      if (frame['kind'] === 'attached') {
        const connectionId = stringField(frame, 'connectionId') ?? stringField(frame, 'id');
        if (connectionId === undefined) return;
        attached = true;
        this.accessEnabled = frame['accessEnabled'] !== false;
        this.attached(connectionId, 'wss');
        this.armSocketLease(socket);
        return;
      }
      if (attached) this.armSocketLease(socket);
      void this.handleServerFrame(frame, (event) => this.sendSocket(event, socket));
    });
    socket.on('unexpected-response', (_request, response) => {
      if (this.socket !== socket) return;
      if (response.statusCode === 401 || response.statusCode === 403) this.authenticationRequired(token);
      response.resume();
      socket.terminate();
    });
    socket.on('close', (code) => {
      if (this.socket !== socket) return;
      if (code === 4004) {
        this.authenticationRequired(token);
        return;
      }
      this.clearSocketLease();
      this.socket = undefined;
      this.id = undefined;
      this.killAll();
      if (!attached) this.preAttachFailures += 1;
      if (this.preAttachFailures >= 2) {
        void this.tryHttpsFallback();
        return;
      }
      this.disconnected();
    });
    socket.on('error', () => undefined);
  }

  private async tryHttpsFallback(): Promise<void> {
    if (!this.shouldConnect || this.refused) return;
    const generation = this.generation;
    try {
      const response = await this.request(`${this.options.url}/v1/session/refresh`, {
        method: 'POST',
        headers: this.authHeaders(),
      });
      if (response.ok) {
        if (this.returnedToWebSocket) {
          // The last return to WebSocket did not hold; wait longer before the next.
          this.returnedToWebSocket = false;
          this.wssRetryDelayMs = Math.min(this.wssRetryDelay() * 2, WSS_RETRY_MAX_MS);
        }
        this.transport = 'https-long-poll';
        this.options.onEvent?.({ kind: 'transport', transport: this.transport });
        await this.openPolling();
        return;
      }
    } catch {
      // General network failure: HTTPS is not a fallback when HTTPS is down too.
    }
    if (generation === this.generation && !this.refused) this.disconnected();
  }

  private async openPolling(): Promise<void> {
    if (!this.shouldConnect || this.refused) return;
    const generation = this.generation;
    const token = this.token();
    const abort = new AbortController();
    this.pollAbort = abort;
    try {
      const response = await this.request(`${this.options.url}/v1/local-tools/connections`, {
        method: 'POST',
        headers: { ...this.authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify(this.attachFrame()),
        signal: abort.signal,
      }, token);
      if (response.status === 426) {
        const body = (await response.json()) as { error?: Record<string, unknown> };
        if (generation === this.generation && !abort.signal.aborted) this.outdated(body.error ?? {});
        return;
      }
      if (!response.ok) throw new Error(`local connect: ${String(response.status)}`);
      const body = (await response.json()) as {
        connectionId?: string;
        accessEnabled?: boolean;
        frames?: Record<string, unknown>[];
      };
      if (generation !== this.generation || abort.signal.aborted || this.refused) return;
      this.attachedCredential = token;
      if (typeof body.connectionId !== 'string') throw new Error('local connect: missing id');
      this.lastHttpSuccess = Date.now();
      this.accessEnabled = body.accessEnabled !== false;
      this.attached(body.connectionId, 'https-long-poll');
      for (const frame of body.frames ?? []) {
        if (generation !== this.generation || abort.signal.aborted) return;
        await this.handleServerFrame(frame, (event) => {
          if (generation === this.generation && !abort.signal.aborted) return this.queueHttpEvents([event]);
        });
      }
      await this.pollLoop(body.connectionId, abort.signal);
    } catch {
      if (generation === this.generation && !abort.signal.aborted && this.shouldConnect && !this.refused) this.disconnected();
    }
  }

  private async pollLoop(connectionId: string, signal: AbortSignal): Promise<void> {
    let ackSeq = 0;
    while (this.shouldConnect && !signal.aborted && this.id === connectionId) {
      const response = await this.requestWithRetry(
        `${this.options.url}/v1/local-tools/connections/${encodeURIComponent(connectionId)}/poll`,
        {
          method: 'POST',
          headers: { ...this.authHeaders(), 'content-type': 'application/json' },
          body: JSON.stringify({ ackSeq }),
          signal,
        },
      );
      if (!response.ok) throw new Error(`local poll: ${String(response.status)}`);
      this.lastHttpSuccess = Date.now();
      const body = (await response.json()) as { frames?: PollEnvelope[]; latestSeq?: number };
      if (signal.aborted || this.id !== connectionId) return;
      const events: Record<string, unknown>[] = [];
      for (const envelope of body.frames ?? []) {
        if (signal.aborted || this.id !== connectionId) return;
        if (envelope.frame['kind'] === 'call') {
          // Do not park the poll loop behind a long command: output and result
          // travel through their own authenticated event requests.
          void this.handleServerFrame(envelope.frame, (event) => {
            if (!signal.aborted && this.id === connectionId) return this.queueHttpEvents([event]);
          });
        } else {
          await this.handleServerFrame(envelope.frame, (event) => {
            events.push(event);
          });
        }
        ackSeq = Math.max(ackSeq, envelope.seq);
      }
      if (events.length > 0) await this.queueHttpEvents(events);
      if (Date.now() - this.lastHttpSuccess > LOCAL_LEASE_MS) throw new Error('local lease expired');
    }
  }

  private async handleServerFrame(
    frame: Record<string, unknown>,
    send: (frame: Record<string, unknown>) => void | Promise<void>,
  ): Promise<void> {
    if (frame['kind'] === 'closing' && (frame['code'] === 'session_revoked' || frame['code'] === 'session_expired')) {
      this.authenticationRequired(this.attachedCredential);
      return;
    }
    if (this.refused) return;
    if (frame['kind'] === 'ping') {
      await send({ kind: 'pong', pingId: frame['pingId'] });
      return;
    }
    if (frame['kind'] === 'access_policy') {
      this.accessEnabled = frame['enabled'] === true;
      this.options.onEvent?.({ kind: 'access-policy', enabled: this.accessEnabled });
      return;
    }
    if (frame['kind'] === 'outdated') {
      this.outdated(frame);
      return;
    }
    if (frame['kind'] === 'version_warning') {
      this.options.onEvent?.({
        kind: 'behind',
        server: stringField(frame, 'server') ?? '',
        install: stringField(frame, 'install') ?? '',
      });
      return;
    }
    if (frame['kind'] === 'cancel') {
      const callId = stringField(frame, 'callId');
      if (callId !== undefined) this.kill(callId);
      return;
    }
    if (frame['kind'] !== 'call') return;
    const call = parseCallFrame(frame);
    if (call === undefined) return;
    if (!this.accessEnabled) {
      await send({
        kind: 'result', callId: call.callId, ok: false, output: '',
        error: 'Local file access is disabled on this computer.',
      });
      return;
    }
    const completed = this.completedCalls.get(call.callId);
    if (completed !== undefined) {
      await send(completed);
      return;
    }
    // A repeated poll may deliver the same call again while it still runs.
    if (this.runningCalls.has(call.callId)) return;
    this.runningCalls.add(call.callId);
    try {
      await this.run(call, async (event) => {
        if (event['kind'] === 'result') this.rememberCompleted(call.callId, event);
        await send(event);
      });
    } finally {
      this.runningCalls.delete(call.callId);
    }
  }

  private async run(
    frame: CallFrame,
    send: (frame: Record<string, unknown>) => void | Promise<void>,
  ): Promise<void> {
    const reply = async (result: Record<string, unknown>): Promise<void> =>
      send({ kind: 'result', callId: frame.callId, ...result });
    try {
      const input = objectValue(frame.input);
      switch (frame.tool) {
        case 'bash': {
          const command = requiredString(input, 'command', 64 * 1024);
          const cwd = optionalString(input, 'cwd') ?? process.cwd();
          const timeout = optionalNumber(input, 'timeout');
          const exitCode = await this.runCommand(frame.callId, command, cwd, timeout, async (stream, chunk) => {
            await send({ kind: 'output', callId: frame.callId, stream, chunk });
          });
          this.options.onEvent?.({ kind: 'ran', command });
          await reply({ ok: true, output: '', exitCode });
          return;
        }
        case 'read': {
          const bytes = await readFile(requiredString(input, 'path', 16 * 1024));
          if (bytes.length > MAX_FILE_BYTES) throw new LocalError('payload_too_large', 'File exceeds 8 MiB.');
          await reply({ ok: true, output: bytes.toString('base64') });
          return;
        }
        case 'access':
          await access(requiredString(input, 'path', 16 * 1024));
          await reply({ ok: true, output: '' });
          return;
        case 'mkdir':
          await mkdir(requiredString(input, 'path', 16 * 1024), { recursive: true });
          await reply({ ok: true, output: '' });
          return;
        case 'write': {
          const contents = requiredString(input, 'contents', MAX_FILE_BYTES);
          await writeFile(requiredString(input, 'path', 16 * 1024), contents);
          await reply({ ok: true, output: '' });
          return;
        }
        default:
          throw new LocalError('invalid_input', `Unknown local tool: ${frame.tool}`);
      }
    } catch (error) {
      const detail = localError(error);
      await reply({ ok: false, output: '', error: detail });
    }
  }

  private rememberCompleted(callId: string, event: Record<string, unknown>): void {
    this.completedCalls.delete(callId);
    this.completedCalls.set(callId, event);
    while (this.completedCalls.size > MAX_COMPLETED_CALLS) {
      const oldest = this.completedCalls.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.completedCalls.delete(oldest);
    }
  }

  private runCommand(
    callId: string,
    command: string,
    cwd: string,
    timeoutSeconds: number | undefined,
    output: (stream: 'stdout' | 'stderr', chunk: string) => Promise<void>,
  ): Promise<number | null> {
    if (timeoutSeconds !== undefined && (timeoutSeconds <= 0 || timeoutSeconds > MAX_TIMEOUT_SECONDS)) {
      return Promise.reject(new LocalError('invalid_input', 'Invalid timeout.'));
    }
    return new Promise((resolve, reject) => {
      const child = spawn(command, {
        cwd,
        shell: true,
        detached: process.platform !== 'win32',
        env: sanitizedEnv(),
      });
      this.children.set(callId, child);
      let outputBytes = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = (stream: 'stdout' | 'stderr', bytes: Buffer): void => {
        outputBytes += bytes.length;
        if (outputBytes > MAX_OUTPUT_BYTES) {
          this.kill(callId);
          reject(new LocalError('output_limit', 'Output exceeded 50 MiB.'));
          return;
        }
        for (let offset = 0; offset < bytes.length; offset += MAX_CHUNK_BYTES) {
          void output(stream, bytes.subarray(offset, offset + MAX_CHUNK_BYTES).toString('utf8'));
        }
      };
      child.stdout?.on('data', (bytes: Buffer) => chunk('stdout', bytes));
      child.stderr?.on('data', (bytes: Buffer) => chunk('stderr', bytes));
      child.once('error', (error) => reject(new LocalError('spawn_failed', error.message)));
      child.once('close', (code) => {
        if (timer !== undefined) clearTimeout(timer);
        this.children.delete(callId);
        resolve(code);
      });
      if (timeoutSeconds !== undefined) {
        timer = setTimeout(() => {
          this.kill(callId);
          reject(new LocalError('timeout', 'Command timed out.'));
        }, timeoutSeconds * 1000);
      }
    });
  }

  private sendSocket(frame: Record<string, unknown>, socket: WebSocket): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  }

  private armSocketLease(socket: WebSocket, timeoutMs = this.options.localLeaseMs ?? LOCAL_LEASE_MS): void {
    if (this.socket !== socket) return;
    this.clearSocketLease();
    this.socketLeaseTimer = setTimeout(() => {
      if (this.socket === socket && this.shouldConnect) socket.terminate();
    }, timeoutMs);
    this.socketLeaseTimer.unref?.();
  }

  private clearSocketLease(): void {
    if (this.socketLeaseTimer !== undefined) clearTimeout(this.socketLeaseTimer);
    this.socketLeaseTimer = undefined;
  }

  private queueHttpEvents(frames: Record<string, unknown>[]): Promise<void> {
    const generation = this.generation;
    this.httpEventChain = this.httpEventChain
      .catch(() => undefined)
      .then(() => generation === this.generation ? this.sendHttpEvents(frames) : undefined)
      .catch(() => {
        if (generation !== this.generation || this.refused) return;
        this.pollAbort?.abort();
        if (this.shouldConnect) this.disconnected();
      });
    return this.httpEventChain;
  }

  private async sendHttpEvents(frames: Record<string, unknown>[]): Promise<void> {
    if (this.id === undefined || frames.length === 0) return;
    const events = frames.map((frame) => ({ eventId: `event-${String(++this.eventCounter)}`, frame }));
    const response = await this.requestWithRetry(
      `${this.options.url}/v1/local-tools/connections/${encodeURIComponent(this.id)}/events`,
      {
        method: 'POST',
        headers: { ...this.authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ events }),
        ...(this.pollAbort === undefined ? {} : { signal: this.pollAbort.signal }),
      },
    );
    if (!response.ok) throw new Error(`local events: ${String(response.status)}`);
    this.lastHttpSuccess = Date.now();
  }

  private attached(id: string, transport: 'wss' | 'https-long-poll'): void {
    this.id = id;
    this.preAttachFailures = 0;
    this.reconnectAttempt = 0;
    this.outageReported = false;
    if (transport === 'wss') {
      this.returnedToWebSocket = false;
      this.wssRetryDelayMs = undefined;
      this.clearWssProbe();
    } else {
      this.armWssProbe();
    }
    this.options.onEvent?.({ kind: 'attached', connectionId: id, transport });
  }

  private outdated(frame: Record<string, unknown>): void {
    this.refused = true;
    this.close();
    this.options.onEvent?.({
      kind: 'outdated',
      minimum: stringField(frame, 'minimum') ?? '',
      server: stringField(frame, 'server') ?? '',
      install: stringField(frame, 'install') ?? '',
    });
  }

  private disconnected(schedule = true): void {
    this.generation += 1;
    this.clearWssProbe();
    this.attemptAbort.abort();
    this.pollAbort?.abort();
    this.id = undefined;
    this.accessEnabled = false;
    this.killAll();
    if (!this.outageReported) {
      this.outageReported = true;
      this.options.onEvent?.({ kind: 'closed' });
    }
    if (schedule) this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.shouldConnect || this.refused || this.reconnectTimer !== undefined) return;
    const base = this.options.reconnectDelayMs ?? Math.min(1_000 * 2 ** this.reconnectAttempt, 30_000);
    const delay = this.options.reconnectDelayMs ?? Math.round(base * (0.8 + Math.random() * 0.4));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.open();
    }, delay);
  }

  private kill(callId: string): void {
    const child = this.children.get(callId);
    if (child === undefined) return;
    this.children.delete(callId);
    try {
      if (child.pid !== undefined && process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM');
      else child.kill('SIGTERM');
    } catch {
      child.kill('SIGKILL');
    }
  }

  private killAll(): void {
    for (const callId of [...this.children.keys()]) this.kill(callId);
  }

  private token(): string {
    return typeof this.options.token === 'function' ? this.options.token() : this.options.token;
  }

  private authHeaders(): Record<string, string> {
    return { authorization: `Bearer ${this.token()}` };
  }

  private authenticationRequired(token: string): void {
    if (this.refused || !this.shouldConnect) return;
    this.refused = true;
    this.rejectedToken = token;
    this.close();
    // Closed precedes the actionable terminal state, never the reverse.
    this.disconnected(false);
    this.options.onEvent?.({ kind: 'authentication-required' });
  }

  private async request(url: string, init: RequestInit, token = this.token()): Promise<Response> {
    const generation = this.generation;
    const response = await (this.options.fetch ?? globalThis.fetch)(url, {
      ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, redirect: 'error',
      signal: AbortSignal.any([
        this.attemptAbort.signal,
        AbortSignal.timeout(this.options.requestTimeoutMs ?? LOCAL_LEASE_MS),
        ...(init.signal ? [init.signal] : []),
      ]),
    });
    if (generation !== this.generation || !this.shouldConnect || this.refused) throw new Error('Stale local request');
    if (response.status === 401 || response.status === 403) {
      this.authenticationRequired(token);
      throw new Error('Local authentication required');
    }
    return response;
  }

  /**
   * Repeats one long-poll request through a transient network failure instead
   * of dropping the whole local connection. Poll acknowledgements and event IDs
   * make a repeat harmless; an HTTP status is an answer and is never repeated.
   */
  private async requestWithRetry(url: string, init: RequestInit): Promise<Response> {
    const generation = this.generation;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.request(url, init);
      } catch (error) {
        const stale = (): boolean =>
          generation !== this.generation || !this.shouldConnect || this.refused || init.signal?.aborted === true;
        const window = this.options.httpRetryWindowMs ?? HTTP_RETRY_WINDOW_MS;
        if (stale() || Date.now() - this.lastHttpSuccess >= window) throw error;
        const delay = this.options.httpRetryDelayMs ??
          HTTP_RETRY_DELAYS_MS[Math.min(attempt, HTTP_RETRY_DELAYS_MS.length - 1)]!;
        await pause(delay, init.signal ?? undefined);
        if (stale()) throw error;
      }
    }
  }

  private wssRetryDelay(): number {
    return this.wssRetryDelayMs ?? this.options.wssRetryMs ?? WSS_RETRY_MS;
  }

  /** Long polling is a fallback, not a destination: keep trying WebSocket. */
  private armWssProbe(): void {
    this.clearWssProbe();
    if (this.transport !== 'https-long-poll' || !this.shouldConnect || this.refused) return;
    this.wssProbeTimer = setTimeout(() => {
      this.wssProbeTimer = undefined;
      this.probeWebSocket();
    }, this.wssRetryDelay());
    this.wssProbeTimer.unref?.();
  }

  private clearWssProbe(): void {
    if (this.wssProbeTimer !== undefined) clearTimeout(this.wssProbeTimer);
    this.wssProbeTimer = undefined;
    const probe = this.wssProbe;
    this.wssProbe = undefined;
    probe?.terminate();
  }

  private probeWebSocket(): void {
    if (this.transport !== 'https-long-poll' || this.id === undefined || !this.shouldConnect || this.refused) return;
    if (this.runningCalls.size > 0) {
      this.armWssProbe();
      return;
    }
    const generation = this.generation;
    const probe = new WebSocket(`${this.options.url.replace(/^http/, 'ws')}/v1/local-tools`, {
      headers: this.authHeaders(),
      handshakeTimeout: this.options.requestTimeoutMs ?? WSS_PROBE_TIMEOUT_MS,
    });
    this.wssProbe = probe;
    let settled = false;
    const finish = (upgraded: boolean): void => {
      if (settled) return;
      settled = true;
      const current = this.wssProbe === probe;
      if (current) this.wssProbe = undefined;
      probe.terminate();
      if (
        !current || generation !== this.generation || this.transport !== 'https-long-poll' ||
        this.id === undefined || !this.shouldConnect || this.refused
      ) return;
      if (upgraded && this.runningCalls.size === 0) this.returnToWebSocket(this.id);
      else this.armWssProbe();
    };
    probe.on('open', () => finish(true));
    probe.on('unexpected-response', (_request, response) => {
      response.resume();
      finish(false);
    });
    probe.on('error', () => finish(false));
    probe.on('close', () => finish(false));
  }

  private returnToWebSocket(pollingId: string): void {
    const token = this.token();
    this.returnedToWebSocket = true;
    this.transport = 'wss';
    this.preAttachFailures = 0;
    this.pollAbort?.abort();
    this.pollAbort = undefined;
    this.id = undefined;
    this.accessEnabled = false;
    this.options.onEvent?.({ kind: 'transport', transport: this.transport });
    this.open();
    // Best effort: without it the server drops the polling transport at its heartbeat.
    void (this.options.fetch ?? globalThis.fetch)(
      `${this.options.url}/v1/local-tools/connections/${encodeURIComponent(pollingId)}`,
      {
        method: 'DELETE',
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? WSS_PROBE_TIMEOUT_MS),
      },
    ).catch(() => undefined);
  }

  private attachFrame(): Record<string, unknown> {
    return {
      kind: 'attach',
      protocol: 1,
      role: this.options.role ?? 'interactive',
      machine: {
        machineId: machineId(),
        hostname: hostname(),
        platform: platform(),
        arch: arch(),
        cwd: process.cwd(),
        clientVersion: this.options.version,
      },
    };
  }
}

class LocalError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function localError(error: unknown): { code: string; message: string } {
  if (error instanceof LocalError) return { code: error.code, message: error.message };
  const value = error as NodeJS.ErrnoException;
  const code = value?.code === 'ENOENT' ? 'not_found' : value?.code === 'EACCES' ? 'permission_denied' : 'io_error';
  return { code, message: error instanceof Error ? error.message : 'Local operation failed.' };
}

function machineId(): string {
  const path = machineIdPath();
  try {
    if (existsSync(path)) {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { machineId?: unknown };
      if (typeof parsed.machineId === 'string' && parsed.machineId.length > 0) return parsed.machineId;
    }
  } catch {
    // A missing or damaged id is replaced below; no user data is involved.
  }
  const id = randomUUID();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ machineId: id })}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(path, 0o600);
  return id;
}

function machineIdPath(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Pop Agent', 'machine.json');
  if (process.platform === 'win32') return join(process.env['LOCALAPPDATA'] ?? homedir(), 'Pop Agent', 'machine.json');
  return join(process.env['XDG_STATE_HOME'] ?? join(homedir(), '.local', 'state'), 'pop-agent', 'machine.json');
}

function sanitizedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/POP_AGENT.*(TOKEN|PASSWORD|SECRET|IPC)/i.test(key)) delete env[key];
  return env;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener('abort', done, { once: true });
  });
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return objectValue(value);
  } catch {
    return undefined;
  }
}

function parseCallFrame(frame: Record<string, unknown>): CallFrame | undefined {
  const callId = stringField(frame, 'callId');
  const tool = stringField(frame, 'tool');
  if (
    callId === undefined || callId.length === 0 || callId.length > 256 ||
    tool === undefined || tool.length === 0 || tool.length > 256
  ) return undefined;
  return { kind: 'call', callId, tool, input: frame['input'] };
}

function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new LocalError('invalid_input', 'Expected an object.');
  return value as Record<string, unknown>;
}
function stringField(value: Record<string, unknown>, key: string): string | undefined {
  return typeof value[key] === 'string' ? value[key] : undefined;
}
function requiredString(value: Record<string, unknown>, key: string, maxBytes: number): string {
  const field = stringField(value, key);
  if (field === undefined || Buffer.byteLength(field, 'utf8') > maxBytes) throw new LocalError('invalid_input', `Invalid ${key}.`);
  return field;
}
function optionalString(value: Record<string, unknown>, key: string): string | undefined {
  return value[key] === undefined ? undefined : requiredString(value, key, 16 * 1024);
}
function optionalNumber(value: Record<string, unknown>, key: string): number | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== 'number' || !Number.isFinite(field)) throw new LocalError('invalid_input', `Invalid ${key}.`);
  return field;
}
