import crypto from 'node:crypto';
import { sql } from './db.js';
import { groupIds, hasPermission } from './auth.js';
import { InputError, text } from './security.js';

export const DEFAULT_HINT = 'Hints: "Pad" "Time" "One"';
// Ciphertext length is rounded up to this many bytes so it reveals only an approximate post length.
export const PAD_BLOCK = 512;
const LETTERS = 'ABCDEFGHIJKLMNOP';

let ready;
export async function ensurePostColumns() {
  if (!ready) ready = (async () => {
    await sql`ALTER TABLE posts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`;
    await sql`ALTER TABLE posts ADD COLUMN IF NOT EXISTS locked BOOLEAN NOT NULL DEFAULT false`;
    await sql`ALTER TABLE posts ADD COLUMN IF NOT EXISTS groups JSONB NOT NULL DEFAULT '[]'::jsonb`;
    await sql`ALTER TABLE posts ADD COLUMN IF NOT EXISTS public_title TEXT`;
    await sql`ALTER TABLE posts ADD COLUMN IF NOT EXISTS hint TEXT`;
    await sql`ALTER TABLE posts ADD COLUMN IF NOT EXISTS ciphertext TEXT`;
    await sql`ALTER TABLE posts ADD COLUMN IF NOT EXISTS pad TEXT`;
  })().catch(error => { ready = null; throw error; });
  await ready;
}

export function paddedLength(byteLength) {
  return Math.max(PAD_BLOCK, Math.ceil(byteLength / PAD_BLOCK) * PAD_BLOCK);
}

export function lettersFromBytes(bytes) {
  let out = '';
  for (const byte of bytes) out += LETTERS[byte >> 4] + LETTERS[byte & 15];
  return out;
}

export function bytesFromLetters(letters) {
  const clean = String(letters).replace(/\s+/g, '');
  if (!/^[A-P]*$/.test(clean) || clean.length % 2) throw new TypeError('Invalid ciphertext');
  const bytes = Buffer.alloc(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (LETTERS.indexOf(clean[2 * i]) << 4) | LETTERS.indexOf(clean[2 * i + 1]);
  return bytes;
}

// One-time pad: a fresh random pad as long as the (zero-padded) UTF-8 message, XORed byte by byte.
// Called on every save, so a pad is never used for two different ciphertexts.
export function encryptContent(content) {
  const message = Buffer.alloc(paddedLength(Buffer.byteLength(content, 'utf8')));
  message.write(content, 'utf8');
  const pad = crypto.randomBytes(message.length);
  const cipher = Buffer.alloc(message.length);
  for (let i = 0; i < message.length; i++) cipher[i] = message[i] ^ pad[i];
  return { ciphertext: lettersFromBytes(cipher), pad: pad.toString('base64') };
}

export function decryptContent(ciphertext, padBase64) {
  const cipher = bytesFromLetters(ciphertext), pad = Buffer.from(padBase64, 'base64');
  if (cipher.length !== pad.length) throw new TypeError('Pad length does not match');
  const message = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i++) message[i] = cipher[i] ^ pad[i];
  const end = message.indexOf(0);
  return message.subarray(0, end === -1 ? message.length : end).toString('utf8');
}

function asArray(value) {
  try { return Array.isArray(value) ? value : JSON.parse(value || '[]'); } catch { return []; }
}

export function postGroups(post) {
  return asArray(post?.groups).map(Number).filter(id => Number.isInteger(id) && id > 0);
}

export function canEditPosts(session) {
  return Boolean(session) && hasPermission(session, 'blog');
}

export function canReadPost(session, post) {
  if (!post?.locked) return true;
  if (!session) return false;
  if (canEditPosts(session)) return true;
  const mine = new Set(groupIds(session.permissions));
  return postGroups(post).some(id => mine.has(id));
}

// What the public (or an account without a matching group) receives in the blog list.
export function listItem(row, session) {
  if (canReadPost(session, row)) {
    const item = { id: row.id, title: row.title, slug: row.slug, excerpt: row.excerpt, published_at: row.published_at };
    if (canEditPosts(session)) Object.assign(item, { locked: row.locked === true, groups: postGroups(row) });
    return item;
  }
  return { id: row.id, title: row.public_title || 'Untitled', slug: row.slug, excerpt: null, published_at: row.published_at };
}

// A single post. Locked posts without access get only the public face and the ciphertext.
export function postView(row, session) {
  if (!canReadPost(session, row)) {
    return {
      slug: row.slug,
      title: row.public_title || 'Untitled',
      published_at: row.published_at,
      updated_at: row.updated_at || null,
      ciphertext: row.ciphertext || '',
      hint: row.hint || DEFAULT_HINT
    };
  }
  const view = {
    id: row.id, title: row.title, slug: row.slug, excerpt: row.excerpt, content: row.content,
    published_at: row.published_at, updated_at: row.updated_at || null
  };
  if (canEditPosts(session)) {
    Object.assign(view, {
      locked: row.locked === true, groups: postGroups(row), public_title: row.public_title || '',
      hint: row.hint || DEFAULT_HINT, ciphertext: row.ciphertext || '', has_pad: Boolean(row.pad)
    });
  }
  return view;
}

export function lockInput(body, existing = null) {
  const locked = body.locked === undefined ? existing?.locked === true : body.locked;
  if (typeof locked !== 'boolean') throw new InputError('locked must be a boolean');
  if (!locked) return { locked: false, groups: [], publicTitle: null, hint: null };
  const rawGroups = body.groups === undefined ? postGroups(existing) : body.groups;
  if (!Array.isArray(rawGroups) || rawGroups.length > 50) throw new InputError('Invalid groups');
  const groups = [...new Set(rawGroups.map(Number))];
  if (!groups.length || groups.some(id => !Number.isInteger(id) || id < 1 || id > 999)) {
    throw new InputError('Choose at least one close-friend group for a locked post');
  }
  const publicTitle = text(body.publicTitle === undefined ? existing?.public_title : body.publicTitle, 'Public title', { max: 200 });
  const rawHint = body.hint === undefined ? existing?.hint : body.hint;
  const hint = rawHint == null || rawHint === '' ? DEFAULT_HINT : text(rawHint, 'Hint line', { max: 200 });
  return { locked, groups: groups.sort((a, b) => a - b), publicTitle, hint };
}
