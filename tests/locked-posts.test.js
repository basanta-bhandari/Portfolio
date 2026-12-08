import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./helpers/db-loader.mjs', import.meta.url);
process.env.JWT_SECRET = 'local-test-secret-with-enough-entropy';
process.env.DATABASE_URL = 'postgres://test.invalid/test';

const { signSession, hashPasswordAsync, normalizePermissions, isFriendOnly, groupIds } = await import('../lib/auth.js');
const { decryptContent, bytesFromLetters, PAD_BLOCK } = await import('../lib/locked-posts.js');

// ---- in-memory database stub (matches the SQL these handlers send) ----
const accounts = new Map();
let groups = [{ id: 1, label: 'school' }, { id: 2, label: '' }];
let posts = [];
let nextPostId = 1;
const queries = [];
function account(id, username, role, permissions, extra = {}) {
  accounts.set(id, { id, username, password_hash: extra.password_hash || '0'.repeat(32) + ':' + '0'.repeat(128), role, permissions, is_active: extra.active !== false, auth_version: 1 });
}
account(1, 'owner', 'super', []);
account(2, 'blogger', 'admin', ['blog']);
account(3, 'friend1', 'admin', ['group:1']);
account(4, 'friend2', 'admin', ['group:2']);
account(5, 'gone', 'admin', ['group:1'], { active: false });
account(6, 'tetherer', 'admin', ['tether', 'group:2']);

globalThis.__portfolioTestSql = async (parts, ...values) => {
  const query = parts.join('?');
  queries.push(query);
  if (/^\s*(ALTER|CREATE)/.test(query)) return [];
  if (/FROM admin_users\s+WHERE id/.test(query)) { const a = accounts.get(values[0]); return a ? [{ ...a }] : []; }
  if (/FROM revoked_sessions/.test(query)) return [];
  if (/INSERT INTO login_attempts/.test(query)) return values[0].map(key => ({ key, attempts: 1 }));
  if (/DELETE FROM login_attempts/.test(query)) return [];
  if (/SELECT value FROM site_settings WHERE key = 'friend_groups'/.test(query)) return [{ value: groups }];
  if (/INSERT INTO site_settings/.test(query) && /friend_groups/.test(query)) { groups = JSON.parse(values[0]); return []; }
  if (/INSERT INTO admin_presence/.test(query)) return [];
  if (/FROM admin_users users/.test(query)) return [];
  if (/UPDATE admin_users\s+SET password_hash/.test(query)) { accounts.get(values[1]).password_hash = values[0]; return []; }
  if (/INSERT INTO admin_users/.test(query)) return [{ id: 99, username: values[0], role: values[2], permissions: JSON.parse(values[3]), is_active: true }];
  if (/INSERT INTO posts/.test(query)) {
    if (posts.some(p => p.slug === values[1])) throw new Error('duplicate key value');
    const row = { id: nextPostId++, title: values[0], slug: values[1], content: values[2], excerpt: values[3], locked: values[4],
      groups: JSON.parse(values[5]), public_title: values[6], hint: values[7], ciphertext: values[8], pad: values[9],
      published_at: '2026-12-08T10:00:00.000Z', updated_at: null };
    posts.push(row);
    return [{ id: row.id, title: row.title, slug: row.slug, published_at: row.published_at, locked: row.locked }];
  }
  if (/UPDATE posts SET/.test(query)) {
    const row = posts.find(p => p.slug === values[9]);
    if (!row) return [];
    Object.assign(row, { title: values[0], content: values[1], excerpt: values[2], locked: values[3], groups: JSON.parse(values[4]),
      public_title: values[5], hint: values[6], ciphertext: values[7], pad: values[8], updated_at: '2026-12-08T11:00:00.000Z' });
    return [{ id: row.id, title: row.title, slug: row.slug, excerpt: row.excerpt, published_at: row.published_at, updated_at: row.updated_at, locked: row.locked }];
  }
  if (/SELECT \* FROM posts WHERE slug/.test(query)) return posts.filter(p => p.slug === values[0]).map(p => ({ ...p }));
  if (/FROM posts\s+ORDER BY/.test(query)) return posts.map(p => ({ ...p }));
  if (/DELETE FROM posts/.test(query)) { posts = posts.filter(p => p.slug !== values[0]); return []; }
  return [];
};

