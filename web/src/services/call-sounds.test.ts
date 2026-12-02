// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Tone { frequency: number; start: number; stop: number }
let tones: Tone[];
let contexts: number;

class FakeContext {
  currentTime = 10;
  destination = {};
  constructor() { contexts += 1; }
  resume(): Promise<void> { return Promise.resolve(); }
  createGain() { return { gain: { setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: () => undefined }; }
  createOscillator() {
    const tone: Tone = { frequency: 0, start: 0, stop: 0 };
    tones.push(tone);
    return { type: 'sine', frequency: { setValueAtTime: (value: number) => { tone.frequency = value; } }, connect: () => undefined, start: (at: number) => { tone.start = at; }, stop: (at: number) => { tone.stop = at; } };
  }
}

beforeEach(() => {
  tones = [];
  contexts = 0;
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeContext);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('callSounds', () => {
  it('rings at once, keeps ringing, and stops when told', async () => {
    const { callSounds } = await import('./call-sounds');
    const stop = callSounds.ring();
    expect(tones).toHaveLength(4);
    // Two notes, up and back, twice.
    expect(tones.map((tone) => tone.frequency > 1_000)).toEqual([false, true, false, true]);
    vi.advanceTimersByTime(2_000);
    expect(tones).toHaveLength(8);
    stop();
    vi.advanceTimersByTime(10_000);
    expect(tones).toHaveLength(8);
  });

  it('rises when the call connects and falls when it ends', async () => {
    const { callSounds } = await import('./call-sounds');
    callSounds.connected();
    const [low, high] = tones;
    expect(high!.frequency).toBeGreaterThan(low!.frequency);
    expect(high!.start).toBeGreaterThan(low!.start);
    tones = [];
    callSounds.ended();
    expect(tones[1]!.frequency).toBeLessThan(tones[0]!.frequency);
    // Short: both are over in under half a second.
    expect(tones[1]!.stop - tones[0]!.start).toBeLessThan(0.5);
  });

  it('opens one audio context for all of them', async () => {
    const { callSounds } = await import('./call-sounds');
    callSounds.ring()();
    callSounds.connected();
    callSounds.ended();
    expect(contexts).toBe(1);
  });

  it('stays silent, without failing, where sound is not available', async () => {
    vi.stubGlobal('AudioContext', undefined);
    const { callSounds } = await import('./call-sounds');
    expect(() => { callSounds.ring()(); callSounds.connected(); callSounds.ended(); }).not.toThrow();
    expect(tones).toHaveLength(0);
  });
});
