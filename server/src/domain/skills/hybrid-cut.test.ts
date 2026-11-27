import { describe, expect, it } from 'vitest';
import { DEFAULT_HYBRID_CUT, passesHybridCut } from './hybrid-cut.js';

describe('passesHybridCut', () => {
  it('lets strong keywords select whatever the meaning says', () => {
    expect(passesHybridCut({ lexical: 5, z: -2 })).toBe(true);
    expect(passesHybridCut({ lexical: 11.5, z: 0 })).toBe(true);
  });

  it('asks the meaning to confirm a single keyword', () => {
    expect(passesHybridCut({ lexical: 4.1, z: 1 })).toBe(true);
    expect(passesHybridCut({ lexical: 4.1, z: 0.99 })).toBe(false);
    expect(passesHybridCut({ lexical: 4.99, z: -0.8 })).toBe(false);
  });

  it('never selects on meaning alone, however strong', () => {
    expect(passesHybridCut({ lexical: 0, z: 4.1 })).toBe(false);
    expect(passesHybridCut({ lexical: 3.4, z: 3 })).toBe(false);
  });

  it('follows the configured bars', () => {
    const cut = { keywordStrong: 8, keywordMin: 2, semanticZ: 2 };
    expect(passesHybridCut({ lexical: 6, z: 1.9 }, cut)).toBe(false);
    expect(passesHybridCut({ lexical: 2, z: 2 }, cut)).toBe(true);
    expect(passesHybridCut({ lexical: 8, z: -5 }, cut)).toBe(true);
    // Equal bars turn the semantic leg off: keywords only.
    expect(passesHybridCut({ lexical: 3.9, z: 9 }, { keywordStrong: 4, keywordMin: 4, semanticZ: 0 })).toBe(false);
  });

  it('rejects a candidate whose signals are not numbers', () => {
    expect(passesHybridCut({ lexical: Number.NaN, z: 3 })).toBe(false);
    expect(passesHybridCut({ lexical: 6, z: Number.NaN })).toBe(false);
  });

  it('defaults to the calibrated cut', () => {
    expect(DEFAULT_HYBRID_CUT).toEqual({ keywordStrong: 5, keywordMin: 4, semanticZ: 1 });
  });
});
