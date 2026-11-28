/**
 * What the router is asked about (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * A message alone is often not about anything: "e o backup do github?" names
 * no backup, and "ok, pode prosseguir" names nothing at all. The subject is in
 * what the owner said just before, and sometimes in the conversation's title.
 *
 * The router library weighs these itself -- the message ten, each earlier one
 * a point less, the message also searched alone, and each related text on its
 * own -- so this module only decides what to hand it. Gluing the history into
 * one string, as the first version did, let ten old messages outvote the new
 * one: on a hand-labelled production sample the expected skill was available
 * for 68% of messages that way and 82% this way.
 *
 * Only the owner's own messages: the assistant's replies quote skills and
 * tool output, and would pull the router toward whatever it last said.
 */
export interface RoutingQuery {
  /** The message being answered. */
  message: string;
  /** The owner's earlier messages in this conversation, most recent first. */
  history: string[];
  /** Short texts that name the subject from outside the messages, such as the conversation's title. */
  related: string[];
}

/** The library reads nine earlier texts: weights nine down to one. */
export const ROUTING_HISTORY_MESSAGES = 9;
/** A pasted log should not drown the messages around it. */
const HISTORY_MESSAGE_CHARS = 600;
/** Message and history together, well under the router's input limit. */
const QUERY_CHARS = 6_000;
const RELATED_TEXTS = 3;
const RELATED_CHARS = 200;

export function routingQuery(message: string, previous: readonly string[] = [], related: readonly string[] = []): RoutingQuery {
  const current = message.slice(0, QUERY_CHARS);
  let left = QUERY_CHARS - current.length;
  const history: string[] = [];
  for (const text of previous) {
    if (history.length >= ROUTING_HISTORY_MESSAGES || left <= 0) break;
    const bounded = text.trim().slice(0, Math.min(HISTORY_MESSAGE_CHARS, left));
    if (bounded.length === 0) continue;
    history.push(bounded);
    left -= bounded.length;
  }
  return {
    message: current,
    history,
    related: related.map((text) => text.trim().slice(0, RELATED_CHARS)).filter((text) => text.length > 0).slice(0, RELATED_TEXTS),
  };
}
