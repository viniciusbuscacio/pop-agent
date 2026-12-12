import type { MessageClient } from '../../domain/chat/chat.js';
import type { MessageDTO } from '@pop-agent/shared';

export function a2aMessageOrigin(client?: MessageClient): Pick<MessageDTO, 'a2aAuthor' | 'a2aPeerName'> {
  if (!client?.kind.startsWith('a2a-')) return {};
  return {
    a2aAuthor: client.kind === 'a2a-owner' ? 'owner' : client.kind === 'a2a-agent' ? 'agent' : 'unknown',
    ...(client.a2aPeerName === undefined ? {} : { a2aPeerName: client.a2aPeerName }),
  };
}
