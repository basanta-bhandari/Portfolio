import { sql } from '../../lib/db.js';
import { hasPermission } from '../../lib/auth.js';
import { authenticateRequest } from '../../lib/admin-users.js';
import { postInput, secureApi } from '../../lib/security.js';
import { assertGroupsExist, getFriendGroups } from '../../lib/friend-groups.js';
import { encryptContent, ensurePostColumns, listItem, lockInput } from '../../lib/locked-posts.js';

async function handler(req, res) {
  if (req.method === 'GET') {
    const session = await authenticateRequest(req);
    if (req.query?.groups === '1') {
      if (!session) return res.status(401).json({ error: 'Unauthorized' });
      if (!hasPermission(session, 'blog')) return res.status(403).json({ error: 'Blog access required' });
      return res.status(200).json(await getFriendGroups());
    }
    await ensurePostColumns();
    const rows = await sql`
      SELECT id, title, slug, excerpt, published_at, locked, groups, public_title
      FROM posts
      ORDER BY published_at DESC
    `;
    return res.status(200).json(rows.map(row => listItem(row, session)));
  }

  if (req.method === 'POST') {
    const session = await authenticateRequest(req);
    if (!session) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasPermission(session, 'blog')) return res.status(403).json({ error: 'Blog access required' });

    const { title, slug, content, excerpt } = postInput(req.body || {});
    const lock = lockInput(req.body || {});
    await assertGroupsExist(lock.groups);
    await ensurePostColumns();
    const cipher = lock.locked ? encryptContent(content) : { ciphertext: null, pad: null };

    try {
      const rows = await sql`
        INSERT INTO posts (title, slug, content, excerpt, locked, groups, public_title, hint, ciphertext, pad)
        VALUES (${title}, ${slug}, ${content}, ${excerpt || null}, ${lock.locked}, ${JSON.stringify(lock.groups)}::jsonb,
                ${lock.publicTitle}, ${lock.hint}, ${cipher.ciphertext}, ${cipher.pad})
        RETURNING id, title, slug, published_at, locked
      `;
      return res.status(201).json(rows[0]);
    } catch (err) {
      if (String(err.message).includes('duplicate key')) {
        return res.status(409).json({ error: 'A post with that slug already exists' });
      }
      return res.status(500).json({ error: 'Failed to create post' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  res.status(405).json({ error: 'Method not allowed' });
}
export default secureApi(handler);
