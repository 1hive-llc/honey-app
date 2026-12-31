export const postTypes = {
  all: ['All', '', 'list'],
  funding: ['Funding', 'Funding', 'coins'],
  signaling: ['Signaling', 'Signaling', 'chart-column'],
  decisions: ['Decisions', 'Decision', 'square-check'],
  disputes: ['Disputes', 'Dispute', 'flag'],
  discussions: ['Discussions', 'Discussion', 'message-square'],
};
// A proposal whose type has not been read is type 'proposal': neither funding nor signaling. It has a label and a search group, and is not a feed filter.
export const untypedProposal = ['Proposals', 'Proposal'];
export const postTypeNames = type => postTypes[type] || untypedProposal;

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

export const shortAddress = address => `${address.slice(0,6)}…${address.slice(-4)}`;

// Discussion attribution: a chosen name never stands alone. The real short wallet
// address sits beside it in a separately styled element that user text cannot produce,
// and the full address is available as a link target, tooltip and accessible name.
export function authorAddress(address, e, {link = false} = {}) {
  const full = e(address);
  return link
    ? `<a class="author-address" href="#/u/${full}" title="${full}" aria-label="Wallet ${full}">${e(shortAddress(address))}</a>`
    : `<span class="author-address" title="${full}" role="img" aria-label="Wallet ${full}">${e(shortAddress(address))}</span>`;
}

