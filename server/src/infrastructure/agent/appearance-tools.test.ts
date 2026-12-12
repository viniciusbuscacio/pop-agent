import { describe, expect, it } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { AppearanceChange } from '../../application/appearance/client-appearance.js';
import type { ClientAppearance } from '../../domain/chat/chat.js';
import { buildAppearanceTools } from './appearance-tools.js';

const PHONE: ClientAppearance = { theme: 'pop', mode: 'dark', choice: 'system', target: 'tab-phone-0001' };

function tool(current: ClientAppearance | undefined, changes: AppearanceChange[] = [], ok = true) {
  const [definition] = buildAppearanceTools((entry: ToolDefinition) => entry, {
    current: () => current,
    change: (change) => {
      changes.push(change);
      return ok ? { ok: true, theme: change.theme ?? 'pop', choice: change.mode ?? 'system' } : { ok: false, reason: 'unknown_theme' };
    },
  });
  if (definition === undefined) throw new Error('no tool');
  const run = async (params: Record<string, unknown>): Promise<string> => {
    const result = await (definition.execute as unknown as (id: string, params: unknown) => Promise<{ content: { text: string }[] }>)('call-1', params);
    return result.content[0]?.text ?? '';
  };
  return { definition, run };
}

describe('set_appearance', () => {
  it('reads the current appearance when given nothing to change', async () => {
    const changes: AppearanceChange[] = [];
    const { definition, run } = tool(PHONE, changes);
    expect(definition.name).toBe('set_appearance');
    const answer = await run({});
    expect(answer).toContain('theme "pop", dark (following the system) mode');
    expect(answer).toContain('charcoal-indigo');
    expect(definition.parameters).toMatchObject({
      properties: { theme: { anyOf: expect.arrayContaining([expect.objectContaining({ const: 'charcoal-indigo' })]) } },
    });
    expect(changes).toEqual([]);
  });

  it('changes only what was asked, on that device', async () => {
    const changes: AppearanceChange[] = [];
    const { run } = tool(PHONE, changes);
    expect(await run({ theme: 'graphite' })).toContain('theme "graphite", system mode');
    expect(await run({ mode: 'light' })).toContain('light mode');
    expect(changes).toEqual([{ theme: 'graphite' }, { mode: 'light' }]);
  });

  it('says so when the device reported no appearance, and never exposes the tab identifier', async () => {
    expect(await tool(undefined).run({ theme: 'clay' })).toContain('did not report an appearance');
    expect(await tool(PHONE).run({})).not.toContain('tab-phone');
  });

  it('lists what exists when the theme does not', async () => {
    expect(await tool(PHONE, [], false).run({ theme: 'clay' })).toContain('No such theme. Themes: pop, graphite, clay, midnight, forest, charcoal-indigo.');
  });
});
