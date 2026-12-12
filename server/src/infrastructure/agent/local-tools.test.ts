import * as sdk from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { LocalConnectionRegistry, type LocalConnection } from '../../application/local-access/local-connection-registry.js';
import { localToolSelection } from './pi-engine.js';
import { buildLocalTools } from './local-tools.js';

function attachedTerminal(cwd: string): { registry: LocalConnectionRegistry; connection: LocalConnection } {
  const registry = new LocalConnectionRegistry();
  const connection: LocalConnection = {
    id: 'local-1',
    machine: {
      hostname: 'vinicius-mac',
      platform: 'darwin',
      arch: 'arm64',
      cwd,
      clientVersion: '0.2.0',
    },
    send: () => undefined,
    close: () => undefined,
  };
  registry.attach(connection);
  return { registry, connection };
}

describe('local tools', () => {
  it('restores selected tools after a server-only turn removed them in the same pi transcript', async () => {
    const { registry, connection } = attachedTerminal('/Users/test');
    const local = buildLocalTools(sdk, registry, connection.id);
    const names = local.map(tool => tool.name);
    for (const selected of [false, true]) {
      const sessionManager = sdk.SessionManager.inMemory();
      sessionManager.appendMessage({
        role: 'system', content: '', timestamp: 1,
        toolsAdded: local.map(({ name, description, parameters }) => ({ name, description, parameters })),
      });
      sessionManager.appendMessage({
        role: 'system', content: '', timestamp: 2, toolsRemoved: names.map(name => ({ name })),
      });
      const definitions = selected ? local : [];
      const { session } = await sdk.createAgentSession({
        sessionManager, settingsManager: sdk.SettingsManager.inMemory(),
        resourceLoader: new sdk.DefaultResourceLoader({
          cwd: process.cwd(), agentDir: process.cwd(), noExtensions: true, noSkills: true,
          settingsManager: sdk.SettingsManager.inMemory(),
        }),
        customTools: definitions, ...localToolSelection(definitions),
      });
      try {
        expect(session.getActiveToolNames().filter(name => name.startsWith('local_')).sort())
          .toEqual(selected ? [...names].sort() : []);
      } finally {
        session.dispose();
      }
    }
  });

  it('tells the model the launch directory used for relative paths', () => {
    const cwd = '/Users/vinicius/dev/my-project';
    const { registry, connection } = attachedTerminal(cwd);

    const tools = buildLocalTools(sdk, registry, connection.id);

    expect(tools.map((tool) => tool.name)).toEqual([
      'local_bash',
      'local_read',
      'local_write',
      'local_edit',
    ]);
    for (const tool of tools) {
      expect(tool.description).toContain(`Current working directory: ${cwd}.`);
      expect(tool.description).toContain('Relative paths start there.');
    }
  });

  it('runs on the machine directory even when the session context names the server workspace', async () => {
    const cwd = '/Users/vinicius/dev/my-project';
    const { registry, connection } = attachedTerminal(cwd);
    const frames: { callId: string; tool: string; input: Record<string, unknown> }[] = [];
    connection.send = (frame) => {
      const call = frame as { kind: string; callId: string; tool: string; input: Record<string, unknown> };
      if (call.kind !== 'call') return;
      frames.push(call);
      queueMicrotask(() => registry.settle(call.callId, {
        ok: true,
        output: call.tool === 'read' ? Buffer.from('hello').toString('base64') : '',
        exitCode: 0,
      }));
    };
    // What pi hands every tool: the session lives in the server workspace.
    const sessionContext = {
      cwd: '/home/pop/pop-agent-workspace',
      model: undefined,
      sessionManager: { getSessionId: () => 'session-1', getSessionFile: () => undefined },
    };
    const execute = (name: string, params: unknown) => {
      const tool = buildLocalTools(sdk, registry, connection.id).find((entry) => entry.name === name);
      return (tool?.execute as unknown as (...call: unknown[]) => Promise<unknown>)(
        'call-1', params, undefined, undefined, sessionContext,
      );
    };

    await execute('local_bash', { command: 'pwd' });
    await execute('local_read', { path: 'notes.txt' });

    expect(frames[0]).toMatchObject({ tool: 'bash', input: { command: 'pwd', cwd } });
    expect(frames.filter((frame) => frame.tool !== 'bash').map((frame) => frame.input['path']))
      .toEqual(expect.arrayContaining([`${cwd}/notes.txt`]));
    expect(JSON.stringify(frames)).not.toContain('/home/pop/pop-agent-workspace');
  });

  it('waits for a reconnected tray instead of rebuilding tools on an interactive fallback', () => {
    const { registry, connection: tray } = attachedTerminal('/Users/vinicius');
    tray.role = 'background';
    tray.machine.machineId = 'machine-m1';
    registry.detach(tray.id);
    registry.attach({
      id: 'local-interactive',
      role: 'interactive',
      machine: { ...tray.machine },
      send: () => undefined,
      close: () => undefined,
    });

    expect(registry.connection('machine-m1')?.id).toBe('local-interactive');
    expect(buildLocalTools(sdk, registry, 'machine-m1')).toHaveLength(4);
    expect(buildLocalTools(sdk, registry, 'machine-m1')[0]?.description).toContain('offline');

    registry.attach({
      id: 'local-reconnected-tray',
      role: 'background',
      machine: { ...tray.machine },
      send: () => undefined,
      close: () => undefined,
    });
    expect(buildLocalTools(sdk, registry, 'machine-m1')).toHaveLength(4);
  });
});

it('offline tools fail promptly without issuing transport calls or server operations', async () => {
  const registry = new LocalConnectionRegistry();
  const tools = buildLocalTools(sdk, registry, 'offline-machine');
  expect(buildLocalTools(sdk, registry, undefined)).toEqual([]);
  for (const tool of tools) {
    expect(tool.name).toMatch(/^local_/u);
    await expect(tool.execute('test', {}, undefined, undefined, {} as never)).rejects.toThrow('offline');
  }
});
