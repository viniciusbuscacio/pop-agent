import { describe, expect, it } from 'vitest';
import { pinnedBodies, type Skill } from './skill.js';

function skill(slug: string, name: string): Skill {
  return { slug, name, description: 'w', whenToUse: 'w', body: `# ${name}`, source: 'builtin' };
}

describe('pinnedBodies', () => {
  it('returns only the pinned bodies, in order', () => {
    expect(pinnedBodies([skill('git', 'Git'), { ...skill('identity', 'Identity'), pinned: true }, { ...skill('rules', 'Rules'), pinned: true }])).toEqual(['# Identity', '# Rules']);
  });

  it('leaves a disabled pinned skill out of the session prompt', () => {
    expect(pinnedBodies([{ ...skill('identity', 'Identity'), pinned: true, enabled: false }])).toEqual([]);
  });
});