const postsApi = (await import('../api/posts/index.js')).default;
const postApi = (await import('../api/posts/[slug].js')).default;
const sessionApi = (await import('../api/session.js')).default;
const usersApi = (await import('../api/admin-users/index.js')).default;
const passwordApi = (await import('../api/change-password.js')).default;

function response() {
  return { headers: {}, code: 200, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
    json(v) { this.body = v; return this; }, send(v) { this.body = v; return this; } };
}
function request(method, { as, body, query = {} } = {}) {
  const headers = { origin: 'https://www.basanta.cc', 'content-type': 'application/json' };
  if (as) { const a = accounts.get(as); headers.cookie = `session=${signSession({ id: a.id, user: a.username, authVersion: 1 })}`; }
  return { method, body, query, headers };
}
async function call(handler, method, options) { const res = response(); await handler(request(method, options), res); return res; }

const REAL_TITLE = 'An overdue update about the summer';
const REAL_EXCERPT = 'Personal excerpt that must stay private';
const REAL_BODY = 'First paragraph with a secret detail.\n\n**Bold** line, a [link](https://example.com/), and Unicode: café, 日本語, 👋🏽, é.\n';
const SECRETS = [REAL_TITLE, REAL_EXCERPT, 'secret detail', 'café'];
function assertNoLeak(value, label) {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of SECRETS) assert.equal(json.includes(secret), false, `${label} leaked "${secret}"`);
  assert.equal(/"pad"/.test(json), false, `${label} leaked the pad`);
}

