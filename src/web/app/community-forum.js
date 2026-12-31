import limits from './limits.json' with { type: 'json' };
import { showAuthorIdentities } from './identity.js';
import { displayError } from './display-error.js';
import { safeMarkdown } from './safe-markdown.js';
import { icon, postTypes, relativeTime, postAuthor, username, shortAddress, authorAddress } from './forum-shell.js';
const { FORUM_TEXT_LIMIT } = limits;

if (typeof document !== 'undefined') document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
  if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  const search=document.querySelector('.community-surface #community-forum-search, .community-surface #wiki-search');
  if (search) { event.preventDefault(); search.focus(); }
});

export function externalPostUrl(value) {
  if(typeof value!=='string')return null;
  try {const u=new URL(value);return ['http:','https:'].includes(u.protocol) && !u.username && !u.password ? u : null;} catch {return null;}
}

// Proposal metadata may point to this app through an older host or port.
export function linkedPostId(link) {
  if (typeof link !== 'string') return null;
  try { const u=new URL(link, 'https://example.invalid/'); return /^#\/forum\/post\/([0-9a-f-]{36})$/i.exec(u.hash)?.[1]?.toLowerCase() || null; } catch { return null; }
}
export async function findForumProposalLinks(api, postIds) {
  const wanted=new Set(postIds.map(id=>id.toLowerCase())), matches=[]; let partial=false;
  try {
    for(let page=1;page<=100;page++) {
      const result=await api(page===1?'proposals':`proposals?page=${page}`);
      if(!Array.isArray(result.rows)) return {matches,partial:true};
      partial ||= !!result.unknown || result.indexingErrors === true || Boolean(result.coverage && result.coverage !== 'page');
      for(const row of result.rows) {
        if(!/^(0|[1-9]\d*)$/.test(String(row.id))) {partial=true;continue;}
        let link=row.link, detail=null;
        if(!link) { try {detail=await api(`proposals/${row.id}`);link=detail.metadata?.link;} catch {partial=true;continue;} }
        const postId=linkedPostId(link);
        if(postId && wanted.has(postId)) {
          if(!detail) try {detail=await api(`proposals/${row.id}`);} catch {partial=true;}
          matches.push({...row,postId,detail});
        }
      }
      if(!result.hasNext) return {matches,partial};
    }
    partial=true;
  } catch { partial=true; }
  return {matches,partial};
}
export async function findLinkedProposals(api, postId) { return findForumProposalLinks(api,[postId]); }
export function orderLinkedProposals(matches) {
  const open = row => !['Executed','Cancelled'].includes(row.detail?.data?.status || row.state);
  return [...matches].sort((a,b) => Number(open(b))-Number(open(a)) || (BigInt(a.id) < BigInt(b.id) ? 1 : BigInt(a.id) > BigInt(b.id) ? -1 : 0));
}
export function proposalPresentation(row) {
  const d=row.detail, p=d?.data, display=d?.display;
  const signal=p && /^0+$/.test(String(p.requestedAmount));
  const ratio=!signal && display && Number.isFinite(display.currentShare) && Number.isFinite(display.neededShare) && display.neededShare>0 ? Math.max(0,display.currentShare/display.neededShare*100) : null;
  const status=d?.court?.challengeState==='Disputed' || row.state==='Disputed' ? 'Disputed' : p?.status==='Active' || row.state==='Active' ? 'Voting' : p?.status || row.state || 'Unavailable';
  return {signal:!!signal,ratio,status};
}

// A new post being written. Memory only, one per audience and account, so words never follow another account or network and nothing outlives the page.
const postDrafts = new Map(), interruptedPosts = new Set();
let mountedPost = null;
const TITLE_LIMIT = 200;
const escapePost = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const postWords = draft => ({title:draft.title, body:draft.body, url:draft.url});
const hasPostWords = draft => Boolean(draft && (draft.title.trim() || draft.body.trim() || draft.url.trim()));
const samePost = (a, b) => a.title === b.title && a.body === b.body && a.url === b.url;
function postDraft(audience, actor) {
  const key = `${audience}|${(actor || '').toLowerCase()}`, unsigned = `${audience}|`;
  let draft = postDrafts.get(key);
  // Words written before signing in go with the person who then signs in on this page. An unsent post that account already had is set aside, not replaced.
  const waiting = actor ? postDrafts.get(unsigned) : null;
  if (waiting) {
    postDrafts.delete(unsigned);
    if (hasPostWords(waiting)) {
      if (draft?.sending) { if (!samePost(draft, waiting)) draft.earlier = postWords(waiting); }
      else {
        if (hasPostWords(draft) && !samePost(draft, waiting)) waiting.earlier = postWords(draft);
        draft = waiting;
      }
    } else if (draft && waiting.resume) draft.resume = true;
  }
  draft ||= {title:'', body:'', url:'', topic:'', error:'', code:'', sending:false, resume:false, earlier:null, discarded:null};
  postDrafts.set(key, draft);
  return [key, draft];
}

export function renderForumForm(main, api, actor, offline) {
  const audience = offline ? 'offline' : 'deployment', e = escapePost;
  const [key, draft] = postDraft(audience, actor);
  if (actor) { interruptedPosts.delete(audience); if (draft.code === 'lapsed') Object.assign(draft, {error:'', code:''}); }
  const topics = ['Governance', 'Honey', 'Grants', 'Tools', 'Contributions', 'Community', 'Disputes'];
  main.innerHTML = `<section class="new-post">
    <header class="new-post-head">
      <nav class="new-post-crumb" aria-label="Breadcrumb"><a href="#/new-post">New post</a><span aria-hidden="true">›</span></nav>
      <h1>General discussion</h1>
      <span class="new-post-undo" data-post-discarded hidden>Discarded<button type="button" class="text-action" data-post-undo>Undo</button></span>
      <button type="button" class="text-action" data-post-discard hidden>Discard</button>
    </header>
    <form id="forum-new" class="new-post-form" novalidate>
      ${offline ? `<label class="new-post-topic">Topic<select name="topic">${topics.map(name => `<option value="${name.toLowerCase()}">${name}</option>`).join('')}</select></label>` : ''}
      <label class="sr-only" for="new-post-title">Title</label>
      <textarea id="new-post-title" name="title" rows="1" placeholder="Title" required autocomplete="off" enterkeyhint="next" aria-describedby="new-post-title-note"></textarea>
      <p class="new-post-note" id="new-post-title-note" data-post-note="title"></p>
      <fieldset class="new-post-view shell-segments"><legend class="sr-only">Post text</legend>
        <label><input type="radio" name="view" value="write" checked><span>Write</span></label>
        <label><input type="radio" name="view" value="preview"><span>Preview</span></label>
      </fieldset>
      <div class="new-post-write" data-post-write>
        <label class="sr-only" for="new-post-body">Post text</label>
        <textarea id="new-post-body" name="body" placeholder="Write your post" required aria-describedby="new-post-body-note"></textarea>
        <p class="new-post-note" id="new-post-body-note" data-post-note="body"></p>
        <details class="new-post-link"><summary>Add a link</summary>
          <label for="new-post-url">Link</label>
          <input id="new-post-url" name="url" type="url" inputmode="url" placeholder="https://" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="new-post-url-note">
          <p class="new-post-note" id="new-post-url-note" data-post-note="url"></p>
        </details>
      </div>
      <div class="new-post-preview community-prose" data-post-preview role="region" aria-label="Preview" tabindex="-1" hidden></div>
      <p class="new-post-status" role="status" data-post-status></p>
      <div class="new-post-foot">
        ${actor ? `<span class="composer-as">Posting as ${username({author:actor}, actor, e, {you:false})}</span><button class="btn btn-primary" type="submit">Publish</button>`
          : '<span class="composer-as">You can write first. Your words stay here while you sign in.</span><button type="button" class="btn btn-primary" data-connect-wallet data-post-sign-in>Sign in to post</button>'}
      </div>
    </form>
    <p class="new-post-earlier" data-post-earlier hidden>You have an earlier unsent post.<button type="button" class="text-action" data-post-switch>Switch to it</button></p>
  </section>`;
  const form = main.querySelector('#forum-new'), {title, body, url, topic} = form.elements;
  const note = name => form.querySelector(`[data-post-note=${name}]`);
  const status = form.querySelector('[data-post-status]'), send = form.querySelector('[type=submit]');
  const write = form.querySelector('[data-post-write]'), preview = form.querySelector('[data-post-preview]'), link = form.querySelector('.new-post-link');
  const discard = main.querySelector('[data-post-discard]'), discarded = main.querySelector('[data-post-discarded]'), earlier = main.querySelector('[data-post-earlier]');
  const fine = !matchMedia('(pointer: coarse)').matches;
  const count = n => n.toLocaleString('en-US') + (n === 1 ? ' character' : ' characters');
  // Fields grow with their words so a long post is read and edited on the page, not inside a small scrolling box.
  const grow = field => { const y = window.scrollY; field.style.height = 'auto'; field.style.height = field.scrollHeight + 'px'; if (window.scrollY !== y) window.scrollTo(window.scrollX, y); };
  const invalid = (field, on) => { if (on) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid'); };
  const problems = () => {
    const t = draft.title.trim().length, b = draft.body.trim().length, address = draft.url.trim();
    return {
      title:!t ? 'Add a title.' : t > TITLE_LIMIT ? `Shorten the title by ${count(t - TITLE_LIMIT)}.` : '',
      body:b > FORUM_TEXT_LIMIT ? `Shorten the text by ${count(b - FORUM_TEXT_LIMIT)}.` : !b && !address ? 'Write your post, or add a link.' : '',
      url:address && (address.length > 2048 || !externalPostUrl(address)) ? 'Enter a full web address that starts with https://' : '',
    };
  };
  // A limit is shown only once it is close; past it, the number to cut is shown and nothing typed or pasted is dropped.
  const limit = (name, used, max, near) => {
    const target = note(name), field = form.elements[name], over = used > max;
    if (target.dataset.problem) { if (over) target.textContent = problems()[name]; return; }
    target.textContent = over ? `${count(used - max)} over the limit` : max - used <= near ? `${count(max - used)} left` : '';
    target.classList.toggle('new-post-problem', over); invalid(field, over);
  };
  const limits = () => { limit('title', draft.title.trim().length, TITLE_LIMIT, 40); limit('body', draft.body.trim().length, FORUM_TEXT_LIMIT, 500); };
  const flag = (name, message) => {
    const target = note(name), field = form.elements[name];
    if (message) target.dataset.problem = '1'; else delete target.dataset.problem;
    target.textContent = message; target.classList.toggle('new-post-problem', Boolean(message)); invalid(field, Boolean(message));
  };
  const show = () => {
    const signedOutAfterLapse = !actor && interruptedPosts.has(audience);
    status.textContent = draft.error || (signedOutAfterLapse ? 'You were signed out. Sign back in with the same account in this tab and your post will be here.' : '');
    status.classList.toggle('new-post-problem', Boolean(draft.error));
    if (draft.error && draft.code === 'write-refused' && actor && /verified/i.test(draft.error)) {
      const next = document.createElement('a'); next.href = `#/u/${actor}`; next.textContent = 'Check your verification'; status.append(' ', next);
    }
    if (draft.code === 'unconfirmed') { const feed = document.createElement('a'); feed.href = '#/forum?sort=new'; feed.textContent = 'Open the feed'; status.append(' ', feed); }
    if (send) { send.disabled = draft.sending; send.textContent = draft.sending ? 'Publishing…' : 'Publish'; }
    for (const field of [title, body, url]) field.readOnly = draft.sending;
    discard.hidden = draft.sending || !hasPostWords(draft);
    discarded.hidden = !draft.discarded || hasPostWords(draft);
    earlier.hidden = !draft.earlier || draft.sending;
  };
  const fill = () => {
    title.value = draft.title; body.value = draft.body; url.value = draft.url;
    if (topic && draft.topic) topic.value = draft.topic;
    if (draft.url) link.open = true;
    for (const name of ['title', 'body', 'url']) flag(name, '');
    limits(); grow(title); grow(body); show();
  };
  const view = mode => {
    const showing = mode === 'preview';
    form.elements.view.value = mode;
    if (showing) {
      const target = externalPostUrl(draft.url.trim()), outside = target && target.origin !== location.origin;
      preview.style.minHeight = write.offsetHeight + 'px';
      preview.innerHTML = (target ? `<p><a href="${e(target.href)}"${outside ? ' target="_blank" rel="noopener noreferrer"' : ''}>${e(target.hostname)}${outside ? ' ↗' : ''}</a></p>` : '')
        + (safeMarkdown(draft.body.trim(), e) || (target ? '' : '<p class="new-post-empty">Nothing to preview yet.</p>'));
    }
    write.hidden = showing; preview.hidden = !showing;
    if (!showing) grow(body);
  };
  const correct = () => {
    // Shows what stops the post, next to the field, and puts the cursor in the first one.
    const found = problems(), first = ['title', 'body', 'url'].find(name => found[name]);
    for (const name of ['title', 'body', 'url']) flag(name, found[name]);
    limits();
    if (!first) return true;
    view('write'); if (found.url) link.open = true;
    draft.error = ''; draft.code = ''; show();
    form.elements[first].focus();
    return false;
  };
  fill();
  mountedPost = {draft, form, show};
  form.addEventListener('input', event => {
    const name = event.target.name;
    if (!['title', 'body', 'url'].includes(name)) return;
    if (name === 'title' && /[\r\n]/.test(title.value)) { const at = title.selectionStart; title.value = title.value.replace(/\s*[\r\n]+\s*/g, ' '); title.setSelectionRange(at, at); }
    draft[name] = event.target.value; draft.discarded = null;
    if (draft.code !== 'write-refused') { draft.error = ''; draft.code = ''; }
    if (note(name).dataset.problem && !problems()[name]) flag(name, '');
    if (name === 'url' && note('body').dataset.problem && !problems().body) flag('body', '');
    limits(); if (name !== 'url') grow(event.target); show();
  });
  if (topic) topic.onchange = () => { draft.topic = topic.value; if (draft.code === 'write-refused') { draft.error = ''; draft.code = ''; show(); } };
  form.addEventListener('change', event => { if (event.target.name === 'view') view(event.target.value); });
  form.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && send && event.target.closest('textarea, input')) { event.preventDefault(); form.requestSubmit(send); }
    else if (event.target === title) { event.preventDefault(); body.focus(); }
  });
  form.querySelector('[data-post-sign-in]')?.addEventListener('click', () => { draft.resume = true; });
  discard.onclick = () => {
    Object.assign(draft, {discarded:postWords(draft), title:'', body:'', url:'', error:'', code:''});
    view('write'); link.open = false; fill();
    discarded.querySelector('button').focus();
  };
  discarded.querySelector('button').onclick = () => {
    Object.assign(draft, draft.discarded, {discarded:null}); fill();
    if (fine) body.focus({preventScroll:true}); else discard.focus();
  };
  earlier.querySelector('button').onclick = () => {
    const current = hasPostWords(draft) ? postWords(draft) : null;
    Object.assign(draft, draft.earlier, {earlier:current, error:'', code:'', discarded:null});
    view('write'); fill();
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!actor || draft.sending || !correct()) return;
    const sent = postWords(draft), address = sent.url.trim();
    Object.assign(draft, {sending:true, error:'', code:'', discarded:null}); show();
    const slow = setTimeout(() => { if (draft.sending && mountedPost?.draft === draft) mountedPost.form.querySelector('[data-post-status]').textContent = 'This is taking longer than usual. Your post is still being sent.'; }, 12000);
    let post;
    try {
      post = await api('write/post', {...(offline ? {topic:topic.value} : {}), title:sent.title, body:sent.body, ...(address ? {url:address} : {})}, form);
    } catch (err) {
      // The app's write guard ends a lapsed session before anything is sent. The words stay with the account.
      const lapsed = !err?.code && err?.message === 'Connect your wallet to continue.';
      // No answer came back, so the post may or may not exist: say so before a second try makes a second post.
      const unconfirmed = !lapsed && err instanceof Error && err.constructor !== Error;
      if (lapsed) interruptedPosts.add(audience);
      Object.assign(draft, {sending:false, code:lapsed ? 'lapsed' : unconfirmed ? 'unconfirmed' : typeof err?.code === 'string' ? err.code : '',
        error:lapsed ? 'Sign in again with the same account in this tab to publish. Your post is still here.' : unconfirmed ? 'We couldn’t confirm that your post was published. Check the feed before you try again.'
          : !err?.code || err.code === 'unavailable' ? 'We couldn’t publish your post. It’s still here. Try again in a moment.' : displayError(err)});
      // Shown on the form now on screen, which may be a redrawn one: this post's, or the signed-out form that replaced it.
      const shown = mountedPost?.form.isConnected && (lapsed || mountedPost.draft === draft) ? mountedPost : null;
      if (shown) { shown.show(); shown.form.querySelector('[data-post-status]').scrollIntoView({block:'nearest'}); }
      // After a lapse the one next step is Sign in to post: focused and brought clear of the phone's bottom bar, with the sentence above it.
      if (shown && lapsed) { const next = shown.form.querySelector('[data-post-sign-in]'); next?.focus({preventScroll:true}); next?.scrollIntoView({block:'center'}); }
      return;
    } finally { clearTimeout(slow); }
    draft.sending = false;
    if (postDrafts.get(key) === draft) postDrafts.delete(key);
    if (form.isConnected || location.hash === '#/forum/new') location.hash = `#/forum/post/${post.id}`;
  });
  if (draft.resume && actor) { draft.resume = false; send.focus(); }
  else if (!actor && interruptedPosts.has(audience)) { const next = form.querySelector('[data-post-sign-in]'); next.focus({preventScroll:true}); next.scrollIntoView({block:'center'}); }
  else if (fine && !hasPostWords(draft) && !draft.error) title.focus({preventScroll:true});
}

