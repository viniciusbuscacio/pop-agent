import { describe, expect, it } from 'vitest';
import { vocabularyOverlap } from './skill-vocabulary.js';

describe('vocabularyOverlap', () => {
  it('is one for the same words and zero for none in common', () => {
    expect(vocabularyOverlap('deploy the blog', 'Deploy blog')).toBe(1);
    expect(vocabularyOverlap('deploy the blog', 'tune a guitar')).toBe(0);
  });

  it('is the shared share of the content words of both', () => {
    // deploy, blog, cloudflare | deploy, blog, netlify -> 2 shared of 4
    expect(vocabularyOverlap('deploy blog to cloudflare', 'deploy blog to netlify')).toBeCloseTo(0.5);
  });

  it('ignores stop words in either language and folds plurals', () => {
    expect(vocabularyOverlap('como usar os commits', 'how to use the commit')).toBe(1);
  });

  it('is zero when either side has no content words', () => {
    expect(vocabularyOverlap('', 'deploy')).toBe(0);
    expect(vocabularyOverlap('the of and', 'deploy')).toBe(0);
  });
});
