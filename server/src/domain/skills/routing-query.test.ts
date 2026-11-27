import { describe, expect, it } from 'vitest';
import { ROUTING_CONTEXT_MESSAGES, routingQuery } from './routing-query.js';

describe('routingQuery', () => {
  it('is the message itself when nothing came before', () => {
    expect(routingQuery('e o backup do github?')).toBe('e o backup do github?');
  });

  it('puts the current message first, then the previous ones as given', () => {
    expect(routingQuery('e agora?', ['configurei o mikrotik', 'a internet caiu'])).toBe('e agora?\nconfigurei o mikrotik\na internet caiu');
  });

  it('reads at most ten previous messages and skips empty ones', () => {
    const previous = Array.from({ length: 14 }, (_, index) => (index === 1 ? '   ' : `m${String(index)}`));
    const lines = routingQuery('now', previous).split('\n');
    expect(lines).toHaveLength(1 + ROUTING_CONTEXT_MESSAGES - 1);
    expect(lines.at(-1)).toBe('m9');
  });

  it('keeps a pasted log from crowding out the conversation', () => {
    const query = routingQuery('why?', ['x'.repeat(5_000), 'the deploy failed']);
    expect(query).toContain('the deploy failed');
    expect(query.length).toBeLessThan(700);
  });

  it('never exceeds the bound, whatever the message', () => {
    expect(routingQuery('y'.repeat(50_000), ['z'])).toHaveLength(6_000);
  });
});
