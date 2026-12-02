import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createTestApp, setupTestSession, type TestApp } from '../../testing/app-fixture.js';

const PASSWORD = 'correct horse battery';

async function signedIn(): Promise<TestApp & { token: string }> {
  const fixture = createTestApp();
  const token = await setupTestSession(fixture.app, PASSWORD);
  return { ...fixture, token };
}

function auth(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function json(token: string): Record<string, string> {
  return { ...auth(token), 'content-type': 'application/json' };
}

describe('files thumbnails', () => {
  async function withPicture(): Promise<TestApp & { token: string }> {
    const fixture = await signedIn();
    const png = await sharp({ create: { width: 900, height: 300, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();
    fixture.files.write('Attachments/trip/photo.png', png);
    fixture.files.write('notes.md', Buffer.from('# notes'));
    fixture.files.write('broken.png', Buffer.from('not really a png'));
    return fixture;
  }
  const get = (fixture: TestApp & { token: string }, query: string, headers = auth(fixture.token)) =>
    Promise.resolve(fixture.app.request(`/v1/files/thumbnail?${query}`, { headers }));

  it('needs a session', async () => {
    const fixture = await withPicture();
    expect((await get(fixture, 'path=Attachments/trip/photo.png', {})).status).toBe(401);
  });

  it('serves a small WebP of an image, never the original, and nothing to keep on disk', async () => {
    const fixture = await withPicture();
    const res = await get(fixture, `path=${encodeURIComponent('Attachments/trip/photo.png')}&size=160`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 160, 53]);
  });

  it('defaults to the larger size and refuses sizes it does not offer', async () => {
    const fixture = await withPicture();
    const res = await get(fixture, 'path=Attachments/trip/photo.png');
    expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(320);
    expect((await get(fixture, 'path=Attachments/trip/photo.png&size=4000')).status).toBe(400);
  });

  it('answers with a code the grid turns into an icon for everything that has no thumbnail', async () => {
    const fixture = await withPicture();
    expect((await get(fixture, 'path=notes.md')).status).toBe(415);
    expect((await get(fixture, 'path=broken.png')).status).toBe(415);
    expect((await get(fixture, 'path=missing.png')).status).toBe(404);
    expect((await get(fixture, 'path=Attachments/trip')).status).toBe(415);
  });

  it('stays inside the Files jail', async () => {
    const fixture = await withPicture();
    for (const path of ['../secret.png', '/etc/passwd.png', '.hidden/x.png', 'Garbage/x.png']) {
      const res = await get(fixture, `path=${encodeURIComponent(path)}`);
      expect([400, 404], path).toContain(res.status);
    }
  });
});

describe('files routes', () => {
  it('authenticates conditional metadata reads and changes ETags only with the projection', async () => {
    const fixture = await signedIn();
    const first = await fixture.app.request('/v1/files', { headers: auth(fixture.token) });
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"[a-f0-9]{64}"$/);
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    expect((await fixture.app.request('/v1/files', { headers: { 'If-None-Match': etag! } })).status).toBe(401);
    const unchanged = await fixture.app.request('/v1/files', { headers: { ...auth(fixture.token), 'If-None-Match': `"other", W/${etag}` } });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe('');
    expect(unchanged.headers.get('etag')).toBe(etag);
    fixture.files.write('new.txt', Buffer.from('new'));
    const changed = await fixture.app.request('/v1/files', { headers: { ...auth(fixture.token), 'If-None-Match': etag! } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await changed.json()).toMatchObject({ tree: [{ path: 'new.txt' }] });
  });
  it('serves the tree as the disk has it', async () => {
    const fixture = await signedIn();
    fixture.files.write('reports/pesca.pdf', Buffer.from('pdf'));
    fixture.files.write('root.txt', Buffer.from('txt'));

    const res = await fixture.app.request('/v1/files', { headers: auth(fixture.token) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tree: { path: string }[] };
    expect(body.tree.map((n) => n.path)).toEqual(['reports', 'root.txt']);
  });

  it('uploads into the open folder', async () => {
    const fixture = await signedIn();

    const form = new FormData();
    form.append('file', new File(['hello'], 'hello.txt', { type: 'text/plain' }));
    form.append('dir', 'inbox');
    const res = await fixture.app.request('/v1/files', {
      method: 'POST',
      headers: auth(fixture.token),
      body: form,
    });
    expect(res.status).toBe(201);
    expect(fixture.files.read('inbox/hello.txt')?.toString()).toBe('hello');
  });

  it('requires a current session as well as a valid signature for file bytes', async () => {
    const fixture = await signedIn();
    fixture.files.write('reports/pesca.pdf', Buffer.from('%PDF-fake'));

    const mint = await fixture.app.request('/v1/files/link', {
      method: 'POST',
      headers: json(fixture.token),
      body: JSON.stringify({ path: 'reports/pesca.pdf' }),
    });
    expect(mint.status).toBe(200);
    const { url } = (await mint.json()) as { url: string };

    const anonymous = await fixture.app.request(url);
    expect(anonymous.status).toBe(401);
    const good = await fixture.app.request(url, { headers: json(fixture.token) });
    expect(good.status).toBe(200);
    expect(await good.text()).toBe('%PDF-fake');
    expect(good.headers.get('content-type')).toBe('application/pdf');

    const forged = await fixture.app.request(url.replace('sig=', 'sig=X'), { headers: json(fixture.token) });
    expect(forged.status).toBe(403);

    const noSig = await fixture.app.request('/files/download?path=reports%2Fpesca.pdf', { headers: json(fixture.token) });
    expect(noSig.status).toBe(403);
    const revoked = await fixture.app.request('/v1/auth/change-password', {
      method: 'POST', headers: json(fixture.token),
      body: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'replacement password 123' }),
    });
    expect(revoked.status).toBe(200);
    expect((await fixture.app.request(url, { headers: json(fixture.token) })).status).toBe(401);
    const { token: replacement } = await revoked.json() as { token: string };
    expect((await fixture.app.request(url, { headers: json(replacement) })).status).toBe(200);
  });

  it('refuses a link request whose path escapes the tree', async () => {
    const fixture = await signedIn();
    const res = await fixture.app.request('/v1/files/link', {
      method: 'POST',
      headers: json(fixture.token),
      body: JSON.stringify({ path: '../secret.key' }),
    });
    expect(res.status).toBe(400);
  });

  it('moves, refuses an occupied target, and deletes into the trash', async () => {
    const fixture = await signedIn();
    fixture.files.write('a.txt', Buffer.from('a'));
    fixture.files.write('b.txt', Buffer.from('b'));

    const moved = await fixture.app.request('/v1/files/move', {
      method: 'POST',
      headers: json(fixture.token),
      body: JSON.stringify({ from: 'a.txt', to: 'sub/a.txt' }),
    });
    expect(moved.status).toBe(204);

    const clash = await fixture.app.request('/v1/files/move', {
      method: 'POST',
      headers: json(fixture.token),
      body: JSON.stringify({ from: 'b.txt', to: 'sub/a.txt' }),
    });
    expect(clash.status).toBe(409);

    const deleted = await fixture.app.request('/v1/files?path=sub%2Fa.txt', {
      method: 'DELETE',
      headers: auth(fixture.token),
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual(
      expect.objectContaining({ name: 'a.txt', originalPath: 'sub/a.txt', kind: 'file' }),
    );

    const trash = await fixture.app.request('/v1/trash', { headers: auth(fixture.token) });
    const { entries } = (await trash.json()) as {
      entries: { name: string; originalPath: string }[];
    };
    expect(entries).toEqual([
      expect.objectContaining({ name: 'a.txt', originalPath: 'sub/a.txt' }),
    ]);
  });

  it('restores from the trash to the original path', async () => {
    const fixture = await signedIn();
    fixture.files.write('keep/me.txt', Buffer.from('x'));
    fixture.files.remove('keep/me.txt');

    const res = await fixture.app.request('/v1/trash/me.txt/restore', {
      method: 'POST',
      headers: auth(fixture.token),
    });
    expect(res.status).toBe(204);
    expect(fixture.files.read('keep/me.txt')?.toString()).toBe('x');
  });

  it('searches names live', async () => {
    const fixture = await signedIn();
    fixture.files.write('reports/Pesca.pdf', Buffer.from('x'));

    const res = await fixture.app.request('/v1/files/search?q=pesca', {
      headers: auth(fixture.token),
    });
    const body = (await res.json()) as { hits: { path: string }[] };
    expect(body.hits.map((hit) => hit.path)).toEqual(['reports/Pesca.pdf']);
  });
});

  it('edits UTF-8 text conditionally, including empty content, and refuses stale editors', async () => {
    const fixture=await signedIn();fixture.files.write('note.spec',Buffer.from('Olá'));
    const read=await fixture.app.request('/v1/files/text?path=note.spec',{headers:auth(fixture.token)});
    expect(read.status).toBe(200);const original=await read.json() as {content:string;revision:string};
    expect(original.content).toBe('Olá');
    const save=(content:string)=>fixture.app.request('/v1/files/text',{method:'PUT',headers:json(fixture.token),body:JSON.stringify({path:'note.spec',content,revision:original.revision})});
    expect((await save('')).status).toBe(200);expect(fixture.files.read('note.spec')?.length).toBe(0);
    expect((await save('stale')).status).toBe(409);expect(fixture.files.read('note.spec')?.length).toBe(0);
    fixture.files.remove('note.spec');expect((await save('recreate')).status).toBe(404);
  });
  it('restricts text editing to authenticated, supported, bounded UTF-8 files inside Files', async () => {
    const fixture=await signedIn();
    fixture.files.write('binary.txt',Buffer.from([0xff,0xfe]));
    fixture.files.write('large.txt',Buffer.alloc(1024*1024+1,65));
    fixture.files.write('archive.zip',Buffer.from('text pretending to be an archive'));
    for(const [path,status] of [['binary.txt',415],['large.txt',413],['archive.zip',415],['../secret.key',400]] as const){
      expect((await fixture.app.request('/v1/files/text?path='+encodeURIComponent(path),{headers:auth(fixture.token)})).status).toBe(status);
    }
    expect((await fixture.app.request('/v1/files/text?path=binary.txt')).status).toBe(401);
  });
