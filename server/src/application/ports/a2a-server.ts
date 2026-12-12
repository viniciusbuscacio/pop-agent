import type { A2aPeer } from '../a2a/a2a-settings.js';

export interface A2aServerProtocol {
  card(origin: string): Record<string, unknown>;
  handle(body: Record<string, unknown>, origin: string, signal: AbortSignal, authorize: () => A2aPeer): Promise<Record<string, unknown>>;
}
