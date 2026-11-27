/**
 * What the router is asked about (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * A message alone is often not about anything: "e o backup do github?" names
 * no backup, and "ok, pode prosseguir" names nothing at all. The subject is in
 * what the owner said just before. Measured on 275 real message-to-skill
 * pairs, the right skill was among the first twenty candidates for 75% of
 * messages read alone and for 95% read with the ten before them -- a larger
 * gain than any change of model or threshold tried.
 *
 * Only the owner's own messages: the assistant's replies quote skills and
 * tool output, and would pull the router toward whatever it last said.
 */
export const ROUTING_CONTEXT_MESSAGES = 10;
/** A pasted log should not drown the nine messages around it. */
const CONTEXT_MESSAGE_CHARS = 600;
/** Well under the candidate's 32,768-character input limit. */
const QUERY_CHARS = 6_000;

/** The current message first, then the previous ones, most recent first. */
export function routingQuery(message: string, previous: readonly string[] = []): string {
  const context = previous
    .slice(0, ROUTING_CONTEXT_MESSAGES)
    .map((text) => text.trim().slice(0, CONTEXT_MESSAGE_CHARS))
    .filter((text) => text.length > 0);
  return [message, ...context].join('\n').slice(0, QUERY_CHARS);
}
