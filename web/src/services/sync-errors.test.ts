import { describe, expect, it } from 'vitest';
import { describeSyncErrors } from './sync-errors';

describe('describeSyncErrors', () => {
  it('names each kind of resource once', () => {
    expect(describeSyncErrors(['files', 'chats', 'archived', 'settings:update-status', 'manifest'])).toEqual([
      'Files', 'chat list', 'settings (update-status)', 'sync status',
    ]);
  });

  it('uses a chat title when it is known and counts the ones it cannot name', () => {
    const titles: Record<string, string> = { a: 'Legatus', long: 'x'.repeat(60) };
    expect(describeSyncErrors(['chat:a', 'chat:b', 'chat:c', 'chat:long'], (id) => titles[id])).toEqual([
      'chat "Legatus"', `chat "${'x'.repeat(40)}…"`, '2 chats',
    ]);
    expect(describeSyncErrors(['chat:b'])).toEqual(['1 chat']);
  });

  it('ignores navigation checks and shortens a long list', () => {
    expect(describeSyncErrors(['check-chat:a'])).toEqual([]);
    expect(describeSyncErrors(['files', 'chats', 'manifest', 'settings:a', 'settings:b', 'settings:c'])).toEqual([
      'Files', 'chat list', 'sync status', 'settings (a)', '2 more',
    ]);
  });
});
