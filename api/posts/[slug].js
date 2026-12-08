import { sql } from '../../lib/db.js';
import { hasPermission } from '../../lib/auth.js';
import { authenticateRequest } from '../../lib/admin-users.js';
import { InputError, postInput, secureApi } from '../../lib/security.js';
import { assertGroupsExist } from '../../lib/friend-groups.js';
import { encryptContent, ensurePostColumns, lockInput, postView } from '../../lib/locked-posts.js';

async function handler(req, res) {
  const { slug } = req.query;
  if (typeof slug !== 'string' || !slug || slug.length > 200) throw new InputError('Invalid post slug');

  if (req.method === 'GET') {
    await ensurePostColumns();
    const rows = await sql`SELECT * FROM posts WHERE slug = ${slug}`;
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    const session = await authenticateRequest(req);

    if (req.query.format === 'markdown' || req.query.format === 'pad') {
      if (!session) return res.status(401).json({ error: 'Unauthorized' });
      if (!hasPermission(session, 'blog')) return res.status(403).json({ error: 'Blog access required' });

      const post = rows[0];
      if (req.query.format === 'pad') {
        if (!post.locked || !post.pad) return res.status(404).json({ error: 'This post has no pad' });
        const filename = `${post.slug}.pad.txt`.replace(/[^a-z0-9._-]/gi, '-');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        return res.status(200).send(`One-time pad for ${post.slug} (base64, ${Buffer.from(post.pad, 'base64').length} bytes)\n${post.pad}\n`);
      }
      const filename = `${post.slug}.md`.replace(/[^a-z0-9._-]/gi, '-');
      const frontmatter = [
        '---',
        `title: ${JSON.stringify(post.title)}`,
        `slug: ${post.slug}`,
        `published_at: ${new Date(post.published_at).toISOString()}`,
        post.updated_at ? `updated_at: ${new Date(post.updated_at).toISOString()}` : null,
        post.excerpt ? `excerpt: ${JSON.stringify(post.excerpt)}` : null,
        post.locked ? `public_title: ${JSON.stringify(post.public_title || '')}` : null,
        post.locked ? `groups: ${JSON.stringify(post.groups || [])}` : null,
        '---',
        ''
      ].filter(Boolean).join('\n');
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.status(200).send(`${frontmatter}\n${post.content}\n`);
    }

    return res.status(200).json(postView(rows[0], session));
  }

  // Everything below this line requires a logged-in session.
  const session = await authenticateRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });
  if (!hasPermission(session, 'blog')) return res.status(403).json({ error: 'Blog access required' });

  if (req.method === 'DELETE') {
    await sql`DELETE FROM posts WHERE slug = ${slug}`;
    return res.status(200).json({ ok: true });
  }

  if (req.method === 'PUT') {
    await ensurePostColumns();
    const existing = (await sql`SELECT * FROM posts WHERE slug = ${slug}`)[0];
    if (!existing) return res.status(404).json({ error: 'Not found' });
    const changes = postInput(req.body || {}, true);
    const title = changes.title ?? existing.title;
    const content = changes.content ?? existing.content;
    const excerpt = changes.excerpt ?? existing.excerpt;
    const lock = lockInput(req.body || {}, existing);
    await assertGroupsExist(lock.groups);
    // A new pad on every save of a locked post: re-using one would let anyone holding both
    // public versions cancel it out.
    const cipher = lock.locked ? encryptContent(content) : { ciphertext: null, pad: null };
    const rows = await sql`
      UPDATE posts SET
        title = ${title},
        content = ${content},
        excerpt = ${excerpt || null},
        locked = ${lock.locked},
        groups = ${JSON.stringify(lock.groups)}::jsonb,
        public_title = ${lock.publicTitle},
        hint = ${lock.hint},
        ciphertext = ${cipher.ciphertext},
        pad = ${cipher.pad},
        updated_at = now()
      WHERE slug = ${slug}
      RETURNING id, title, slug, excerpt, published_at, updated_at, locked
    `;
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    return res.status(200).json(rows[0]);
  }

  res.setHeader('Allow', 'GET, PUT, DELETE');
  res.status(405).json({ error: 'Method not allowed' });
}
export default secureApi(handler);
