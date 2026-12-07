import limits from './limits.json' with { type: 'json' };
import { showAuthorIdentities } from './identity.js';
import { displayError } from './display-error.js';
import { safeMarkdown } from './safe-markdown.js';
import { icon, postTypes, relativeTime, postAuthor, username } from './forum-shell.js';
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

export function renderForumForm(main, api, actor, offline) {
  const unavailable = '<p class="note"><button type="button" class="text-action" data-connect-wallet>Sign in to post</button></p>';
  main.innerHTML = `<nav class="crumbs"><a href="#/new-post">New post</a></nav><h1>General discussion</h1><form id="forum-new" class="social-form">${offline ? '<label>Topic<select name="topic"><option value="governance">Governance</option><option value="honey">Honey</option><option value="grants">Grants</option><option value="tools">Tools</option><option value="contributions">Contributions</option><option value="community">Community</option><option value="disputes">Disputes</option></select></label>' : ''}<label>Title<input name="title" maxlength="200" required></label><label>External URL (optional)<input name="url" type="url" maxlength="2048" placeholder="https://example.com/article"></label><label>Post text<textarea name="body" maxlength="${FORUM_TEXT_LIMIT}" required></textarea></label>${actor ? '<button class="btn btn-primary" type="submit">Publish</button>' : unavailable}<p role="status"></p></form>`;
    main.querySelector('[name=url]').addEventListener('input',ev=>{main.querySelector('[name=body]').required=!ev.target.value.trim();});
    main.querySelector('form').onsubmit = async ev => {ev.preventDefault(); const form=ev.currentTarget; try {const url=form.elements.url.value.trim();const post=await api('write/post',{...(offline ? {topic:form.elements.topic.value} : {}),title:form.elements.title.value,body:form.elements.body.value,...(url?{url}:{})}); location.hash=`#/forum/post/${post.id}`;} catch(err){form.querySelector('[role=status]').textContent=displayError(err);}};
}

export function forumPostPage({data, post, type, actor, e, now, side = '', before = '', body = '', status, cancelProposal = false}) {
  const replyPage = data?.replyPage || 1;
  const replies = post.replies || [];
  const own = item => actor && item.author?.toLowerCase() === actor.toLowerCase() && !item.agent && !item.deleted && !item.protocol;
  const text = item => item.deleted ? '<p>Deleted by author</p>' : item.hidden || item.moderation?.hidden ? '<p>Hidden by moderator</p>' : safeMarkdown(item.text ?? item.body, e);
  const time = item => {
    const date = new Date(item.createdAt);
    return `<time${item.createdAt && Number.isFinite(date.getTime()) ? ` datetime="${date.toISOString()}"` : ''}>${e(relativeTime(item.createdAt, item.when || '', now))}${item.edits ? ' · edited' : ''}</time>`;
  };
  const attribution = item => `<div class="post-byline">
    ${postAuthor(item, actor, e, {link:true})}
    ${item.agent ? `<span>${item.sponsor ? 'Agent of ' + username({author:item.sponsor},actor,e,{link:true}) : 'Agent'}</span>` : ''}
    ${time(item)}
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
    <button class="shell-control" type="button" ${replyId ? `data-reply-to="${e(replyId)}"` : 'id="forum-reply-focus" data-reply-focus'} aria-label="Reply" title="Reply">${icon('reply')}<span>Reply</span></button>
    ${menu(item, replyId)}
  </div>`;
  const url = externalPostUrl(post.url);
  const external = url && url.origin !== location.origin;
  const count = post.replyCount ?? replies.length;
  const replyHref = page => `#/forum/post/${e(post.id)}/replies/${page}`;
  const composer = !data ? '' : actor
    ? `<form id="forum-reply" class="social-form community-composer"><label><span class="sr-only">Write a reply</span><textarea name="text" maxlength="${FORUM_TEXT_LIMIT}" placeholder="Write a reply" required></textarea></label><button class="btn btn-primary" type="submit">Post reply</button><p role="status"></p></form>`
    : '<div class="community-composer"><button type="button" class="text-action" data-connect-wallet>Sign in to reply</button></div>';
  return `${before}<div class="forum-item">
    <article class="community-post forum-opener">
      <p class="forum-type">${postTypes[type][1]}${status ? ` · <span class="proposal-page-status${status.tone ? ' ' + e(status.tone) : ''}">${e(status.label)}</span>` : ''}${post.pinned ? ' · <span>Pinned</span>' : ''}</p><h1>${e(post.title)}</h1>
      ${attribution(post)}
      <div class="community-prose">${url ? `<p><a href="${e(url.href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${e(url.hostname)}${external ? ' ↗' : ''}</a></p>` : ''}${text(post)}${body}</div>
      ${data ? actions(post) : `<div class="post-actions">${forumVote(post, actor, e)}${cancelProposal ? menu(post) : ''}</div>`}${own(post) && type === 'discussions' ? `<a class="textlink forum-convert" href="#/proposal/new?post=${e(post.id)}">Turn into a proposal</a>` : ''}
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

export function wireForumPost(main, data, api, e, refresh) {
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
  const composer = main.querySelector('#forum-reply');
  let parent = null;
  main.querySelectorAll('[data-reply-to]').forEach(button => button.onclick = () => {
    parent = button.dataset.replyTo;
    const target = composer?.elements.text || main.querySelector('.community-composer button');
    if (composer) target.placeholder = 'Write a reply to this comment';
    target?.focus();
  });
  main.querySelector('[data-reply-focus]')?.addEventListener('click', () => {
    parent = null;
    if (composer) composer.elements.text.placeholder = 'Write a reply';
  });
  const reply = new URL(location.href).searchParams.get('reply');
  if (reply) document.getElementById('reply-' + reply)?.scrollIntoView({block:'center'});
  wireForumVotes(main, api);
  main.querySelectorAll('[data-reply-focus]').forEach(button => button.onclick = () => {
    const target = main.querySelector('#forum-reply textarea, .community-composer button');
    target?.focus();
  });
  main.querySelector('#forum-reply')?.addEventListener('submit',async ev=>{ev.preventDefault();const form=ev.currentTarget;try{await api('write/reply',{id:post.id,text:ev.currentTarget.elements.text.value,parent}); await refresh();}catch(err){form.querySelector('[role=status]').textContent=displayError(err);}});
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