export function username({author, authorName, walletAddress, verified}, actor, e, {link = false, you = true, address: withAddress = false} = {}) {
  const address = String(walletAddress || author || '');
  if (!address || address === 'Protocol') return '<span class="username">Author unavailable</span>';
  const wallet = /^0x[0-9a-f]{40}$/i.test(address);
  const name = authorName || (wallet ? shortAddress(address) : address);
  const me = you && (actor || '').toLowerCase() === address.toLowerCase();
  const chosen = withAddress && wallet && Boolean(authorName);
  const text = chosen ? `<bdi>${e(name)}</bdi>` : e(name);
  const label = link && wallet ? `<a href="#/u/${address}" data-author-name>${text}</a>` : `<b data-author-name>${text}</b>`;
  return `<span class="username${chosen ? ' username-named' : ''}">${identicon(address)}${label}${chosen ? authorAddress(address, e, {link}) : ''}${verified ? `<span class="verified t-green" title="Verified" role="img" aria-label="Verified">${icon('badge-check')}</span>` : ''}${me ? '<small>you</small>' : ''}</span>`;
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
  let type = 'all', sort = 'active', posts = [], next = 0, partial = false, settling = 0, drawnFor = '', loading = false, unavailable = false;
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

  // Search covers the title and opening post of the posts this visit has loaded, and says so. It reads further only when asked: one feed page per press.
  const plain = text => String(text || '').trim().replace(/\s+/g, ' ');
  const marked = (text, terms) => {
    const pattern = new RegExp(`(${terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    return text.split(pattern).map((part, index) => index % 2 ? `<mark>${e(part)}</mark>` : e(part)).join('');
  };
  function excerpt(body, terms, title) {
    const lower = body.toLowerCase();
    const found = terms.filter(term => !title.includes(term)).map(term => lower.indexOf(term)).filter(index => index >= 0);
    if (!found.length) return '';
    const first = Math.min(...found);
    let start = Math.max(0, first - 48);
    if (start) start = body.indexOf(' ', start) + 1 || start;
    if (start > first) start = first;
    const end = Math.min(body.length, start + 150);
    return `${start ? '…' : ''}${marked(body.slice(start, end).trimEnd(), terms)}${end < body.length ? '…' : ''}`;
  }
  const posted = post => Number.isFinite(post.createdAt) && post.createdAt > 0
    ? `<time datetime="${new Date(post.createdAt).toISOString()}">${e(new Date(post.createdAt).toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric'}))}</time>` : '';
  // The only control that reads: the next feed page, or the same page again when it came back incomplete.
  const more = () => !next && !unavailable ? '' : `${unavailable ? '<p class="search-note">Some posts could not be loaded.</p>' : ''}<p><button type="button" data-search-more${loading ? ' aria-disabled="true"' : ''}>${loading ? 'Searching…' : unavailable ? 'Try again' : next === 1 ? 'Search first page of Active' : 'Search next page'}</button></p>`;

  function resultsHtml() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const loaded = posts.filter(post => !post.deleted && !post.moderation?.hidden);
    if (loading === 'open' || loading && !loaded.length) return terms.length ? '<p class="search-status">Searching…</p>' : '';
    if (!loaded.length) {
      if (unavailable) return `<p class="search-empty">Posts could not be loaded.</p><p><button type="button" data-search-more>Try again</button></p>`;
      return next ? `<p class="search-empty">No posts loaded yet</p>${more()}` : '<p class="search-empty">No posts yet</p><p class="search-note">There is nothing to search so far.</p>';
    }
    const complete = !next && !unavailable && !partial;
    const count = `${loaded.length} ${loaded.length === 1 ? 'post' : 'posts'}`;
    if (!terms.length) return `<p class="search-note">Search ${complete ? `all ${count}` : `the ${count} loaded so far`}, by title or opening post. Replies aren’t searched.</p>${unavailable ? more() : ''}`;
    const scopeNote = `<p class="search-note">${complete ? 'Every feed page has been searched. ' : !next && !unavailable ? 'Some posts could not be fully loaded. ' : ''}Replies aren’t searched.</p>`;
    const matches = loaded.map(post => ({post, title:String(post.title || '').toLowerCase(), body:plain(post.body)}))
      .filter(({title, body}) => terms.every(term => `${title} ${body.toLowerCase()}`.includes(term)))
      .map(match => ({...match, inTitle:terms.every(term => match.title.includes(term))}))
      .sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
    if (!matches.length) return `<p class="search-empty">No match in ${complete ? `all ${count}` : `the ${count} loaded so far`}</p>${more()}${scopeNote}`;
    return `<p class="search-status">${matches.length} of ${count}${complete ? '' : ' loaded so far'} ${matches.length === 1 ? 'matches' : 'match'}</p>` + [...Object.entries(postTypes).slice(1), ['proposal', untypedProposal]].map(([key, [label]]) => {
      const group = matches.filter(({post}) => post.type === key);
      return group.length ? `<section><h2>${label}</h2>${group.map(({post, title, body}) => {
        const context = excerpt(body, terms, title);
        return `<a href="${e(post.href)}"><span class="search-title">${marked(String(post.title || ''), terms)}</span>${context ? `<span class="search-excerpt">${context}</span>` : ''}<span class="search-meta">${postAuthor(post, actor(), e, {address:true})}${posted(post)}</span></a>`;
      }).join('')}</section>` : '';
    }).join('') + `<div class="search-more">${more()}${scopeNote}</div>`;
  }

  // Results always follow the words in the box now, so a reply that arrives late is matched against the current query.
  // Focus stays with the control that asked for more, or moves to the nearest useful place when that control is gone.
  // A result that stays listed keeps its author line, badge included, as long as the same account is connected and the line would be drawn the same.
  // Badges are asked for once the words have settled, and only for author lines not asked about yet.
  function showResults() {
    const asked = results.contains(document.activeElement) && document.activeElement.matches('[data-search-more]');
    drawnFor = actor() || '';
    const shown = new Map([...results.querySelectorAll('section a')].map(row => [row.getAttribute('href'), row.lastElementChild]));
    results.innerHTML = resultsHtml();
    for (const row of results.querySelectorAll('section a')) {
      const line = row.lastElementChild, old = shown.get(row.getAttribute('href')), drawnFrom = `${drawnFor} ${line.innerHTML}`;
      if (old?.drawnFrom === drawnFrom) line.replaceWith(old); else line.drawnFrom = drawnFrom;
    }
    if (asked) (results.querySelector('[data-search-more]') || results.querySelector('a') || search).focus();
    clearTimeout(settling);
    settling = setTimeout(() => {
      if (dialog.open) for (const row of results.querySelectorAll('section a')) {
        const line = row.lastElementChild;
        if (!line.badgeAsked) { line.badgeAsked = true; void markAuthors(line); }
      }
    }, 250);
  }

  // One read at a time: reopening or pressing again while it is in flight waits for the same answer.
  async function readPosts(more) {
    if (loading) return;
    loading = more ? 'more' : 'open';
    showResults();
    try { ({posts, next, failed:unavailable, partial} = await loadPosts(Boolean(more))); }
    catch { unavailable = true; }
    finally { loading = false; showResults(); }
  }

  async function openSearch() {
    if (dialog.open) return;
    accountMenu.open = false;
    dialog.showModal();
    search.focus();
    search.select();
    // A read still in flight from before the dialog was closed draws when it lands; until then show what is known for whoever is connected now.
    if (loading) showResults();
    await readPosts();
  }
  search.addEventListener('input', showResults);
  trigger.addEventListener('click', openSearch);
  dialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); dialog.close(); });
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); results.querySelector('a')?.click(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); results.querySelector('a, button')?.focus(); }
  });
  results.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const stops = [...results.querySelectorAll('a, button')], at = stops.indexOf(document.activeElement);
    if (at < 0) return;
    event.preventDefault();
    (event.key === 'ArrowDown' ? stops[at + 1] : stops[at - 1] || search)?.focus();
  });
  results.addEventListener('click', event => {
    if (event.target.closest('[data-search-more]')) void readPosts(true);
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
    // plain Tab or Shift+Tab can land a discussion control behind the top bar or the phone tab bar. One frame after the key, if focus has moved onto such a control, it is brought just clear of the measured bar edge. Controls already in view and controls taller than the gap between the bars are left to the browser. The reply field is placed with its buttons and 130px for a draft to wrap into, as far as the gap allows.
    const from = document.activeElement;
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey && document.hasFocus()) requestAnimationFrame(() => {
      const target = document.activeElement;
      if (event.defaultPrevented || !document.hasFocus() || target === from || document.querySelector(':modal') || !target.closest('.forum-opener, .forum-reply-entry, #forum-reply, .forum-replies > a')) return;
      const style = getComputedStyle(target), gap = parseFloat(style.outlineWidth) + Math.max(0, parseFloat(style.outlineOffset) || 0) + 8;
      const nav = document.querySelector('.shell-nav').getBoundingClientRect();
      const top = document.querySelector('.shell-bar').getBoundingClientRect().bottom + gap, bottom = (nav.top > 0 ? nav.top : innerHeight) - gap;
      const box = target.getBoundingClientRect(), end = Math.min(box.top + bottom - top, target.matches('#forum-reply textarea') ? target.form.getBoundingClientRect().bottom + 130 : box.bottom);
      if (box.height > bottom - top || (box.top >= top && end <= bottom)) return;
      scrollBy({top: box.top < top ? box.top - top : end - bottom, behavior: 'instant'});
    });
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
    // The app redraws when the connected account changes. An open search follows it, so nobody else's row keeps the "you" label.
    if (dialog.open && drawnFor !== (actor() || '')) { showResults(); if (!dialog.contains(document.activeElement)) search.focus(); }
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