test('locked posts', async t => {
  let firstPad;
  await t.test('a super admin creates a locked post; the server encrypts it with a one-time pad', async () => {
    const res = await call(postsApi, 'POST', { as: 1, body: { title: REAL_TITLE, slug: 'post-7f3a', excerpt: REAL_EXCERPT, content: REAL_BODY,
      locked: true, groups: [1], publicTitle: 'Transmission 01' } });
    assert.equal(res.code, 201);
    const row = posts[0];
    assert.equal(row.hint, 'Hints: "Pad" "Time" "One"');
    assert.match(row.ciphertext, /^[A-P]+$/);
    const bytes = bytesFromLetters(row.ciphertext);
    assert.equal(bytes.length % PAD_BLOCK, 0);
    assert.equal(Buffer.from(row.pad, 'base64').length, bytes.length);
    assert.equal(decryptContent(row.ciphertext, row.pad), REAL_BODY, 'ciphertext XOR pad restores the exact text');
    firstPad = row.pad;
  });

  await t.test('signed-out visitors see only the public face in the list and the post', async () => {
    const list = await call(postsApi, 'GET');
    assert.deepEqual(Object.keys(list.body[0]).sort(), ['excerpt', 'id', 'published_at', 'slug', 'title']);
    assert.equal(list.body[0].title, 'Transmission 01');
    assert.equal(list.body[0].excerpt, null);
    assertNoLeak(list.body, 'public list');
    const post = await call(postApi, 'GET', { query: { slug: 'post-7f3a' } });
    assert.equal(post.code, 200);
    assert.deepEqual(Object.keys(post.body).sort(), ['ciphertext', 'hint', 'published_at', 'slug', 'title', 'updated_at']);
    assert.equal(post.body.ciphertext, posts[0].ciphertext);
    assertNoLeak(post.body, 'public post');
    assert.match(post.headers['Cache-Control'], /no-store/);
  });

  await t.test('accounts without a matching group, and disabled accounts, get the public face', async () => {
    for (const as of [4, 5, 6]) {
      assertNoLeak((await call(postsApi, 'GET', { as })).body, `list as ${as}`);
      const post = await call(postApi, 'GET', { as, query: { slug: 'post-7f3a' } });
      assert.equal(post.body.content, undefined);
      assertNoLeak(post.body, `post as ${as}`);
    }
  });

  await t.test('members of an allowed group read the real post, without the pad or editor fields', async () => {
    const list = await call(postsApi, 'GET', { as: 3 });
    assert.equal(list.body[0].title, REAL_TITLE);
    assert.equal(list.body[0].excerpt, REAL_EXCERPT);
    const post = await call(postApi, 'GET', { as: 3, query: { slug: 'post-7f3a' } });
    assert.equal(post.body.content, REAL_BODY);
    assert.equal(post.body.title, REAL_TITLE);
    for (const key of ['pad', 'groups', 'locked', 'ciphertext', 'has_pad']) assert.equal(key in post.body, false, key);
  });

  await t.test('only blog editors can download the pad or the Markdown', async () => {
    for (const format of ['pad', 'markdown']) {
      assert.equal((await call(postApi, 'GET', { query: { slug: 'post-7f3a', format } })).code, 401);
      assert.equal((await call(postApi, 'GET', { as: 3, query: { slug: 'post-7f3a', format } })).code, 403);
    }
    const pad = await call(postApi, 'GET', { as: 2, query: { slug: 'post-7f3a', format: 'pad' } });
    assert.equal(pad.code, 200);
    assert.ok(pad.body.includes(firstPad));
    const editor = await call(postApi, 'GET', { as: 2, query: { slug: 'post-7f3a' } });
    assert.equal(editor.body.locked, true);
    assert.deepEqual(editor.body.groups, [1]);
    assert.equal(editor.body.public_title, 'Transmission 01');
    assert.equal('pad' in editor.body, false);
  });

  await t.test('every save generates a new pad, and the round trip stays exact', async () => {
    const edited = REAL_BODY + 'Added line.\n';
    const res = await call(postApi, 'PUT', { as: 1, query: { slug: 'post-7f3a' }, body: { content: edited } });
    assert.equal(res.code, 200);
    assert.notEqual(posts[0].pad, firstPad);
    assert.equal(decryptContent(posts[0].ciphertext, posts[0].pad), edited);
    const before = posts[0].pad;
    await call(postApi, 'PUT', { as: 1, query: { slug: 'post-7f3a' }, body: { title: REAL_TITLE } });
    assert.notEqual(posts[0].pad, before, 'even a title-only save replaces the pad');
    assert.equal(posts[0].locked, true, 'omitting lock fields keeps the post locked');
    assert.deepEqual(posts[0].groups, [1]);
  });

  await t.test('long and multi-block posts round-trip exactly', async () => {
    const long = ('Line with ünïcödé and 🙂 ' + 'x'.repeat(97) + '\n').repeat(40);
    await call(postApi, 'PUT', { as: 1, query: { slug: 'post-7f3a' }, body: { content: long } });
    assert.equal(bytesFromLetters(posts[0].ciphertext).length, Math.ceil(Buffer.byteLength(long) / PAD_BLOCK) * PAD_BLOCK);
    assert.equal(decryptContent(posts[0].ciphertext, posts[0].pad), long);
    await call(postApi, 'PUT', { as: 1, query: { slug: 'post-7f3a' }, body: { content: REAL_BODY } });
  });

  await t.test('lock settings are validated', async () => {
    const base = { title: 'T', slug: 'post-aaaa', content: 'x', locked: true, publicTitle: 'P' };
    assert.equal((await call(postsApi, 'POST', { as: 1, body: { ...base, groups: [] } })).code, 400);
    assert.equal((await call(postsApi, 'POST', { as: 1, body: { ...base, groups: [9] } })).code, 400);
    assert.equal((await call(postsApi, 'POST', { as: 1, body: { ...base, groups: [1], publicTitle: '' } })).code, 400);
    assert.equal((await call(postsApi, 'POST', { as: 1, body: { ...base, groups: [1], locked: 'yes' } })).code, 400);
    assert.equal((await call(postsApi, 'POST', { as: 3, body: { ...base, groups: [1] } })).code, 403, 'friends cannot write posts');
  });

  await t.test('unlocking clears the ciphertext and pad and makes the post public', async () => {
    await call(postApi, 'PUT', { as: 1, query: { slug: 'post-7f3a' }, body: { locked: false } });
    assert.equal(posts[0].ciphertext, null);
    assert.equal(posts[0].pad, null);
    const post = await call(postApi, 'GET', { query: { slug: 'post-7f3a' } });
    assert.equal(post.body.content, REAL_BODY);
    await call(postApi, 'PUT', { as: 1, query: { slug: 'post-7f3a' }, body: { locked: true, groups: [1], publicTitle: 'Transmission 01' } });
  });

  await t.test('ordinary posts are unchanged', async () => {
    await call(postsApi, 'POST', { as: 2, body: { title: 'Public post', slug: 'public-post', content: 'Hello', excerpt: 'Hi' } });
    const list = await call(postsApi, 'GET');
    const item = list.body.find(p => p.slug === 'public-post');
    assert.deepEqual(item, { id: item.id, title: 'Public post', slug: 'public-post', excerpt: 'Hi', published_at: item.published_at });
  });
});

