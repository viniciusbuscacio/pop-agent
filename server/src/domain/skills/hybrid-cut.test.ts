import { describe, expect, it } from 'vitest';
import { DEFAULT_ACTIVE_LIMIT, DEFAULT_HYBRID_CUT, passesHybridCut, type HybridCut } from './hybrid-cut.js';

const signal = (lexical: number, similarity: number, z: number) => ({ lexical, similarity, z });

describe('passesHybridCut', () => {
  it('by default selects on one uncommon shared keyword, whatever the meaning says', () => {
    expect(passesHybridCut(signal(3.4, -0.1, -2))).toBe(true);
    expect(passesHybridCut(signal(11.5, 0.28, 3))).toBe(true);
    // A common word in common is not a match, however well it happens to rank.
    expect(passesHybridCut(signal(2.7, 0.1, 1.9))).toBe(false);
  });

  it('by default selects on meaning alone only when it clears both semantic bars', () => {
    expect(passesHybridCut(signal(0, 0.36, 2.7))).toBe(true);
    expect(passesHybridCut(signal(0, 0.15, 1))).toBe(true);
    expect(passesHybridCut(signal(0, 0.14, 3.5))).toBe(false); // Stands out, but from a floor that means nothing.
    expect(passesHybridCut(signal(0, 0.4, 0.9))).toBe(false); // Similar, but so is half the vault.
  });

  const precise: HybridCut = { keywordStrong: 5, keywordMin: 4, semanticZ: 1 };

  it('can ask the meaning to confirm a single keyword', () => {
    expect(passesHybridCut(signal(5, 0, -2), precise)).toBe(true);
    expect(passesHybridCut(signal(4.1, 0.1, 1), precise)).toBe(true);
    expect(passesHybridCut(signal(4.1, 0.1, 0.99), precise)).toBe(false);
    expect(passesHybridCut(signal(3.4, 0.3, 3), precise)).toBe(false);
  });

  it('never selects on meaning alone unless that leg is configured', () => {
    expect(passesHybridCut(signal(0, 0.9, 5), precise)).toBe(false);
    expect(passesHybridCut(signal(0, 0.9, 5), { ...precise, semanticAlone: { similarity: 0.3, z: 2.1 } })).toBe(true);
  });

  it('rejects a candidate whose signals are not numbers', () => {
    expect(passesHybridCut(signal(Number.NaN, 0.5, 3))).toBe(false);
    expect(passesHybridCut(signal(6, Number.NaN, 3))).toBe(false);
    expect(passesHybridCut(signal(6, 0.5, Number.POSITIVE_INFINITY))).toBe(false);
  });

  it('defaults to the recall-first cut', () => {
    expect(DEFAULT_HYBRID_CUT).toEqual({ keywordStrong: 3, keywordMin: 3, semanticZ: 0, semanticAlone: { similarity: 0.15, z: 1 } });
    expect(DEFAULT_ACTIVE_LIMIT).toBe(20);
  });
});
