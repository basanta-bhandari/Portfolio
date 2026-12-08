// Public face of a locked post: the one-time-pad ciphertext and one readable line.
export function isLockedView(post) {
  return post && typeof post.content !== 'string' && typeof post.ciphertext === 'string';
}

export function groupLetters(letters) {
  return String(letters).replace(/\s+/g, '').match(/.{1,5}/g)?.join(' ') || '';
}

export function renderLockedPost(post, container) {
  const block = document.createElement('p');
  block.className = 'cipher-block';
  block.textContent = groupLetters(post.ciphertext);
  const hint = document.createElement('p');
  hint.className = 'cipher-hint';
  hint.textContent = post.hint;
  container.replaceChildren(block, hint);
}
