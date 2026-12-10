import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { LocalConnectionRegistry } from '../../application/local-access/local-connection-registry.js';
import { remoteOperations } from './remote-operations.js';

/**
 * The local tool set: pi's own tools, pointed at the attached terminal
 * (docs/cli.md, step 3).
 *
 * The SAME definitions the server set uses, built again with remote
 * operations. Nothing is re-implemented, so the schemas, the truncation
 * limits and the error shapes cannot drift between the two machines -- and a
 * pi release improves both at once.
 *
 * Only the name and the wording change. The server's set keeps `bash`,
 * `read`, `write`, `edit`, because it is the one that is always there: a
 * phone session has only that, and a tool must not mean a different machine
 * depending on whether a terminal happens to be open. The prefix is what
 * tells the model -- and the taint guard -- which machine a call is bound
 * for.
 */

type Sdk = typeof import('@earendil-works/pi-coding-agent');

export function buildLocalTools(
  sdk: Sdk,
  localConnections: LocalConnectionRegistry,
  connectionId: string | undefined,
): ToolDefinition[] {
  const connection = localConnections.executionConnection(connectionId);
  if (connection === undefined) {
    if (connectionId === undefined) return [];
    // Keep explicit local tools unavailable, never substitute server operations.
    const definitions = [
      sdk.createBashToolDefinition('.'), sdk.createReadToolDefinition('.'),
      sdk.createWriteToolDefinition('.'), sdk.createEditToolDefinition('.'),
    ];
    return definitions.map(definition => ({
      ...definition,
      name: `local_${definition.name}`,
      label: `${definition.label} (local machine offline)`,
      description: 'The selected local machine is offline. Conversation can continue. This local tool is unavailable: ask the user to reconnect Pop Local Access if needed. Never use server tools as a substitute for operations intended for this machine.',
      execute: async () => { throw new Error('The selected local machine is offline. Reconnect Pop Local Access before using local tools.'); },
    })) as ToolDefinition[];
  }

  const { machine } = connection;
  const where = `${machine.hostname} (${machine.platform}/${machine.arch})`;
  const operations = remoteOperations(localConnections, connection.id);

  // Typed by what it actually touches, not by ToolDefinition: each of pi's
  // definitions is a narrower generic, and the contravariant `renderCall`
  // makes the wide one refuse them. Renaming needs three string fields.
  const rename = <T extends { name: string; label: string; description: string; execute: unknown }>(
    definition: T,
    name: string,
    what: string,
  ): T => ({
    ...definition,
    name,
    label: `${definition.label} (${machine.hostname})`,
    // pi resolves relative paths and the shell directory from the session
    // context before the directory this definition was built with. That
    // context names the server workspace, which does not exist on the other
    // machine, so every local call carries the machine's own directory.
    execute: ((...args: unknown[]) =>
      (definition.execute as (...call: unknown[]) => unknown)(
        ...args.slice(0, 4),
        onMachine(args[4], machine.cwd),
        ...args.slice(5),
      )) as T['execute'],
    // The description carries the whole weight of the choice: it is the only
    // thing telling the model which machine this touches. The launch directory
    // belongs here too: pi uses it for relative paths, but its stock tool text
    // only says "current working directory" without naming that directory.
    description: `${what} on ${where} -- the machine the user is typing on, NOT the Pop Agent server. Current working directory: ${machine.cwd}. Relative paths start there. Use this for files and commands that live there. The unprefixed tools stay on the server.`,
  });

  return [
    rename(
      sdk.createBashToolDefinition(machine.cwd, { operations: operations.bash }),
      'local_bash',
      'Run a shell command',
    ),
    rename(
      sdk.createReadToolDefinition(machine.cwd, { operations: operations.read }),
      'local_read',
      'Read a file',
    ),
    rename(
      sdk.createWriteToolDefinition(machine.cwd, { operations: operations.write }),
      'local_write',
      'Write a file',
    ),
    rename(
      sdk.createEditToolDefinition(machine.cwd, { operations: operations.edit }),
      'local_edit',
      'Edit a file',
    ),
  ] as ToolDefinition[];
}

/** The session context as pi built it, except for the directory it reports. */
function onMachine(context: unknown, cwd: string): unknown {
  if (typeof context !== 'object' || context === null) return context;
  return new Proxy(context, {
    get(target, property) {
      if (property === 'cwd') return cwd;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...call: unknown[]) => unknown).bind(target) : value;
    },
  });
}
