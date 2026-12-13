import type { MessageClient } from '../../domain/chat/chat.js';
import { envelope, sanitize, type RiskLevel } from '../../domain/safety/sanitize.js';

// A fixed, single-line JSON record inside the external-data envelope. Escaping
// markup and line separators prevents a title from ending the record or envelope.
export function sidebarNote(tabs: NonNullable<MessageClient['sidebarContext']>['tabs']): string {
  if (!tabs) return '';
  let risk: RiskLevel = 'low';
  const rows = tabs.titles.map((raw, index) => {
    const { clean, riskLevel } = sanitize(raw);
    if (riskLevel === 'high' || risk === 'low') risk = riskLevel;
    return { title: clean, active: index === tabs.activeIndex };
  });
  const data = JSON.stringify({ tabs: rows, omitted: tabs.omitted }).replace(/[<>\u007f-\u009f\u2028\u2029]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `\n\n${envelope(data, `side-panel tab titles; risk=${risk}`)}`;
}

// The journal keeps the prepared prompt across recovery. Read only the generated
// prefix, never scan the owner message for titles or treat its prose as taint.
const BLOCK = /^<<<external-content source="side-panel tab titles; risk=(low|suspicious|high)">>>\n[^\n]*\n[^\n]*\n\n[^\n]*\n<<<end-external-content>>>\n\n/u;
export function withoutSidebarNote(prompt: string): string { return prompt.replace(BLOCK, ''); }
export function sidebarRisk(afterChannel: string): RiskLevel {
  const risk = BLOCK.exec(afterChannel)?.[1];
  return risk === 'high' || risk === 'suspicious' ? risk : 'low';
}
