export const postTypes = {
  all: ['All', '', 'list'],
  funding: ['Funding', 'Funding', 'coins'],
  signaling: ['Signaling', 'Signaling', 'chart-column'],
  decisions: ['Decisions', 'Decision', 'square-check'],
  disputes: ['Disputes', 'Dispute', 'flag'],
  discussions: ['Discussions', 'Discussion', 'message-square'],
};

export const icon = name => `<svg class="icon" aria-hidden="true"><use href="#lucide-${name}"></use></svg>`;


export function identicon(address) {
  let hash = 2166136261;
  for (const letter of String(address).toLowerCase()) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  const color = ['blue', 'green', 'violet', 'amber', 'rose'][(hash >>> 16) % 5];
  let cells = '';
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      if ((hash >>> (y * 3 + Math.min(x, 4 - x))) & 1) cells += `<rect x="${x + 1}" y="${y + 1}" width="1" height="1"/>`;
    }
  }
  return `<svg class="identicon t-${color}" viewBox="0 0 7 7" aria-hidden="true">${cells}</svg>`;
}

export function username({author, authorName, walletAddress, verified}, actor, e, {link = false, you = true} = {}) {
  const address = String(walletAddress || author || '');
  if (!address || address === 'Protocol') return '<span class="username">Author unavailable</span>';
  const wallet = /^0x[0-9a-f]{40}$/i.test(address);
  const name = authorName || (wallet ? `${address.slice(0,6)}…${address.slice(-4)}` : address);
  const me = you && (actor || '').toLowerCase() === address.toLowerCase();
  const label = link && wallet ? `<a href="#/u/${address}">${e(name)}</a>` : `<b>${e(name)}</b>`;
  return `<span class="username">${identicon(address)}${label}${verified ? `<span class="verified t-green" title="Verified" role="img" aria-label="Verified">${icon('badge-check')}</span>` : ''}${me ? '<small>you</small>' : ''}</span>`;
}

export function postAuthor(post, actor, e, options) {
  const pending = /^0x[0-9a-f]{40}$/i.test(post.author) && !post.verified && !post.agent
    ? `<span data-forum-author="${e(post.author)}"></span>` : '';
  return username(post, actor, e, options) + pending;
}

export function relativeTime(timestamp, fallback = '', now = Date.now()) {
  if (!timestamp || !Number.isFinite(Number(timestamp))) return fallback;
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return 'Just now';
  const [size, label] = seconds < 3600 ? [60, 'minute'] : seconds < 86400 ? [3600, 'hour'] : [86400, 'day'];
  const count = Math.floor(seconds / size);
  return `${count} ${label}${count === 1 ? '' : 's'} ago`;
}

export function feedHref(type = 'all', sort = 'active', page = 1) {
  const query = new URLSearchParams();
  if (type !== 'all') query.set('type', type);
  if (sort === 'new') query.set('sort', sort);
  if (page > 1) query.set('page', page);
  return '#/forum' + (query.size ? '?' + query : '');
}

