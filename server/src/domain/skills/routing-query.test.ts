import { describe, expect, it } from 'vitest';
import { ROUTING_HISTORY_MESSAGES, routingQuery } from './routing-query.js';

describe('routingQuery', () => {
  it('is the message alone when nothing came before', () => {
    expect(routingQuery('e o backup do github?')).toEqual({ message: 'e o backup do github?', history: [], related: [] });
  });

  it('keeps the earlier messages apart, in the order given, for the router to weigh', () => {
    expect(routingQuery('e agora?', ['configurei o mikrotik', 'a internet caiu']).history).toEqual(['configurei o mikrotik', 'a internet caiu']);
  });

  it('hands over at most nine earlier messages and skips empty ones', () => {
    const previous = Array.from({ length: 14 }, (_, index) => (index === 1 ? '   ' : `m${String(index)}`));
    const { history } = routingQuery('now', previous);
    expect(history).toHaveLength(ROUTING_HISTORY_MESSAGES);
    expect(history[0]).toBe('m0');
    expect(history[1]).toBe('m2');
    expect(history.at(-1)).toBe('m9');
  });

  it('keeps a pasted log from crowding out the conversation', () => {
    const { history } = routingQuery('why?', ['x'.repeat(5_000), 'the deploy failed']);
    expect(history[0]).toHaveLength(600);
    expect(history[1]).toBe('the deploy failed');
  });

  it('never exceeds the bound, whatever the message and history', () => {
    const long = routingQuery('y'.repeat(50_000), ['z']);
    expect(long.message).toHaveLength(6_000);
    expect(long.history).toEqual([]);
    const full = routingQuery('q'.repeat(5_500), ['a'.repeat(600), 'b'.repeat(600)]);
    expect(full.message.length + full.history.join('').length).toBeLessThanOrEqual(6_000);
    expect(full.history).toEqual(['a'.repeat(500)]);
  });

  it('carries a few short related texts and drops blank ones', () => {
    expect(routingQuery('quanto custa?', [], ['  Migração da transcrição para a nuvem ', '', 'x'.repeat(500), 'c', 'd']).related).toEqual(['Migração da transcrição para a nuvem', 'x'.repeat(200), 'c']);
  });
});
