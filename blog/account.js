// "Signed in as X" line for close-friend accounts on the blog pages.
const bar = document.getElementById('readerBar');

function button(label) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'reader-link';
  el.textContent = label;
  return el;
}

function field(id, label, autocomplete) {
  const wrap = document.createElement('div');
  wrap.className = 'reader-field';
  const text = document.createElement('label');
  text.htmlFor = id;
  text.textContent = label;
  const input = document.createElement('input');
  input.type = 'password';
  input.id = id;
  input.required = true;
  input.autocomplete = autocomplete;
  if (id !== 'readerCurrentPassword') input.minLength = 10;
  wrap.append(text, input);
  return [wrap, input];
}

async function post(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed. Please try again.');
  return data;
}

function passwordForm(username) {
  const form = document.createElement('form');
  form.className = 'reader-password';
  form.hidden = true;
  // Lets password managers attach the new password to the right account.
  const user = document.createElement('input');
  user.type = 'text';
  user.name = 'username';
  user.autocomplete = 'username';
  user.value = username;
  user.hidden = true;
  form.append(user);
  const [currentWrap, current] = field('readerCurrentPassword', 'Current password', 'current-password');
  const [nextWrap, next] = field('readerNewPassword', 'New password (10+ characters)', 'new-password');
  const [confirmWrap, confirm] = field('readerConfirmPassword', 'Confirm new password', 'new-password');
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'reader-submit';
  submit.textContent = 'Change password';
  const message = document.createElement('p');
  message.className = 'reader-message';
  message.setAttribute('aria-live', 'polite');
  form.append(currentWrap, nextWrap, confirmWrap, submit, message);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (next.value !== confirm.value) { message.textContent = 'The new passwords do not match.'; return; }
    submit.disabled = true;
    try {
      await post('/api/change-password', { currentPassword: current.value, newPassword: next.value });
      message.textContent = 'Password changed. Sign in again with the new password.';
      setTimeout(() => window.location.replace('/login/?next=' + encodeURIComponent(location.pathname + location.search)), 900);
    } catch (error) {
      message.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}

async function init() {
  if (!bar) return;
  let session;
  try {
    const response = await fetch('/api/session', { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(15000) });
    session = response.ok ? await response.json() : null;
  } catch { return; }
  if (!session?.loggedIn || !session.friendOnly) return;

  const line = document.createElement('p');
  line.className = 'reader-line';
  const who = document.createElement('span');
  who.textContent = 'signed in as ' + session.username;
  const change = button('change password');
  const signOut = button('sign out');
  line.append(who, ' · ', change, ' · ', signOut);
  const form = passwordForm(session.username);
  change.addEventListener('click', () => { form.hidden = !form.hidden; if (!form.hidden) form.querySelector('input[type="password"]').focus(); });
  signOut.addEventListener('click', async () => {
    signOut.disabled = true;
    try { await post('/api/logout', {}); } catch { /* The cookie is cleared even when revocation fails. */ }
    window.location.reload();
  });
  bar.replaceChildren(line, form);
  bar.hidden = false;
}

init();
