import { Type } from 'typebox';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { AppearanceChange, AppearanceChangeResult } from '../../application/appearance/client-appearance.js';
import type { ClientAppearance } from '../../domain/chat/chat.js';

/**
 * Lets the agent see and change how the app looks on the device it is being
 * talked to from. Born from a real exchange (Vinicius, 02/12): asked which
 * theme he was using, the agent could only say that the theme did not reach
 * it -- and it had no way to change one either.
 *
 * Appearance is per device and lives in the browser. The tool changes the one
 * tab that sent the current message; nothing is stored on the server.
 */

type DefineTool = (tool: ToolDefinition) => ToolDefinition;

const THEMES = ['pop', 'graphite', 'clay', 'midnight', 'forest'] as const;
const MODES = ['system', 'light', 'dark'] as const;

function text(body: string): { content: [{ type: 'text'; text: string }]; details: undefined } {
  return { content: [{ type: 'text', text: body }], details: undefined };
}

function describe(appearance: ClientAppearance): string {
  const mode = appearance.choice === 'system' ? `${appearance.mode} (following the system)` : appearance.mode;
  return `theme "${appearance.theme}", ${mode} mode`;
}

const AVAILABLE = `Themes: ${THEMES.join(', ')}. Modes: ${MODES.join(', ')}.`;

export interface AppearanceToolsApi {
  current(): ClientAppearance | undefined;
  change(change: AppearanceChange): AppearanceChangeResult;
}

export function buildAppearanceTools(defineTool: DefineTool, api: AppearanceToolsApi): ToolDefinition[] {
  const set = defineTool({
    name: 'set_appearance',
    label: 'Set appearance',
    description:
      'Shows or changes how Pop Agent looks on the device that sent the current message: the colour ' +
      'theme (pop, graphite, clay, midnight, forest) and the mode (system, light, dark). Call it with ' +
      'no arguments to read the current appearance. Each device keeps its own; only that device changes. ' +
      'Use it when the user asks which theme they are using or asks to change the theme, the colours, ' +
      'or light/dark mode.',
    promptSnippet: 'set_appearance(theme?, mode?) — read or change the theme and light/dark mode on the user\'s device',
    parameters: Type.Object({
      theme: Type.Optional(Type.Union(THEMES.map((theme) => Type.Literal(theme)))),
      mode: Type.Optional(Type.Union(MODES.map((mode) => Type.Literal(mode)))),
    }),
    execute: (_id, params) => {
      const change = params as AppearanceChange;
      const current = api.current();
      if (current === undefined) {
        return Promise.resolve(
          text('The device that sent this message did not report an appearance (the terminal and scripts have none), so there is nothing to show or change here. It is changed in Settings → Appearance on each device.'),
        );
      }
      if (change.theme === undefined && change.mode === undefined) {
        return Promise.resolve(text(`Current appearance on this device: ${describe(current)}. ${AVAILABLE}`));
      }
      const result = api.change(change);
      if (!result.ok) {
        return Promise.resolve(text(result.reason === 'unknown_theme' ? `No such theme. ${AVAILABLE}` : 'This device can no longer be reached to change its appearance.'));
      }
      return Promise.resolve(
        text(`Asked this device to switch to theme "${result.theme}", ${result.choice} mode. It applies at once and is remembered on that device only.`),
      );
    },
  });
  return [set];
}