// Unsent replies live in memory only, one per audience, thread and author, so words never follow another account, thread or network.
const replyDrafts = new Map();
const draftKey = (audience, postId, owner) => `${audience}|${postId}|${(owner || '').toLowerCase()}`;
function replyDraft(audience, postId, actor) {
  const key = draftKey(audience, postId, actor), unsigned = draftKey(audience, postId, '');
  // Words written before signing in go with the person who then signs in on this page. An unsent reply that account already had is set aside, not replaced.
  const waiting = actor && replyDrafts.get(unsigned);
  if (waiting?.text) {
    const mine = replyDrafts.get(key);
    if (mine) {
      if (mine.text && (mine.text !== waiting.text || mine.parent !== waiting.parent)) mine.others.push({text:mine.text, parent:mine.parent});
      Object.assign(mine, {text:waiting.text, parent:waiting.parent, error:'', code:'', resume:mine.resume || waiting.resume});
    } else replyDrafts.set(key, waiting);
    replyDrafts.delete(unsigned);
  } else if (waiting && !waiting.parent && !waiting.sending) replyDrafts.delete(unsigned);
  // A thread that was only read leaves nothing behind: the entry is stored once it holds something (keepDraft).
  return [key, replyDrafts.get(key) || {text:'', parent:null, error:'', code:'', resume:false, sending:false, others:[]}];
}
const keepDraft = (key, draft) => { if (draft.text || draft.parent || draft.error || draft.resume || draft.sending || draft.others.length) replyDrafts.set(key, draft); else if (replyDrafts.get(key) === draft) replyDrafts.delete(key); };
// The one composer now on screen. Kept here, not on each draft, so forms of threads visited earlier are not held in memory.
let mountedReply = null;
// Threads where a reply was interrupted because the session ended. Holds no words and no identity.
const interruptedReplies = new Set(), returnToComposer = new Set();
// Where Sign in to reply was last pressed: the thread and the history entry, no words and no identity.
let signInAsked = null;
// A reply the server has just confirmed, until the redrawn thread shows it: the thread, route, history entry, author and the id the server gave. No words.
let sentReply = null;
// Redraws after a confirmed send. If the thread cannot be read again, says plainly that the reply went out; loading again is a read and sends nothing.
async function showSent(main, form, refresh, sent) {
  sentReply = sent;
  try { await refresh(); } catch { /* handled below: the thread was not redrawn */ }
  // Shown by the redrawn thread, or another redraw of this page is still on its way and will show it.
  if (sentReply !== sent || form.isConnected) return;
  sentReply = null;
  // The reader has gone elsewhere: nothing is added to, or focused on, a page they did not post from.
  if (sent.route !== location.hash || sent.entry !== historyEntry()) return;
  const note = document.createElement('p'), again = document.createElement('button');
  note.className = 'reply-sent-note'; note.tabIndex = -1; note.setAttribute('role', 'status');
  note.textContent = 'Your reply was posted. This page could not be loaded again to show it. ';
  again.type = 'button'; again.className = 'btn btn-quiet btn-sm'; again.textContent = 'Load again';
  again.onclick = () => { again.disabled = true; void showSent(main, note, refresh, sent); };
  note.append(again); main.prepend(note); note.focus({preventScroll:true});
}
// Empties what was sent or discarded and brings forward the next unsent reply, if any.
function nextDraft(key, draft) {
  Object.assign(draft, {text:'', parent:null, error:'', code:'', place:null, ...draft.others.shift()});
  keepDraft(key, draft);
}
// Where the reader was in a thread with an unsent reply, so Back after a reading detour picks the conversation up there.
// Memory only, kept on the draft: it goes when the reply is sent or discarded and never follows another account, thread or network.
const historyEntry = () => globalThis.navigation?.currentEntry?.key || null;
// Noted as the navigation starts, before the browser or the app moves the page. Without the Navigation API nothing is noted and a return starts at the top, as before.
globalThis.navigation?.addEventListener('navigate', () => {
  const {draft, form, entry} = mountedReply || {};
  if (!form?.isConnected || !entry || entry !== historyEntry() || !(draft.text || draft.parent)) return;
  const main = form.closest('main'), active = document.activeElement, field = form.elements.text;
  const marks = [...main.querySelectorAll('.forum-reply-entry'), form], anchor = marks.find(item => item.getBoundingClientRect().bottom > 0) || form;
  const link = active?.closest?.('main a[href]');
  draft.place = {entry, anchor:anchor.id, top:anchor.getBoundingClientRect().top,
    focus:active === field ? {caret:[field.selectionStart, field.selectionEnd]} : link ? {href:link.getAttribute('href'), within:link.closest('.forum-reply-entry')?.id || ''} : null};
});
function returnToPlace(main, form, place) {
  const anchor = document.getElementById(place.anchor);
  if (anchor) window.scrollBy(0, anchor.getBoundingClientRect().top - place.top); else form.scrollIntoView({block:'nearest'});
  const field = form.elements.text, {focus} = place;
  // Focus goes back to what was left: the link that was followed, or the field. On a touch screen the field is not focused, so no keyboard opens unasked.
  const link = focus?.href && [...(document.getElementById(focus.within) || main).querySelectorAll('a[href]')].find(a => a.getAttribute('href') === focus.href);
  if (link) link.focus({preventScroll:true});
  else if (focus?.caret && !matchMedia('(pointer: coarse)').matches) { field.focus({preventScroll:true}); field.setSelectionRange(...focus.caret); }
  else {
    // Nothing to hand focus back to: it rests on what is in view, the composer or else the reply being read, so Tab carries on from there.
    // The first reply that starts below the header is used, so the next Tab stop is in view too.
    const below = form.getBoundingClientRect().top >= window.innerHeight;
    const first = below && [...main.querySelectorAll('.forum-reply-entry')].find(item => item.getBoundingClientRect().top >= parseFloat(getComputedStyle(item).scrollMarginTop));
    const seat = first && first.getBoundingClientRect().top < window.innerHeight ? first : below && anchor ? anchor : form;
    seat.tabIndex = -1; seat.focus({preventScroll:true});
  }
}
const plainName = item => item.authorName || (/^0x[0-9a-f]{40}$/i.test(item.author || '') ? shortAddress(item.author) : item.author || 'Author unavailable');
// Reply-to person: a chosen name is isolated and always followed by the real address.
const recipientName = (item, e) => item.authorName && /^0x[0-9a-f]{40}$/i.test(item.author || '')
  ? `<bdi class="reply-to-name">${e(item.authorName)}</bdi>${authorAddress(item.author, e)}`
  : `<span class="reply-to-name">${e(plainName(item))}</span>`;

