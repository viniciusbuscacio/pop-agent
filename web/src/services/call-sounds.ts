/**
 * The sounds of a voice call (docs/specs/Spec-Pop-Frontend.md, "Voice calls"):
 * ringing while it connects, a rising pair of notes when it does, a falling
 * pair when it ends. Synthesised here, so there is no audio file to download
 * and nothing to cache.
 *
 * Browsers only let a page make sound after the user touched it. `ring` is
 * therefore called straight from the tap that starts the call, and the one
 * audio context it opens serves the later sounds too.
 */

type AudioContextLike = AudioContext;

let context: AudioContextLike | undefined;

function audio(): AudioContextLike | undefined {
  if (context !== undefined) return context;
  const Factory = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
    ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (Factory === undefined) return undefined;
  try {
    context = new Factory();
  } catch {
    return undefined;
  }
  return context;
}

/** One soft note: a sine with a short fade in and out, so nothing clicks. */
function note(output: AudioContextLike, frequencies: readonly number[], start: number, seconds: number, peak: number): void {
  const gain = output.createGain();
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(peak, start + 0.025);
  gain.gain.setValueAtTime(peak, start + Math.max(0.03, seconds - 0.06));
  gain.gain.linearRampToValueAtTime(0, start + seconds);
  gain.connect(output.destination);
  for (const frequency of frequencies) {
    const oscillator = output.createOscillator();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.connect(gain);
    oscillator.start(start);
    oscillator.stop(start + seconds + 0.02);
  }
}

function play(notes: readonly { frequencies: readonly number[]; at: number; seconds: number }[], peak: number): void {
  const output = audio();
  if (output === undefined) return;
  try {
    void output.resume().catch(() => undefined);
    const now = output.currentTime + 0.02;
    for (const entry of notes) note(output, entry.frequencies, now + entry.at, entry.seconds, peak);
  } catch {
    // A sound that cannot play is not a reason for the call to fail.
  }
}

/** Two soft pulses, like a modern phone waiting for the other side. */
const RING = [
  { frequencies: [440, 554.37], at: 0, seconds: 0.42 },
  { frequencies: [440, 554.37], at: 0.56, seconds: 0.42 },
] as const;
const RING_EVERY_MS = 2_400;

export const callSounds = {
  /** Starts ringing and returns the way to stop it. Call from the user's tap. */
  ring(): () => void {
    play(RING, 0.07);
    const timer = setInterval(() => play(RING, 0.07), RING_EVERY_MS);
    return () => clearInterval(timer);
  },

  /** The call is up: two notes, rising. */
  connected(): void {
    play([
      { frequencies: [659.25], at: 0, seconds: 0.13 },
      { frequencies: [987.77], at: 0.13, seconds: 0.2 },
    ], 0.09);
  },

  /** The call is over: two notes, falling. */
  ended(): void {
    play([
      { frequencies: [659.25], at: 0, seconds: 0.14 },
      { frequencies: [440], at: 0.15, seconds: 0.26 },
    ], 0.09);
  },
};
