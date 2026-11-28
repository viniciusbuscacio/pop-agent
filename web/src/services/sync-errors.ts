/**
 * Names what a refresh round could not read, from the sync queue's job keys.
 * The generic notice gave the owner nothing to act on or report; the names do.
 * Settings keys are shown as they are: they are stable, non-secret resource
 * names, and inventing a label per key would hide which one failed.
 */
export function describeSyncErrors(
  errors: readonly string[],
  chatTitle: (chatId: string) => string | undefined = () => undefined,
): string[] {
  const names: string[] = [];
  const add = (name: string): void => { if (!names.includes(name)) names.push(name); };
  let unnamedChats = 0;
  for (const key of errors) {
    if (key === 'manifest') add('sync status');
    else if (key === 'chats' || key === 'archived') add('chat list');
    else if (key === 'files') add('Files');
    else if (key.startsWith('chat:')) {
      const title = chatTitle(key.slice(5));
      if (title === undefined || title.length === 0) unnamedChats += 1;
      else add(`chat "${title.length > 40 ? `${title.slice(0, 40)}…` : title}"`);
    } else if (key.startsWith('settings:')) add(`settings (${key.slice(9)})`);
    else if (!key.startsWith('check-chat:')) add(key);
  }
  if (unnamedChats > 0) add(unnamedChats === 1 ? '1 chat' : `${String(unnamedChats)} chats`);
  // A long list is a symptom of one cause (offline, signed out); keep it readable.
  return names.length > 4 ? [...names.slice(0, 4), `${String(names.length - 4)} more`] : names;
}