export function forumPostPage({data, post, type, actor, e, now, side = '', before = '', body = '', status, cancelProposal = false, writes = true}) {
  const replyPage = data?.replyPage || 1;
  const replies = post.replies || [];
  const own = item => actor && item.author?.toLowerCase() === actor.toLowerCase() && !item.agent && !item.deleted && !item.protocol;
  const text = item => item.deleted ? '<p>Deleted by author</p>' : item.hidden || item.moderation?.hidden ? '<p>Hidden by moderator</p>' : safeMarkdown(item.text ?? item.body, e);
  const time = item => {
    const date = new Date(item.createdAt);
    return `<time${item.createdAt && Number.isFinite(date.getTime()) ? ` datetime="${date.toISOString()}"` : ''}>${e(relativeTime(item.createdAt, item.when || '', now))}${item.edits ? ' · edited' : ''}</time>`;
  };
  const recipient = item => {
    const to = item.parent && replies.find(reply => reply.id === item.parent);
    return to ? `<span class="reply-to">to ${recipientName(to, e)}</span>` : '';
  };
  const attribution = item => `<div class="post-byline">
    ${postAuthor(item, actor, e, {link:true, address:true})}
    ${item.agent ? `<span>${item.sponsor ? 'Agent of ' + username({author:item.sponsor},actor,e,{link:true}) : 'Agent'}</span>` : ''}
    ${time(item)}
    ${recipient(item)}
  </div>`;

  const menu = (item, replyId = '') => `
    <details><summary class="shell-control" aria-label="More actions" title="More actions">${icon('ellipsis')}</summary>
      <div class="shell-menu post-menu">
        <button type="button" ${replyId ? '' : 'id="forum-copy"'} data-copy-post="${e(replyId)}">Copy link</button>
        <button type="button" disabled title="Reporting is not available yet">Report</button>
        ${!replyId && cancelProposal ? '<button type="button" data-review-cancel>Cancel proposal</button>' : ''}
        ${data && own(item) ? `<button type="button" data-edit="${e(replyId)}">Edit</button><button type="button" data-delete="${e(replyId)}">Delete</button>` : ''}
        ${actor && data?.moderator && !item.hidden && !item.moderation?.hidden ? `<button type="button" data-hide="${e(replyId)}">Hide</button>` : ''}
        ${!replyId && actor && data?.moderator && (item.pinned || !item.deleted && !item.moderation?.hidden) ? `<button type="button" data-pin-post>${item.pinned ? 'Unpin' : 'Pin'}</button>` : ''}
      </div>
    </details>`;
  const actions = (item, replyId = '') => `<div class="post-actions">
    ${replyId ? '' : forumVote(item, actor, e, data?.voteWeights)}
    ${!writes ? '' : `<button class="shell-control" type="button" ${replyId ? `data-reply-to="${e(replyId)}"` : 'id="forum-reply-focus" data-reply-focus'} aria-label="Reply" title="Reply">${icon('reply')}<span>Reply</span></button>`}
    ${menu(item, replyId)}
  </div>`;
  const url = externalPostUrl(post.url);
  const external = url && url.origin !== location.origin;
  const count = post.replyCount ?? replies.length;
  const replyHref = page => `#/forum/post/${e(post.id)}/replies/${page}`;
  const self = actor && [post, ...replies].find(item => item.author?.toLowerCase() === actor.toLowerCase() && !item.agent);
  const composer = !data ? '' : !writes ? '<p class="community-composer composer-closed">Replies are unavailable here.</p>'
    : `<form id="forum-reply" class="social-form community-composer">
      <p class="composer-context" data-reply-context hidden>Replying to <button type="button" class="text-action composer-target" data-reply-show></button><button type="button" class="text-action" data-reply-clear>Reply to the post instead</button></p>
      <label><span class="sr-only">Write a reply</span><textarea name="text" maxlength="${FORUM_TEXT_LIMIT}" placeholder="Write a reply" required></textarea></label>
      <p role="status" data-reply-status></p>
      <p class="composer-context" data-reply-other hidden>You have another unsent reply here.<button type="button" class="text-action" data-reply-switch>Switch to it</button></p>
      <div class="composer-foot">
        ${actor ? `<span class="composer-as">${username({author:actor, authorName:self?.authorName}, actor, e, {you:false, address:true})}</span>` : ''}
        <button type="button" class="text-action" data-reply-discard hidden>Discard</button>
        ${actor ? '<button class="btn btn-primary" type="submit">Post reply</button>' : '<button type="button" class="btn btn-primary" data-connect-wallet data-reply-sign-in>Sign in to reply</button>'}
      </div>
    </form>`;
  return `${before}<div class="forum-item">
    <article class="community-post forum-opener">
      <p class="forum-type">${postTypes[type][1]}${status ? ` · <span class="proposal-page-status${status.tone ? ' ' + e(status.tone) : ''}">${e(status.label)}</span>` : ''}${post.pinned ? ' · <span>Pinned</span>' : ''}</p><h1>${e(post.title)}</h1>
      ${attribution(post)}
      <div class="community-prose">${url ? `<p><a href="${e(url.href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${e(url.hostname)}${external ? ' ↗' : ''}</a></p>` : ''}${text(post)}${body}</div>
      ${data ? actions(post) : `<div class="post-actions">${forumVote(post, actor, e)}${cancelProposal ? menu(post) : ''}</div>`}${(own(post) || (actor && post.agent && typeof post.sponsor === 'string' && post.sponsor.toLowerCase() === actor.toLowerCase() && !post.deleted)) && type === 'discussions' ? `<a class="textlink forum-convert" href="#/proposal/new?post=${e(post.id)}">Turn into a proposal</a>` : ''}
      <span id="forum-copy-status" role="status"></span><div id="forum-result" role="status"></div>
    </article>
    ${side ? `<aside class="forum-item-side">${side}</aside>` : ''}
    ${data ? `<section class="forum-replies">
      <h2>${count} ${count === 1 ? 'reply' : 'replies'}</h2>
      ${replies.map(reply => `<article class="forum-reply-entry" id="reply-${e(reply.id)}">${attribution(reply)}<div class="community-prose">${text(reply)}</div>${actions(reply, reply.id)}</article>`).join('')}
      ${replyPage > 1 ? `<a href="${replyHref(replyPage - 1)}">Previous replies</a>` : ''}
      ${post.replyHasNext ? `<a href="${replyHref(replyPage + 1)}">More replies</a>` : ''}
      ${composer}
    </section>` : ''}
  </div>`;
}

export function forumVote(post, actor, e, weights) {
  if (post.deleted || post.moderation?.hidden) return '';
  const voteWeight = (weights?.verified ?? 3) / (weights?.other ?? 1);
  const signIn = post.id && !actor;
  const buttons = ['up','down'].map(direction => {
    const action = direction === 'up' ? 'Upvote post' : 'Downvote post';
    const label = e(`${action}. Verified votes count ${voteWeight}×${signIn ? '. Sign in to vote' : ''}`);
    return `<button type="button" data-vote="${e(post.id || '')}" data-direction="${direction}" aria-label="${label}" title="${label}" aria-pressed="${post.voteState === direction}" ${signIn ? 'data-connect-wallet' : ''} ${post.id ? '' : 'disabled'}>${icon('chevron-' + direction)}</button>`;
  });
  const count = post.votes ?? '—';
  const countLabel = post.votes == null ? 'Vote count unavailable' : `${count} weighted votes`;
  return `<span class="post-votes" role="group" aria-label="Forum visibility votes" data-vote-count>${buttons[0]}<span class="forum-vote-count" aria-live="polite" aria-label="${e(countLabel)}">${e(count)}</span>${buttons[1]}<span class="sr-only forum-vote-result" data-vote-result role="status"></span></span>`;
}

export function wireForumVotes(root, api) {
  root.querySelectorAll('[data-vote]:not([data-connect-wallet])').forEach(button => {
    button.onclick = async () => {
      const group = button.closest('[data-vote-count]');
      const controls = [...group.querySelectorAll('button')];
      const count = group.querySelector('.forum-vote-count');
      const status = group.querySelector('[data-vote-result]');
      controls.forEach(control => control.disabled = true);
      status.textContent = '';
      status.classList.add('sr-only');
      try {
        const result = await api('write/vote', {id:button.dataset.vote,direction:button.dataset.direction});
        controls.forEach(control => control.setAttribute('aria-pressed', String(result.voteState === control.dataset.direction)));
        count.textContent = result.votes ?? '—';
        count.setAttribute('aria-label', result.votes == null ? 'Vote count unavailable' : `${result.votes} weighted votes`);
      } catch (err) {
        status.classList.remove('sr-only');
        status.textContent = displayError(err);
      } finally {
        controls.forEach(control => control.disabled = false);
      }
    };
  });
}

export function wireForumPost(main, data, api, e, refresh, {actor = null, audience = ''} = {}) {
  void showAuthorIdentities(main, api);
  main.querySelectorAll('[data-copy-post]').forEach(button => button.onclick = async () => {
    const link = new URL(location.href);
    if (button.dataset.copyPost) link.searchParams.set('reply', button.dataset.copyPost);
    try { await navigator.clipboard.writeText(link.href); main.querySelector('#forum-copy-status').textContent = 'Link copied.'; }
    catch { main.querySelector('#forum-copy-status').textContent = 'Copy unavailable.'; }
    button.closest('details').open = false;
  });
  if (!data) return;
  const post = data?.rows?.[0];
  const form = main.querySelector('#forum-reply');
  mountedReply = null;
  const sent = sentReply; sentReply = null;
  if (form) {
    const [key, draft] = replyDraft(audience, post.id, actor);
    const field = form.elements.text, status = form.querySelector('[data-reply-status]');
    const context = form.querySelector('[data-reply-context]'), discard = form.querySelector('[data-reply-discard]');
    const send = form.querySelector('[type=submit]'), other = form.querySelector('[data-reply-other]');
    const thread = draftKey(audience, post.id, '');
    if (actor) interruptedReplies.delete(thread);
    // Kept only while this same visit to the thread stays signed out; signing in or going anywhere else ends it.
    if (signInAsked && (actor || signInAsked.thread !== thread || signInAsked.entry !== historyEntry())) signInAsked = null;
    const entry = () => draft.parent ? document.getElementById('reply-' + draft.parent) : null;
    const show = () => {
      const target = entry();
      context.hidden = !draft.parent;
      const name = context.querySelector('[data-reply-show]');
      const user = target?.querySelector('.post-byline .username');
      const who = document.createElement('bdi'), wallet = user?.querySelector('.author-address');
      who.className = 'reply-to-name';
      who.textContent = user?.querySelector('[data-author-name]')?.textContent || 'an earlier reply';
      name.replaceChildren(who);
      if (wallet) {
        const real = document.createElement('span');
        real.className = 'author-address'; real.textContent = wallet.textContent;
        real.title = wallet.title; real.setAttribute('role', 'img'); real.setAttribute('aria-label', `Wallet ${wallet.title}`);
        name.append(real);
      }
      name.disabled = !target;
      main.querySelectorAll('.forum-reply-entry').forEach(item => item.classList.toggle('reply-target', item === target));
      discard.hidden = !draft.text && !draft.parent;
      status.textContent = draft.error || (!actor && interruptedReplies.has(thread) ? 'Sign back in to continue your reply.' : '');
      other.hidden = !draft.others.length;
      if (draft.error && draft.code === 'write-refused' && actor && /verified/i.test(draft.error)) {
        const next = document.createElement('a'); next.href = `#/u/${actor}`; next.textContent = 'Check your verification';
        status.append(' ', next);
      }
      if (send) send.disabled = draft.sending;
    };
    const write = () => { field.focus({preventScroll:true}); form.scrollIntoView({block:'nearest'}); };
    const aim = parent => { draft.parent = parent; if (draft.code === 'write-refused') { draft.error = ''; draft.code = ''; } keepDraft(key, draft); show(); write(); };
    field.value = draft.text;
    show();
    mountedReply = {draft, form, show, entry:historyEntry()};
    // Back or Forward to the same history entry returns to the remembered place, once. A new visit starts at the top as before.
    const place = draft.place; draft.place = null;
    if (place && place.entry === mountedReply.entry) returnToPlace(main, form, place);
    // The page was redrawn signed out in the middle of posting: put the reader back where they were, on the one next step.
    // The same when a sign-in asked for here was cancelled or failed in the wallet: the unsent reply stays in view. Nothing is asked of the wallet again.
    if (!actor && (returnToComposer.delete(thread) || signInAsked)) {
      const seat = () => { if (form.isConnected) form.scrollIntoView({block:'nearest'}); };
      form.querySelector('[data-reply-sign-in]').focus({preventScroll:true}); seat();
      // Seated again on the next frame: on a phone the header's wallet progress label can still be widening the page during this redraw.
      requestAnimationFrame(seat);
    }
    form.querySelector('[data-reply-switch]').onclick = () => {
      draft.others.push({text:field.value, parent:draft.parent});
      Object.assign(draft, {error:'', code:'', ...draft.others.shift()});
      keepDraft(key, draft); field.value = draft.text; show(); write();
    };
    const writing = draft.resume && actor;
    if (writing) { draft.resume = false; keepDraft(key, draft); write(); }
    // A reply just confirmed from this visit by this account. Found only by the id the server returned, never by author or words.
    if (sent && sent.thread === thread && sent.route === location.hash && sent.entry === historyEntry() && sent.actor === actor) {
      const posted = sent.id && document.getElementById('reply-' + sent.id);
      if (posted) {
        const mark = document.createElement('span'); mark.className = 'reply-sent'; mark.textContent = 'Just posted';
        posted.querySelector('.post-byline').append(mark);
      }
      // Said in words only when the reply itself cannot be shown.
      // "Later page" only when the server named the reply and it is not on this page while later pages exist; anything less certain is a plain confirmation.
      else status.textContent = draft.error || (sent.id && post.replyHasNext ? 'Reply posted. It is on a later page of replies.' : 'Reply posted.');
      // Words typed while it was posting keep the focus they had. Otherwise the composer and the new reply come into view, the reply first if both do not fit.
      if (!writing) {
        const seat = posted || status;
        form.scrollIntoView({block:'nearest'});
        seat.scrollIntoView({block:seat.getBoundingClientRect().height > window.innerHeight - 160 ? 'start' : 'nearest'});
        seat.tabIndex = -1; seat.focus({preventScroll:true});
      }
    }
    field.addEventListener('input', () => { draft.text = field.value; keepDraft(key, draft); discard.hidden = !draft.text && !draft.parent; });
    main.querySelectorAll('[data-reply-to]').forEach(button => button.onclick = () => aim(button.dataset.replyTo));
    main.querySelectorAll('[data-reply-focus]').forEach(button => button.onclick = () => aim(null));
    form.querySelector('[data-reply-clear]').onclick = () => aim(null);
    form.querySelector('[data-reply-show]').onclick = () => entry()?.scrollIntoView({block:'center'});
    form.querySelector('[data-reply-sign-in]')?.addEventListener('click', () => { draft.resume = true; keepDraft(key, draft); signInAsked = {thread, entry:historyEntry()}; });
    discard.onclick = () => { nextDraft(key, draft); field.value = draft.text; show(); write(); };
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (draft.sending) return;
      const text = field.value, parent = draft.parent; let result;
      Object.assign(draft, {text, sending:true, error:'', code:''}); keepDraft(key, draft); show();
      try {
        result = await api('write/reply', {id:post.id, text, parent}, form);
      } catch (err) {
        // The app's write guard ends a lapsed session before anything is sent. The words stay with the account.
        const lapsed = !err?.code && err?.message === 'Connect your wallet to continue.';
        if (lapsed) { interruptedReplies.add(thread); returnToComposer.add(thread); draft.resume = true; }
        Object.assign(draft, {sending:false, error:lapsed ? '' : displayError(err), code:typeof err?.code === 'string' ? err.code : ''});
        keepDraft(key, draft);
        // Shown on the composer now on screen for this reply, which may be a redrawn one; a composer left behind is not touched.
        if (mountedReply?.draft === draft && mountedReply.form.isConnected) mountedReply.show();
        if (form.isConnected && !lapsed) write();
        return;
      }
      draft.sending = false;
      // Only what was sent is cleared. Words or a recipient changed while it was posting stay.
      if (draft.text === text && draft.parent === parent) nextDraft(key, draft);
      else if (form.isConnected && document.activeElement === field) draft.resume = true;
      keepDraft(key, draft);
      await showSent(main, form, refresh, {thread, route:location.hash, entry:historyEntry(), actor, id:typeof result?.id === 'string' ? result.id : ''});
    });
  }
  const reply = new URL(location.href).searchParams.get('reply');
  if (reply) document.getElementById('reply-' + reply)?.scrollIntoView({block:'center'});
  wireForumVotes(main, api);
  main.querySelectorAll('[data-hide]').forEach(button => button.onclick=async()=>{try {await api('write/hide-post',{id:post.id,replyId:button.dataset.hide || null}); await refresh();} catch(err) {main.querySelector('#forum-result').textContent=displayError(err);}});
  const result = main.querySelector('#forum-result');
  const pin = main.querySelector('[data-pin-post]');
  if (pin) pin.onclick = async () => {
    const route = location.hash;
    pin.disabled = true;
    result.textContent = '';
    try {
      await api('write/pin-post', {id:post.id, pinned:!post.pinned});
      if (location.hash !== route) return;
      await refresh();
      if (location.hash !== route) return;
      const next = main.querySelector('[data-pin-post]');
      if (next) {
        next.closest('details').open = true;
        next.focus();
      }
    } catch (err) {
      result.textContent = displayError(err);
    } finally {
      pin.disabled = false;
    }
  };
  const report = err => { result.textContent=displayError(err); if (displayError(err).includes('Reload')) { const reload=document.createElement('button'); reload.type='button'; reload.className='btn btn-quiet btn-sm'; reload.textContent='Reload latest'; reload.onclick=refresh; result.append(' ',reload); } };
  main.querySelectorAll('[data-edit],[data-delete]').forEach(button => button.onclick=async()=>{
    const replyId=button.dataset.edit ?? button.dataset.delete;
    const item=replyId ? post.replies.find(r=>r.id===replyId) : post;
    const baseRevision=replyId ? (item.edits || 0)+1 : post.revision;
    if (button.hasAttribute('data-edit')) {
      result.innerHTML=`<form id="forum-edit" class="social-form"><label>Edit post<textarea name="text" maxlength="${FORUM_TEXT_LIMIT}" required></textarea></label><button class="btn btn-primary">Save edit</button><p role="status"></p></form>`;
      const form=result.querySelector('form'); form.elements.text.value=item.text ?? item.body;
      form.onsubmit=async ev=>{ev.preventDefault();try {await api('write/edit-post',{id:post.id,replyId:replyId || null,baseRevision,text:form.elements.text.value});await refresh();}catch(err){report(err);}};
      form.scrollIntoView({block:'nearest'}); form.elements.text.focus();
    } else {try {await api('write/delete-post',{id:post.id,replyId:replyId || null,baseRevision});await refresh();}catch(err){report(err);}}
  });
}