export function feedOptions(hash) {
  const [path, query] = hash.split('?');
  const params = new URLSearchParams(query);
  const type = params.get('type');
  const page = Number(params.get('page') || /^#\/forum\/page\/(\d+)$/.exec(path)?.[1] || 1);
  return {
    type: Object.hasOwn(postTypes, type) ? type : 'all',
    sort: params.get('sort') === 'new' ? 'new' : 'active',
    page: Number.isInteger(page) && page > 0 && page <= 999999 ? page : 1,
  };
}

export function initShell({e, loadPosts, actor, markAuthors}) {
  const controls = document.querySelector('#feed-controls');
  const newPost = document.querySelector('#new-post-link');
  const dialog = document.querySelector('#search-dialog');
  const search = document.querySelector('#post-search');
  const results = document.querySelector('#search-results');
  const trigger = document.querySelector('#global-search');
  const accountMenu = document.querySelector('#wallet-menu');
  const closeAccount = () => { accountMenu.open = false; accountMenu.querySelector('summary').focus(); };
  document.querySelector('.shell-close').onclick = closeAccount;
  document.querySelector('.shell-account-scrim').onclick = closeAccount;
  let type = 'all', sort = 'active', posts = [], loading = false, unavailable = false;
  const themeQuery = matchMedia('(prefers-color-scheme: dark)');
  const themeControls = [...document.querySelectorAll('[data-theme-choice]')];
  let theme = 'system';
  try { theme = localStorage.getItem('honey-theme') || 'system'; } catch {}
  if (!['light', 'dark', 'system'].includes(theme)) theme = 'system';
  const applyTheme = () => {
    document.documentElement.dataset.theme = theme === 'system' ? (themeQuery.matches ? 'dark' : 'light') : theme;
    themeControls.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme)));
  };
  themeControls.forEach(button => { button.onclick = () => {
    theme = button.dataset.themeChoice;
    try { localStorage.setItem('honey-theme', theme); } catch {}
    applyTheme();
  }; });
  themeQuery.addEventListener('change', applyTheme);
  applyTheme();

  function showResults() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) { results.innerHTML = ''; return; }
    if (loading || unavailable) {
      results.textContent = loading ? 'Searching…' : 'Posts could not be loaded. Close search and try again.';
      return;
    }
    const matches = posts.filter(post => !post.deleted && !post.moderation?.hidden &&
      terms.every(term => `${post.title} ${post.body || ''}`.toLowerCase().includes(term)));
    results.innerHTML = Object.entries(postTypes).slice(1).map(([key, [label]]) => {
      const group = matches.filter(post => post.type === key);
      return group.length ? `<section><h2>${label}</h2>${group.map(post => `<a href="${e(post.href)}"><span>${e(post.title)}</span>${postAuthor(post, actor(), e)}</a>`).join('')}</section>` : '';
    }).join('') || '<p>No matching posts</p>';
    void markAuthors(results);
  }

  async function openSearch() {
    if (dialog.open) return;
    accountMenu.open = false;
    dialog.showModal();
    search.focus();
    loading = true;
    unavailable = false;
    showResults();
    try { posts = await loadPosts(); }
    catch { unavailable = true; }
    finally { loading = false; showResults(); }
  }
  search.addEventListener('input', showResults);
  trigger.addEventListener('click', openSearch);
  dialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); dialog.close(); });
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); results.querySelector('a')?.click(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); results.querySelector('a')?.focus(); }
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    dialog.close();
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog || event.target.closest('a')) dialog.close();
  });
  document.addEventListener('keydown', event => {
    if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void openSearch(); }
    const menu = controls.querySelector('details[open]');
    if (event.key === 'Escape' && menu) { menu.open = false; menu.querySelector('summary').focus(); }
  });
  document.addEventListener('pointerdown', event => {
    const menu = controls.querySelector('details[open]');
    if (menu && !menu.contains(event.target)) menu.open = false;
  });
  controls.addEventListener('click', event => {
    if (event.target.closest('.shell-type-menu a')) controls.querySelector('details').open = false;
  });

  return hash => {
    const area = /^#\/wiki(?:\/|$)/.test(hash) ? 'wiki' : /^#\/(?:disputes|keepers)(?:[/?#]|$)/.test(hash) ? 'disputes'
      : /^#\/(?:forum|proposal|decisions|vote|case|decision-case|challenge|new-post)(?:[/?]|$)/.test(hash) ? 'forum' : '';
    const isFeed = /^#\/forum(?:\?|$|\/page\/)/.test(hash);
    if (isFeed) ({type, sort} = feedOptions(hash));
    document.body.classList.toggle('shell-feed-list', isFeed);
    controls.hidden = area !== 'forum';
    newPost.hidden = area !== 'forum';
    document.querySelectorAll('.shell-nav a:not(.shell-logo)').forEach(link => {
      if (link.hash === '#/' + area) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    const [label,, glyph] = postTypes[type];
    controls.innerHTML = `<details class="shell-type"><summary class="shell-control" aria-label="Post type: ${label}">${icon(glyph)}<span>${label}</span>${icon('chevron-down')}</summary><nav class="shell-type-menu shell-menu" aria-label="Post type">${Object.entries(postTypes).map(([key, [name,, image]]) => `<a href="${feedHref(key, sort)}"${key === type ? ' aria-current="true"' : ''}>${icon(image)}${name}${key === type ? icon('check') : ''}</a>`).join('')}</nav></details>
      <nav class="shell-segments" aria-label="Feed order">${[['active','Active','activity'],['new','New','clock']].map(([key,name,image]) => `<a href="${feedHref(type,key)}"${key === sort ? ' aria-current="true"' : ''}>${icon(image)}<span>${name}</span></a>`).join('')}</nav>`;
  };
}
