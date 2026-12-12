import { readFileSync } from 'node:fs';
import { SqliteA2aInboundRepo } from './sqlite-a2a-inbound-repo.js';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate } from './migrate.js';

function tableNames(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
    .map((row) => row.name);
}

describe('A2A migration 045', () => {
  it('creates the agent, discovery, and durable task tables', () => {
    const db = new Database(':memory:');
    migrate(db);

    expect(tableNames(db)).toEqual(expect.arrayContaining([
      'a2a_agents', 'a2a_interfaces', 'a2a_skills', 'a2a_tasks',
    ]));
    expect((db.prepare('SELECT version FROM schema_migrations WHERE version = 45').get() as {
      version: number;
    }).version).toBe(45);
    const columns = db.prepare('PRAGMA table_info(a2a_agents)').all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toEqual(expect.arrayContaining([
      'agent_card_path', 'auth_provider', 'entra_tenant_id', 'entra_client_id', 'entra_scope',
    ]));
    db.close();
  });

  it('constrains persisted task states to the application contract', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db);
    db.prepare(`INSERT INTO a2a_agents
      (id,name,base_url,auth_kind,created_at,updated_at) VALUES (?,?,?,?,?,?)`).run(
      'agent', 'Agent', 'https://agent.test', 'none', 'T', 'T',
    );

    expect(() => db.prepare(`INSERT INTO a2a_tasks
      (id,agent_id,remote_task_id,state,request_text,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run('task', 'agent', 'remote', 'unknown', 'hello', 'T', 'T'))
      .toThrow(/CHECK constraint failed/);
    db.close();
  });
});

it('migrates existing inbound records into only the legacy namespace without changing results or deduplication', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE a2a_tasks (id TEXT); CREATE TABLE messages (id TEXT);');
  const sql = (file: string) => readFileSync(new URL(`../../../migrations/${file}`, import.meta.url), 'utf8');
  db.exec(sql('049_a2a_message_authors.sql'));
  db.prepare('INSERT INTO a2a_inbound_tasks VALUES (?,?,?,?,?,?,?,?,?,?)').run(
    'task', 'message', 'context', 'chat', 'run', 'digest', 'T', 'completed', 'retained answer', 'T');
  db.exec("CREATE TABLE secrets (key TEXT PRIMARY KEY); INSERT INTO secrets VALUES ('a2a.server-key'), ('other');");
  db.exec(sql('052_a2a_peer_ownership.sql'));
  const repo = new SqliteA2aInboundRepo(db);
  expect(db.prepare('SELECT key FROM secrets').all()).toEqual([{ key: 'other' }]);
  const saved = repo.get('legacy', 'task')!;
  expect(saved).toMatchObject({ peerId: 'legacy', digest: 'digest', text: 'retained answer', state: 'completed' });
  expect(repo.byMessage('legacy', 'message')).toEqual(saved);
  expect(repo.byContext('new-peer', 'context')).toBeUndefined();
  expect(repo.get('new-peer', 'task')).toBeUndefined();
  repo.save({ ...saved, peerId: 'new-peer', id: 'other', contextId: 'other-context' });
  expect(repo.byMessage('new-peer', 'message')?.id).toBe('other');
  expect(repo.byMessage('legacy', 'message')).toEqual(saved);
  db.close();
});
