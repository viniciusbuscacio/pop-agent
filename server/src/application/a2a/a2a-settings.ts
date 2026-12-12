import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { allowsIp, DEFAULT_ALLOWED_IPS, validateAllowedIps } from '../../domain/integrations/ip-allowlist.js';
import { IntegrationError } from '../../domain/integrations/integration.js';
import type { SettingsRepo } from '../ports/settings-repo.js';
import type { SecretsRepo } from '../ports/secrets-repo.js';

export interface A2aSettings {
  serverEnabled: boolean;
  clientEnabled: boolean;
}
export interface A2aPeer { id: string; name: string }
const keySlot = (id: string): string => `a2a.peer-key.${id}`;
const newKey = (id: string): string => `popa_${id}.${randomBytes(32).toString('base64url')}`;

export class A2aSettingsService {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly repo: SettingsRepo, private readonly secrets: SecretsRepo,
    private readonly legacyClientEnabled: () => boolean = () => false) {}
  get(): A2aSettings {
    const saved = this.repo.get<Partial<A2aSettings>>('a2a.settings');
    return { serverEnabled: saved?.serverEnabled ?? false, clientEnabled: saved?.clientEnabled ?? this.legacyClientEnabled() };
  }
  configure(patch: Partial<A2aSettings>): A2aSettings {
    const next = { ...this.get(), ...patch };
    this.repo.set('a2a.settings', next);
    return next;
  }
  peers(): A2aPeer[] { return this.repo.get<A2aPeer[]>('a2a.peers') ?? []; }
  createPeer(name: string): { peer: A2aPeer; secret: string } {
    name = name.trim();
    if (!name || name.length > 80 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) throw new IntegrationError(400, 'invalid_peer_name');
    const peers = this.peers();
    if (peers.length >= 100) throw new IntegrationError(409, 'peer_limit');
    if (peers.some(peer => peer.name.toLowerCase() === name.toLowerCase())) throw new IntegrationError(409, 'duplicate_peer_name');
    const peer = { id: randomUUID(), name };
    const secret = newKey(peer.id);
    this.secrets.set(keySlot(peer.id), secret);
    this.repo.set('a2a.peers', [...peers, peer]);
    return { peer, secret };
  }
  private requirePeer(id: string): void {
    if (!this.peers().some(peer => peer.id === id)) throw new IntegrationError(404, 'peer_not_found');
  }
  peerKey(id: string): string {
    this.requirePeer(id);
    const key = this.secrets.get(keySlot(id));
    if (!key) throw new IntegrationError(404, 'key_not_found');
    return key;
  }
  rotatePeer(id: string): string {
    this.requirePeer(id);
    const key = newKey(id);
    this.secrets.set(keySlot(id), key);
    this.windows.delete(id);
    return key;
  }
  revokePeer(id: string): void {
    this.requirePeer(id);
    this.secrets.delete(keySlot(id));
    this.repo.set('a2a.peers', this.peers().filter(peer => peer.id !== id));
    this.windows.delete(id);
  }
  allowedIps(): string[] { return this.repo.get<string[]>('a2a.allowed-ips') ?? [...DEFAULT_ALLOWED_IPS]; }
  setAllowedIps(entries: string[]): string[] {
    const value = validateAllowedIps(entries);
    this.repo.set('a2a.allowed-ips', value); return value;
  }
  outboundIps(): string[] { return this.repo.get<string[]>('a2a.outbound-ips') ?? []; }
  setOutboundIps(entries: string[]): string[] {
    const value = entries.length === 0 ? [] : validateAllowedIps(entries);
    this.repo.set('a2a.outbound-ips', value); return value;
  }
  authorize(secret: string, address: string | undefined): A2aPeer {
    if (!this.get().serverEnabled) throw new IntegrationError(503, 'a2a_server_disabled');
    if (!allowsIp(this.allowedIps(), address)) throw new IntegrationError(403, 'ip_not_allowed');
    if (!secret || secret.length > 128) throw new IntegrationError(401, 'invalid_a2a_key');
    // The public selector only locates a candidate; it conveys no authority.
    const selector = /^popa_([a-f0-9-]{36})\./u.exec(secret)?.[1];
    const peer = selector ? this.peers().find(item => item.id === selector) : undefined;
    const current = peer && this.secrets.get(keySlot(peer.id));
    const hash = (value: string): Buffer => createHash('sha256').update(value).digest();
    if (!peer || !current || !timingSafeEqual(hash(current), hash(secret))) throw new IntegrationError(401, 'invalid_a2a_key');
    return peer;
  }
  admit(secret: string, address: string | undefined): A2aPeer {
    const peer = this.authorize(secret, address);
    const now = Date.now();
    let window = this.windows.get(peer.id);
    if (!window || now - window.start >= 60_000) this.windows.set(peer.id, window = { start: now, count: 0 });
    if (++window.count > 120) throw new IntegrationError(429, 'rate_limited');
    return peer;
  }
}
