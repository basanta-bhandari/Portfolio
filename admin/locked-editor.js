// Lock controls for the blog editor: groups, public title, hint line, and the saved ciphertext preview.
(() => {
  const DEFAULT_HINT = 'Hints: "Pad" "Time" "One"';
  const $ = id => document.getElementById(id);
  const locked = $('postLocked');
  const options = $('lockOptions');
  const groupsBox = $('postGroups');
  const publicTitle = $('publicTitle');
  const hint = $('postHint');
  const preview = $('lockPreview');
  const slug = $('slug');
  let groups = [];
  let checked = new Set();

  const groupName = group => 'Group ' + group.id + (group.label ? ' (' + group.label + ')' : '');

  function renderGroups() {
    if (!groups.length) {
      const empty = document.createElement('span');
      empty.className = 'hint';
      empty.textContent = 'No close-friend groups yet. Create one in Admin users.';
      groupsBox.replaceChildren(empty);
      return;
    }
    groupsBox.replaceChildren(...groups.map(group => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.name = 'postGroup';
      box.value = String(group.id);
      box.checked = checked.has(group.id);
      box.addEventListener('change', () => {
        if (box.checked) checked.add(group.id); else checked.delete(group.id);
      });
      label.append(box, ' ' + groupName(group));
      return label;
    }));
  }

  async function loadGroups() {
    try {
      const response = await fetch('/api/posts?groups=1', { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (!response.ok) return;
      const data = await response.json();
      if (Array.isArray(data)) { groups = data; renderGroups(); }
    } catch { /* The editor still works; groups show as numbers. */ }
  }

  function neutralSlug() {
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    return 'post-' + [...bytes].map(byte => (byte % 36).toString(36)).join('');
  }

  function showOptions() {
    options.hidden = !locked.checked;
    if (locked.checked && !hint.value) hint.value = DEFAULT_HINT;
  }

  locked.addEventListener('change', () => {
    showOptions();
    // A new locked post gets a neutral public slug; an existing post keeps its slug.
    if (locked.checked && !slug.readOnly) slug.value = neutralSlug();
  });

  function friendLink(postSlug) {
    return location.origin + '/login/?next=' + encodeURIComponent('/blog/post.html?slug=' + postSlug);
  }

  function showPreview(post) {
    if (!post.locked || !post.ciphertext) { preview.hidden = true; return; }
    const letters = post.ciphertext.replace(/\s+/g, '');
    const sample = letters.slice(0, 300).match(/.{1,5}/g).join(' ');
    $('cipherSample').textContent = sample + (letters.length > 300 ? ' ... (' + letters.length.toLocaleString() + ' letters)' : '');
    $('friendLink').textContent = friendLink(post.slug);
    $('downloadPad').href = '/api/posts/' + encodeURIComponent(post.slug) + '?format=pad';
    $('lockPreviewStatus').textContent = '';
    preview.hidden = false;
  }

  $('copyFriendLink').addEventListener('click', async () => {
    const status = $('lockPreviewStatus');
    try {
      await navigator.clipboard.writeText($('friendLink').textContent);
      status.textContent = 'Copied.';
    } catch {
      status.textContent = 'Copy failed. Select the link and copy it manually.';
    }
  });

  window.addEventListener('friend-groups-changed', event => {
    if (Array.isArray(event.detail)) { groups = event.detail; renderGroups(); }
  });

  window.lockedEditor = {
    isLocked: () => locked.checked,
    collect() {
      if (!locked.checked) return { locked: false };
      return { locked: true, groups: [...checked].sort((a, b) => a - b), publicTitle: publicTitle.value.trim(), hint: hint.value.trim() };
    },
    fill(post) {
      locked.checked = post.locked === true;
      checked = new Set((post.groups || []).map(Number));
      publicTitle.value = post.public_title || '';
      hint.value = post.locked ? (post.hint || DEFAULT_HINT) : '';
      renderGroups();
      showOptions();
      showPreview(post);
    },
    reset() {
      locked.checked = false;
      checked = new Set();
      publicTitle.value = '';
      hint.value = '';
      renderGroups();
      showOptions();
      preview.hidden = true;
    },
    groupSummary(ids) {
      const names = (ids || []).map(id => groups.find(group => group.id === Number(id))).map((group, index) => group ? groupName(group) : 'Group ' + ids[index]);
      return 'locked' + (names.length ? ' · ' + names.join(', ') : '');
    }
  };

  loadGroups();
})();
