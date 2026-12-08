import { sql } from './db.js';
import { ensureSiteSettingsTable } from './site-settings.js';
import { InputError } from './security.js';

const MAX_GROUPS = 50;

export function normalizeFriendGroups(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : [])
    .map(group => ({ id: Number(group?.id), label: typeof group?.label === 'string' ? group.label.trim().slice(0, 40) : '' }))
    .filter(group => Number.isInteger(group.id) && group.id >= 1 && group.id <= 999 && !seen.has(group.id) && seen.add(group.id))
    .sort((a, b) => a.id - b.id);
}

export async function getFriendGroups() {
  await ensureSiteSettingsTable();
  const rows = await sql`SELECT value FROM site_settings WHERE key = 'friend_groups' LIMIT 1`;
  return normalizeFriendGroups(rows[0]?.value);
}

async function saveFriendGroups(groups) {
  const value = normalizeFriendGroups(groups);
  await sql`
    INSERT INTO site_settings (key, value, updated_at)
    VALUES ('friend_groups', ${JSON.stringify(value)}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  `;
  return value;
}

function cleanLabel(label) {
  if (label == null) return '';
  if (typeof label !== 'string' || label.length > 40 || label.includes('\0')) throw new InputError('Group label must be at most 40 characters');
  return label.trim();
}

export async function addFriendGroup(label) {
  const groups = await getFriendGroups();
  if (groups.length >= MAX_GROUPS) throw new InputError(`Use at most ${MAX_GROUPS} groups`);
  const id = groups.reduce((max, group) => Math.max(max, group.id), 0) + 1;
  return saveFriendGroups([...groups, { id, label: cleanLabel(label) }]);
}

export async function labelFriendGroup(id, label) {
  const groups = await getFriendGroups();
  const target = groups.find(group => group.id === Number(id));
  if (!target) throw new InputError('Unknown group', 404);
  target.label = cleanLabel(label);
  return saveFriendGroups(groups);
}

export async function assertGroupsExist(ids) {
  if (!ids.length) return;
  const known = new Set((await getFriendGroups()).map(group => group.id));
  if (ids.some(id => !known.has(Number(id)))) throw new InputError('Choose only existing close-friend groups');
}