test('close-friend groups and friend accounts', async t => {
  await t.test('group permissions are normalised and identify friend-only accounts', () => {
    assert.deepEqual(normalizePermissions(['blog', 'group:3', 'group:0', 'group:x', 'group:1000', 7, 'group:3']), ['blog', 'group:3']);
    assert.deepEqual(groupIds(['group:2', 'tether', 'group:10']), [2, 10]);
    assert.equal(isFriendOnly({ role: 'admin', permissions: ['group:1'] }), true);
    assert.equal(isFriendOnly({ role: 'admin', permissions: ['tether', 'group:1'] }), false);
    assert.equal(isFriendOnly({ role: 'super', permissions: [] }), false);
  });

  await t.test('friend accounts are flagged, kept out of presence, and denied admin APIs', async () => {
    const session = await call(sessionApi, 'GET', { as: 3 });
    assert.equal(session.body.friendOnly, true);
    assert.equal((await call(sessionApi, 'GET', { as: 2 })).body.friendOnly, false);
    assert.equal((await call(sessionApi, 'POST', { as: 3 })).code, 403);
    assert.equal((await call(sessionApi, 'POST', { as: 2 })).code, 200);
    assert.ok(queries.some(q => /FROM admin_users users/.test(q) && /\?\| array\['blog', 'projects', 'tether'\]/.test(q)), 'presence list excludes friend accounts');
    assert.equal((await call(usersApi, 'GET', { as: 3 })).code, 403);
    assert.equal((await call(postsApi, 'GET', { as: 3, query: { groups: '1' } })).code, 403);
  });

  await t.test('super admins create groups and accounts that use them', async () => {
    const created = await call(usersApi, 'POST', { as: 1, body: { op: 'add-group', label: 'cousins' } });
    assert.equal(created.code, 201);
    assert.deepEqual(created.body.at(-1), { id: 3, label: 'cousins' });
    assert.equal((await call(usersApi, 'POST', { as: 2, body: { op: 'add-group' } })).code, 403);
    const friend = await call(usersApi, 'POST', { as: 1, body: { username: 'newfriend', password: 'long-enough-password', role: 'admin', permissions: ['group:3'] } });
    assert.equal(friend.code, 201);
    const unknown = await call(usersApi, 'POST', { as: 1, body: { username: 'other', password: 'long-enough-password', role: 'admin', permissions: ['group:42'] } });
    assert.equal(unknown.code, 400);
    const groupsForEditor = await call(postsApi, 'GET', { as: 2, query: { groups: '1' } });
    assert.equal(groupsForEditor.body.length, 3);
  });

  await t.test('friend accounts can change their own password', async () => {
    accounts.get(3).password_hash = await hashPasswordAsync('current-password-1');
    const wrong = await call(passwordApi, 'POST', { as: 3, body: { currentPassword: 'nope', newPassword: 'another-password-2' } });
    assert.equal(wrong.code, 401);
    const ok = await call(passwordApi, 'POST', { as: 3, body: { currentPassword: 'current-password-1', newPassword: 'another-password-2' } });
    assert.equal(ok.code, 200);
  });
});
