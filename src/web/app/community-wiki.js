import { showAuthorIdentities } from './identity.js';
import { username } from './forum-shell.js';
import { emptyState } from './empty-state.js';
import { displayError } from './display-error.js';
import { renderPageText, lineDiff } from './wiki-render.js';

// Where the reader was in an article, so Back from another page or a thread picks the reading up there.
// Memory only, by history entry. Without the Navigation API nothing is noted and a return starts at the top, as before.
// Unsent edits, so leaving the editor to check another page or a thread and coming back does not lose them.
// Memory only, for this tab, a few pages at most. Each belongs to one account, one page and the revision it started from;
// it goes on Publish, on Discard, and whenever the account is not the one that wrote it.
const drafts = new Map(), DRAFTS = 6;
let draftOwner = null, draftTurn = 0;
// The app calls this whenever the connected account or its session changes or ends. A page drawn before the call can no longer read or keep unsent text.
// A Publish that has been sent and not yet answered, by page. Memory only and no text: it holds the editor of that page still, however it is drawn, until the answer comes.
const publishing = new Map();
export function forgetWikiDrafts() { drafts.clear(); publishing.clear(); draftOwner = null; draftTurn++; }

const historyEntry = () => globalThis.navigation?.currentEntry?.key || null;
const places = new Map();
let reading = null, returning = null;
globalThis.navigation?.addEventListener('navigate', event => {
  returning = event.navigationType === 'traverse' ? event.destination?.key || null : null;
  const {entry, slug, article} = reading || {};
  if (!article?.isConnected || !entry || entry !== historyEntry()) return;
  const blocks=[...article.children], index=Math.max(0, blocks.findIndex(block=>block.getBoundingClientRect().bottom>0));
  const link=document.activeElement?.closest?.('.wprose a[href]');
  places.delete(entry);
  places.set(entry, {slug, index, top:blocks[index]?.getBoundingClientRect().top ?? 0, y:window.scrollY, href:link?.getAttribute('href') || null});
  if (places.size>40) places.delete(places.keys().next().value);
});
if (typeof document !== 'undefined') document.addEventListener('click', event => {
  const open=document.querySelector('.wiki-here[open]');
  if (open && event.target instanceof Node && !open.contains(event.target)) open.open=false;
});

// live() is false once the app has started drawing something newer: an answer that arrives after that is not drawn.
// ended: the app's sign-in check has just stopped a Publish from this route. Said once on the editor; a later draw does not carry it.
export async function renderCommunityWiki(main, api, e, card, activeAccount, live=()=>true, ended=false) {
  const turn=draftTurn, current=()=>turn===draftTurn;
  const route=location.hash.slice(2).split('/'), action=route[2];
  reading=null;
  let list;
  try {list=await api('community-wiki');} catch (error) {
    if (!live()) return;
    main.innerHTML=`<div class="wiki-lost"><h1>Wiki</h1><p>The wiki could not be loaded. ${e(displayError(error))}</p><button type="button" class="btn btn-quiet" data-wiki-retry>Try again</button></div>`;
    main.querySelector('[data-wiki-retry]').onclick=()=>renderCommunityWiki(main,api,e,card,activeAccount,live);
    return;
  }
  if (!live()) return;
  const slug=route[1] || (list.pages.some(p=>p.slug==='welcome-to-1hive') ? 'welcome-to-1hive' : null);
  if (route[1] === 'join' || route[1] === 'challenge') {
    const joining=route[1] === 'join';
    const title=joining ? 'Join a topic' : 'Challenge standing';
    const message=joining ? 'Joining a topic on-chain is not available yet.' : 'Challenging topic standing on-chain is not available yet.';
    main.innerHTML=`<nav class="crumbs"><a href="#/wiki">Wiki</a> › ${title}</nav><div class="community-topic-head"><h1>${title}</h1></div><div class="community-topic-grid"><section class="card"><div class="card-h"><h2>${title}</h2></div><div class="card-b"><p>${message}</p><a class="btn btn-quiet" href="#/wiki">Return to the wiki</a></div></section></div>`;
    return;
  }
  const groups=new Map();
  for (const p of list.pages) {
    const section=p.section || list.topics[p.topic]?.name || 'Pages';
    if (!groups.has(section)) groups.set(section,[]);
    groups.get(section).push(p);
  }
  const directory=`<nav aria-label="Wiki pages" class="wiki-directory"><h2 class="wiki-directory-title" aria-hidden="true">Wiki pages</h2><label class="wiki-search"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m16 16 4 4"/></svg><input type="search" id="wiki-search" placeholder="Search wiki" aria-label="Search wiki"><kbd>/</kbd></label>${[...groups].map(([name,pages])=>`<details class="wiki-directory-group" ${pages.some(p=>p.slug===slug)?'open':''}><summary><i></i>${e(name)}</summary>${pages.map(p=>`<a data-wiki-name="${e(p.title.toLowerCase())}" href="#/wiki/${e(p.slug)}" ${p.slug===slug?'aria-current="page"':''}>${e(p.title)}</a>`).join('')}</details>`).join('')}<a class="wiki-create" href="#/wiki/new">+ Create a page</a></nav>`;
  const wireDirectory=()=>{const search=main.querySelector('#wiki-search');search?.addEventListener('input',ev=>{const q=ev.target.value.trim().toLowerCase();main.querySelectorAll('[data-wiki-name]').forEach(link=>link.hidden=!link.dataset.wikiName.includes(q));main.querySelectorAll('.wiki-directory-group').forEach(group=>{group.hidden=![...group.querySelectorAll('[data-wiki-name]')].some(link=>!link.hidden);group.open=q ? !group.hidden : Boolean(group.querySelector('[aria-current]'));});});};

  const relative=time=>{if(!time)return 'time unavailable';const n=Math.max(0,Math.floor((Date.now()-time)/1000));if(n<60)return 'just now';const unit=n<3600?'minute':n<86400?'hour':'day', size=unit==='minute'?60:unit==='hour'?3600:86400, count=Math.floor(n/size);return `${count} ${unit}${count===1?'':'s'} ago`;};
  const icon=id=>`<svg class="icon" aria-hidden="true"><use href="#i-${id}"></use></svg>`;
  const signedIn=Boolean(activeAccount), editor=signedIn ? String(activeAccount).toLowerCase() : null;
  if (current() && draftOwner!==editor) { drafts.clear(); draftOwner=editor; }
  const sections=Object.entries(list.topics);
  const notice='<p class="note"><button type="button" class="btn btn-quiet" data-connect-wallet>Sign in to publish</button></p>';
  // Who can publish, said before anyone writes. It reads only what the answer carries: `account` is the server's session and `standing` is its
  // membership check, where null means it could not be checked. Nothing here allows or stops a write: the server still decides at Publish.
  const access=(answer,what,read,talk='')=>{
    const here=Boolean(editor) && String(answer.account || '').toLowerCase()===editor;
    const state=!signedIn ? 'out' : !('account' in answer) ? 'unchecked' : !here ? 'session' : !('standing' in answer) ? 'unchecked' : answer.standing==='good' ? 'good' : answer.standing==='none' ? 'none' : answer.standing==null ? 'unavailable' : 'unchecked';
    if (state==='good') return '';
    const who=`Verified members can publish ${what}.`;
    const says={
      out:`${who} Anyone can read. Sign in before you write: text typed while signed out is not kept.`,
      session:'The connected wallet is not signed in here right now, so text typed now is not kept and cannot be published. To write, sign out from the account menu and sign in again.',
      none:`Only verified members can publish ${what}. Just verified? Wait a few seconds, then choose Check again.`,
      unavailable:`${who} Membership could not be checked just now. It is checked again when you publish.`,
      unchecked:`${who} Membership is checked when you publish.`,
    }[state];
    const again='<button type="button" class="btn btn-quiet btn-sm" data-wiki-recheck>Check again</button>';
    const actions={out:read+talk, session:again+read, none:read+talk+again, unavailable:again, unchecked:''}[state];
    return `<div class="wiki-access" data-wiki-access="${state}"><p>${says}</p>${actions?`<div class="wiki-access-actions">${actions}<span role="status"></span></div>`:''}</div>`;
  };
  // Checking again is a fresh read of the same route. Text survives it only where it was already being kept.
  const wireAccess=()=>{
    const again=main.querySelector('[data-wiki-recheck]'); if (!again) return;
    again.onclick=async()=>{
      const was=main.querySelector('[data-wiki-access]').dataset.wikiAccess; again.disabled=true;
      await renderCommunityWiki(main,api,e,card,activeAccount,live);
      if (!live()) return;
      const now=main.querySelector('[data-wiki-access]'), next=main.querySelector('[data-wiki-recheck]');
      if (!next) { main.querySelector('#page-edit textarea, #page-new select')?.focus(); return; }
      next.focus(); if (now.dataset.wikiAccess===was) now.querySelector('[role=status]').textContent='Checked again. Nothing has changed.';
    };
  };
  if (!slug) {
    main.innerHTML=`<div class="head"><div><h1>Wiki</h1><p>Shared knowledge, written by the community.</p></div><a class="btn btn-primary" href="#/wiki/new">Create a page</a></div>${list.pages.length ? `<div class="wiki-index">${[...groups].map(([name,pages])=>`<section><h2>${e(name)}</h2><ul>${pages.map(p=>`<li><a href="#/wiki/${e(p.slug)}">${e(p.title)}</a><small>Revision ${p.revision} by ${username(p,activeAccount,e,{link:true})}</small></li>`).join('')}</ul></section>`).join('')}</div>` : card('Pages',emptyState('No pages yet', 'Document something the community can use.', '<a class="btn btn-primary" href="#/wiki/new">Create a page</a>'))}`; return;
  }
  if (slug==='new') {
    main.innerHTML=`<nav class="crumbs"><a href="#/wiki">Wiki</a> › New page</nav><h1>Create a page</h1>${ended && !(Boolean(editor) && String(list.account || '').toLowerCase()===editor)?'<div class="wiki-ended" role="status" tabindex="-1" data-write-ended><p>Your sign-in ended or changed, so your page was not published and what you typed was not kept. Sign in again to create a page.</p></div>':''}${access(list,'new Wiki pages','<a class="btn btn-quiet btn-sm" href="#/wiki">Read the Wiki</a>')}<form id="page-new" class="social-form"><label>Section<select name="topic">${sections.map(([id,t])=>`<option value="${e(id)}">${e(t.name)}</option>`).join('')}</select></label><label>Page address<input name="slug" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="80" required></label><label>Title<input name="title" maxlength="200" required></label><label>Page text<textarea name="text" maxlength="16000" rows="15" required></textarea></label>${signedIn?'<button class="btn btn-primary">Publish page</button>':notice}<p role="status"></p></form>`;
    const form=main.querySelector('#page-new'); wireAccess(); main.querySelector('[data-write-ended]')?.focus();

    // While Publish page waits for its answer, the form that sent it holds still: what was sent stays on screen, Publish keeps the keyboard's place, and the author can still leave. Nothing is kept: a form opened afresh is a new one.
    // The answer only acts on that same form, for the same account, at the same address.
    const publish=form.querySelector('button.btn-primary'), status=form.querySelector('[role=status]'), at=location.hash, here=()=>form.isConnected && current() && location.hash===at;
    let sending=false;
    // The answer is brought into view only for a writer still in this form; block:nearest moves nothing when it already shows.
    const show=()=>{ if (form.contains(document.activeElement)) status.scrollIntoView({block:'nearest'}); };
    const hold=on=>{ sending=on; for (const name of ['slug','title','text']) form.elements[name].readOnly=on; for (const option of form.elements.topic.options) option.disabled=on && !option.selected; if (publish) on ? publish.setAttribute('aria-disabled','true') : publish.removeAttribute('aria-disabled'); if (on) status.textContent='Publishing…'; };
    form.onsubmit=async ev=>{ev.preventDefault();if(sending || !here())return;try {const request=api('write/page-create',{slug:form.elements.slug.value,topic:form.elements.topic.value,title:form.elements.title.value,text:form.elements.text.value});hold(true);show();const page=await request;if(here())location.hash=`#/wiki/${page.slug}`;}catch(err){if(here()){hold(false);status.textContent=displayError(err);show();}}};return;
  }
  const crumbs=(...tail)=>`<nav class="crumbs" aria-label="Breadcrumb"><a href="#/wiki">Wiki</a>${tail.map(item=>` › ${item}`).join('')}</nav>`;
  const frame=(body,rail='')=>`<div class="wiki-layout wiki-community-layout"><aside class="wiki-community-nav">${directory}</aside><div class="wiki-community-article">${body}</div>${rail}</div>`;
  let result;
  try {result=await api(`community-wiki?slug=${encodeURIComponent(slug)}`);} catch (error) {
    if (!live()) return;
    const missing=error?.code==='missing' || error?.code==='invalid';
    main.innerHTML=frame(`${crumbs()}<h1>${missing?'Page not found':'This page could not be loaded'}</h1><p class="wiki-lost-note">${missing?'There is no wiki page at this address.':e(displayError(error))}</p>${missing?'<a class="btn btn-quiet" href="#/wiki">Wiki</a>':'<button type="button" class="btn btn-quiet" data-wiki-retry>Try again</button>'}`);
    wireDirectory();
    const retry=main.querySelector('[data-wiki-retry]'); if (retry) retry.onclick=()=>renderCommunityWiki(main,api,e,card,activeAccount,live);
    return;
  }
  if (!live()) return;
  let latest=result.page.revisions.at(-1);
  const page=result.page, history=[...page.revisions].reverse();
  const sameEditor=current() && Boolean(editor) && String(result.account || '').toLowerCase()===editor;
  if (current() && !sameEditor) drafts.clear();
  const kept=sameEditor && drafts.get(slug) || null;
  const topicName=list.topics[page.topic]?.name || page.topic;
  const section=page.section || topicName;
  const pageCrumb=`<a href="#/wiki/${e(slug)}">${e(page.title)}</a>`;
  const dated=time=>{const at=new Date(time);return Number.isFinite(at.getTime()) ? `<time datetime="${at.toISOString()}" title="${e(at.toLocaleString())}">${e(relative(time))}</time> · ${e(at.toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'}))}` : e(relative(time));};
  const nav=`<nav class="seg w-tabs" aria-label="Page views"><a href="#/wiki/${e(slug)}" ${!action?'aria-current="page"':''}>${icon('book')} Read</a><a href="#/wiki/${e(slug)}/edit" ${action==='edit'?'aria-current="page"':''}>${icon('edit')} Edit${kept?'<span class="wiki-unsent" role="img" aria-label="unsent changes" title="Unsent changes"></span>':''}</a><a href="#/wiki/${e(slug)}/history" ${action==='history'||action==='diff'?'aria-current="page"':''}>${icon('history')} History <span class="count">${history.length}</span></a>${result.talk?`<a href="#/forum/post/${e(result.talk.id)}">${icon('msg')} Talk <span class="count">${result.talk.replyCount}</span></a>`:`<span class="wiki-tab-disabled" title="No linked discussion">${icon('msg')} Talk</span>`}</nav>`;
  const author = revision => username(revision,activeAccount,e,{link:true}) +
    (revision.agent ? ' · Agent' : `<span data-forum-author="${e(revision.author)}"></span>`);
  const report=(element,error)=>{element.textContent=displayError(error);if(displayError(error).includes('Reload')){const button=document.createElement('button');button.type='button';button.textContent='Reload latest';button.onclick=()=>renderCommunityWiki(main,api,e,card,activeAccount,live);element.append(' ',button);}};
  if(action==='edit') {
    let base=kept?kept.baseRevision:latest.revision;
    const stale=base!==latest.revision, staleNote='This page changed after you started. Your text is kept here, but it cannot be published over the newer page.';
    main.innerHTML=`<div class="wiki-layout wiki-community-layout"><aside class="wiki-community-nav">${directory}</aside><div class="wiki-community-article"><nav class="crumbs"><a href="#/wiki">Wiki</a> › <a href="#/wiki/${e(slug)}">${e(page.title)}</a> › Edit</nav><h1>Edit ${e(page.title)}</h1><p class="meta" data-wiki-based>${stale?`Started from revision ${base} · the page is now at revision ${latest.revision}`:'Based on the current page'}</p>${nav}${ended && !sameEditor?'<div class="wiki-ended" role="status" tabindex="-1" data-write-ended><p>Your sign-in ended or changed, so your changes were not published. Sign in again to edit this page.</p></div>':''}${access(result,'changes to the Wiki',`<a class="btn btn-quiet btn-sm" href="#/wiki/${e(slug)}">Read the page</a>`,result.talk?`<a class="btn btn-quiet btn-sm" href="#/forum/post/${e(result.talk.id)}">Talk</a>`:'')}<form id="page-edit" class="social-form wiki-community-edit"><nav class="seg wiki-editor-modes" aria-label="Editing view"><button type="button" data-editor-view="write" aria-pressed="true">Write</button><button type="button" data-editor-view="changes" aria-pressed="false">Show changes</button><button type="button" data-editor-view="preview" aria-pressed="false">Read draft</button></nav><div class="wiki-draft${stale?' is-stale':''}" ${kept?'':'hidden'}><p aria-live="polite" data-wiki-draft>${stale?staleNote:kept?'Your unsent changes are still here.':''}</p><button type="button" class="btn btn-quiet btn-sm" data-wiki-discard>${stale?'Discard and reload latest':'Discard changes'}</button><button type="button" class="btn btn-quiet btn-sm" data-wiki-keep hidden>Keep editing</button></div><label id="wiki-write">Page text<textarea name="text" maxlength="16000" rows="15" required>${e(kept?kept.text:latest.text)}</textarea></label><div id="wiki-edit-view" class="wprose" hidden></div><label>Edit summary<input name="summary" maxlength="300" required value="${e(kept?kept.summary:'')}"></label>${signedIn?`<button type="submit" class="btn btn-primary" ${stale?'disabled':''}>Publish changes</button>`:notice}<p role="status"></p></form></div><aside class="rail"><section class="panel"><h2>Editing the wiki</h2><p class="note">Keep the page useful to the community and describe your changes in the summary.</p></section></aside></div>`;
    wireDirectory(); wireAccess(); main.querySelector('[data-write-ended]')?.focus();
    const form=main.querySelector('form'), bar=form.querySelector('.wiki-draft'), said=form.querySelector('[data-wiki-draft]'), drop=form.querySelector('[data-wiki-discard]'), keep=form.querySelector('[data-wiki-keep]');
    // Unsent text is noted as it is typed and only for the signed-in account; text that matches the page it started from is not a draft.
    let asked=null, asks=0, typed=0, seen=null;
    const settle=()=>{ if (!asked) return false; said.textContent=asked.said; drop.textContent=asked.drop; keep.hidden=true; asked=null; return true; };
    const note=()=>{
      settle();
      if (!sameEditor || !current()) return;
      const text=form.elements.text.value.slice(0,16000), summary=form.elements.summary.value.slice(0,300), origin=page.revisions.find(r=>r.revision===base)?.text;
      const changed=text!==origin || Boolean(summary), full=!drafts.has(slug) && drafts.size>=DRAFTS;
      // A page that already holds unsent text is never dropped to make room: a further page says plainly that it is not kept.
      if (!changed) drafts.delete(slug); else if (!full) drafts.set(slug,{baseRevision:base,text,summary});
      bar.hidden=!changed && base===latest.revision; drop.hidden=false; bar.classList.toggle('is-unkept',changed && full);
      if (changed && full) said.textContent='Not kept if you leave this page. Six other pages already hold your unsent changes.';
      else if (base===latest.revision) said.textContent=changed?'Unsent changes':'';
      else said.textContent=staleNote;
    };
    form.addEventListener('input',()=>{ typed++; note(); });
    // Discarding asks first, in place. Nothing is held back for an undo: once confirmed the text is gone.
    drop.onclick=()=>{
      if (!asked) { asked={said:said.textContent,drop:drop.textContent}; said.textContent=base===latest.revision?'Discard your unsent changes?':'Discard your text and load the latest page?'; drop.textContent='Discard'; keep.hidden=false; keep.focus(); return; }
      asked=null; keep.hidden=true; asks++; seen=null;
      if (current()) drafts.delete(slug);
      base=latest.revision;
      form.elements.text.defaultValue=form.elements.text.value=latest.text; form.elements.summary.defaultValue=form.elements.summary.value='';
      form.querySelector('[data-editor-view=write]').click(); form.querySelector('#wiki-edit-view').innerHTML='';
      const publish=form.querySelector('[type=submit]'); if (publish) publish.disabled=false;
      main.querySelector('[data-wiki-based]').textContent='Based on the current page';
      main.querySelector('.w-tabs .wiki-unsent')?.remove();
      bar.classList.remove('is-stale','is-unkept'); bar.hidden=false; drop.hidden=true; drop.textContent='Discard changes'; said.textContent='Changes discarded.';
      form.querySelector('[role=status]').textContent='';
      form.elements.text.focus();
    };
    keep.onclick=()=>{ settle(); drop.focus(); };
    bar.addEventListener('keydown',ev=>{ if (ev.key==='Escape' && settle()) { ev.preventDefault(); drop.focus(); } });
    form.querySelectorAll('[data-editor-view]').forEach(button=>button.addEventListener('click',()=>{const mode=button.dataset.editorView, view=form.querySelector('#wiki-edit-view');form.querySelectorAll('[data-editor-view]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));form.querySelector('#wiki-write').hidden=mode!=='write';view.hidden=mode==='write';if(mode==='changes')view.innerHTML=lineDiff(latest.text,form.elements.text.value,e);if(mode==='preview')view.innerHTML=renderPageText(form.elements.text.value,page.title,e,list.pages);}));
    // Publish keeps the keyboard's place while it waits (marked unavailable, and the submit guard below is the lock). An answer only acts on the editor that is still the one on screen: same form, same account, same address.
    const at=location.hash, here=()=>form.isConnected && current() && location.hash===at;
    // While a Publish waits for its answer, what was sent is what stays on screen: nothing more can be typed, discarded or sent, and the author can still leave.
    const publish=form.querySelector('[type=submit]'), status=form.querySelector('[role=status]');
    const hold=on=>{ form.elements.text.readOnly=form.elements.summary.readOnly=on; drop.disabled=on; if (publish) { publish.disabled=base!==latest.revision; on ? publish.setAttribute('aria-disabled','true') : publish.removeAttribute('aria-disabled'); } if (on) { settle(); status.textContent='Publishing…'; } };
    // An editor drawn again while the answer is still out waits with it: on success it shows the page as it now is, on refusal it opens again with the text and the reason.
    // The answer is brought into view only for a writer still in this form; block:nearest moves nothing when it already shows.
    const show=()=>{ if (form.contains(document.activeElement)) status.scrollIntoView({block:'nearest'}); };
    // A refused Publish never redraws this editor, whatever the refusal says: the text and the summary stay in the form, and the latest page is only ever read beside them.
    // A newer revision is never adopted quietly. The writer compares it with their text, then chooses to continue from that exact revision; Publish is a further step, and the server still refuses it if the page has moved again.
    // An answer about the latest page is used only by the editor that asked, for the same account, and only if nothing was published, discarded or typed while it was out.
    const based=main.querySelector('[data-wiki-based]'), view=form.querySelector('#wiki-edit-view');
    const say=(text,label,act)=>{ const had=status.contains(document.activeElement); status.textContent=text; let button=null;
      if (label) { button=document.createElement('button'); button.type='button'; button.className='btn btn-quiet'; if (matchMedia('(max-width:700px), (pointer:coarse)').matches) button.style.minHeight='44px'; button.textContent=label; button.onclick=act; status.append(' ',button); }
      if (had) (button || (publish && !publish.disabled ? publish : form.elements.text)).focus(); return button; };
    const adopt=rev=>{ if (!here() || publishing.has(slug) || seen!==rev || latest.revision!==rev) return;
      asks++; base=rev; asked=null; keep.hidden=true; if (publish) publish.disabled=false;
      based.textContent=`Based on revision ${rev}, after your review`; bar.classList.remove('is-stale'); drop.textContent='Discard changes'; note();
      say(`Publish will replace revision ${rev} with your text.`); publish?.focus(); };
    const compare=()=>{ if (!here() || publishing.has(slug) || base===latest.revision) return; const rev=latest.revision; seen=rev;
      form.querySelector('[data-editor-view=changes]').click();
      view.insertAdjacentHTML('afterbegin',`<p class="meta" tabindex="-1" data-wiki-compare>Revision ${rev} of this page compared with your text. Lines marked − are on the page now and not in your text. Lines marked + are only in yours.</p>`);
      say('To keep what was added, go back to Write and work it into your text.',`Continue from revision ${rev}`,()=>adopt(rev));
      view.querySelector('[data-wiki-compare]').focus(); };
    const behind=lead=>{ const had=document.activeElement===publish; if (publish) publish.disabled=true; asked=null; keep.hidden=true; seen=null;
      based.textContent=`Started from revision ${base} · the page is now at revision ${latest.revision}`; bar.classList.add('is-stale'); drop.textContent='Discard and reload latest'; note();
      if (!view.hidden) form.querySelector('[data-editor-view=write]').click();
      const button=say(`${lead}Someone else changed this page, which is now at revision ${latest.revision}. Your text and summary are still here.`,'Compare with the current page',compare); if (had) button.focus(); };
    const check=async(lead,why)=>{ if (!here() || publishing.has(slug)) return; const ask=++asks, was=typed, again=()=>check(lead,why), button=status.querySelector('button');
      if (button) { button.onclick=null; button.setAttribute('aria-disabled','true'); button.textContent='Checking…'; } else status.textContent=`${lead}Checking the latest page…`;
      let now=null; try { now=await api(`community-wiki?slug=${encodeURIComponent(slug)}`); } catch {}
      if (ask!==asks || !here() || publishing.has(slug)) return;
      if (was!==typed) return say(`${lead}Your text and summary are still here.`,'Check the latest page',again);
      const newest=String(now?.account || '').toLowerCase()===editor && Array.isArray(now?.page?.revisions) ? now.page.revisions.at(-1) : null;
      if (!(newest?.revision>=latest.revision) || typeof newest.text!=='string') return say(`${lead}The latest page could not be checked. Your text and summary are still here.`,'Check again',again);
      if (newest.revision!==latest.revision) { page.revisions.splice(0,Infinity,...now.page.revisions); latest=newest; }
      if (base!==latest.revision) return behind(lead);
      const reason=displayError(why);
      say(/changed|reload/i.test(reason) ? `${lead}The page has not changed since you started, so you can publish again. Your text and summary are still here.` : reason); };
    const refused=err=>{ if (err?.code==='write-refused') check('Not published. ',err); else say(displayError(err)); };
    if (stale && publish && sameEditor) say('','Compare with the current page',compare);
    const waiting=sameEditor ? publishing.get(slug) : null;
    if (waiting) { hold(true); waiting.then(()=>{ if (here()) renderCommunityWiki(main,api,e,card,activeAccount,live); }, err=>{ if (here()) { hold(false); refused(err); } }); }
    form.onsubmit=async ev=>{ev.preventDefault();if(!here() || base!==latest.revision || publishing.has(slug))return;
      asks++;
      const sent={baseRevision:base,text:form.elements.text.value,summary:form.elements.summary.value}, request=api('write/page-edit',{slug,...sent});
      if (current()) publishing.set(slug,request);
      hold(true); show();
      try{
        await request;
        // Only what was sent is cleared, and only the editor that sent it, still on screen for the same account, goes on to History.
        const left=current() && drafts.get(slug);
        if (left && left.baseRevision===sent.baseRevision && left.text===sent.text.slice(0,16000) && left.summary===sent.summary.slice(0,300)) drafts.delete(slug);
        if (here()) location.hash=`#/wiki/${slug}/history`;
      }catch(err){ if (publishing.get(slug)===request) publishing.delete(slug); if (here()) { hold(false); refused(err); show(); } }
      finally{ if (publishing.get(slug)===request) publishing.delete(slug); }
    };return;
  }
  if(action==='history') {
    main.innerHTML=frame(`${crumbs(e(section),pageCrumb,'History')}<h1>${e(page.title)}</h1>${nav}<h2 class="wiki-subtitle">Revision history</h2><ol class="wiki-revisions">${history.map(r=>`<li><div class="wiki-revision-head"><b>Revision ${r.revision}</b>${r.revision===latest.revision?'<span class="wiki-revision-current">Current</span>':''}</div><p>${e(r.summary)}</p><div class="wiki-revision-by">${author(r)}<span>${dated(r.createdAt)}</span></div><div class="wiki-revision-actions">${r.revision>1?`<a href="#/wiki/${e(slug)}/diff/${r.revision-1}/${r.revision}" aria-label="View changes in revision ${r.revision}">View changes</a>`:'<span>Initial revision</span>'} ${signedIn && r.revision!==latest.revision?`<button type="button" class="btn btn-quiet btn-sm" data-revert="${r.revision}">Revert to this revision</button>`:''}</div></li>`).join('')}</ol><p id="wiki-result" role="status"></p>`);
    wireDirectory();
    void showAuthorIdentities(main, api);
    main.querySelectorAll('[data-revert]').forEach(button=>button.onclick=async()=>{try{await api('write/page-revert',{slug,baseRevision:latest.revision,revision:Number(button.dataset.revert)});await renderCommunityWiki(main,api,e,card,activeAccount,live);}catch(err){report(main.querySelector('#wiki-result'),err);}});return;
  }
  if(action==='diff') {
    const before=page.revisions.find(r=>r.revision===Number(route[3])), after=page.revisions.find(r=>r.revision===Number(route[4]));
    if(!before||!after){main.innerHTML=frame(`${crumbs(e(section),pageCrumb,`<a href="#/wiki/${e(slug)}/history">History</a>`)}<h1>Revision not found</h1><p class="wiki-lost-note">This page has ${history.length} ${history.length===1?'revision':'revisions'}.</p><a class="btn btn-quiet" href="#/wiki/${e(slug)}/history">History</a>`);wireDirectory();return;}
    main.innerHTML=frame(`${crumbs(e(section),pageCrumb,`<a href="#/wiki/${e(slug)}/history">History</a>`,`Revision ${before.revision} → ${after.revision}`)}<h1>${e(page.title)}</h1>${nav}<h2 class="wiki-subtitle">Revision ${before.revision} → ${after.revision}</h2>${after.revision===latest.revision?'<div class="wiki-revision-head"><span class="wiki-revision-current">Current</span></div>':`<div class="wiki-revision-actions"><span>Older revision</span><a href="#/wiki/${e(slug)}">Read current</a></div>`}<p class="wiki-revision-what">${e(after.summary || 'Page updated')}</p><div class="wiki-revision-by">${author(after)}<span>${dated(after.createdAt)}</span></div><div class="wiki-diff">${lineDiff(before.text,after.text,e)}</div>`);
    void showAuthorIdentities(main, api);wireDirectory();return;
  }
  const revisionCounts=r=>{const index=page.revisions.indexOf(r);if(index<1)return '';const diff=lineDiff(page.revisions[index-1].text,r.text,e);const added=(diff.match(/class="wiki-diff-line added"/g)||[]).length,removed=(diff.match(/class="wiki-diff-line removed"/g)||[]).length;return diff.includes('wiki-diff-line')?` <span class="wiki-delta"><span>+${added}</span> <span>−${removed}</span></span>`:'';};
  const beside=groups.get(section) || [], at=beside.findIndex(p=>p.slug===slug), earlier=beside[at-1], later=beside[at+1];
  const onward=earlier || later ? `<nav class="wiki-onward" aria-label="More in ${e(section)}">${earlier?`<a rel="prev" href="#/wiki/${e(earlier.slug)}"><small>Previous in ${e(section)}</small><span>${e(earlier.title)}</span></a>`:''}${later?`<a rel="next" href="#/wiki/${e(later.slug)}"><small>Next in ${e(section)}</small><span>${e(later.title)}</span></a>`:''}</nav>` : '';
  const standing=!result.account ? 'Connect your wallet to check your standing.' : !sameEditor ? 'Sign in with this wallet to see your standing.' : result.standing === 'good' ? 'Good standing · can edit' : result.standing === 'none' ? 'Read only · verification not yet shown' : 'Standing unavailable.';
  main.innerHTML=frame(`${crumbs(e(section))}<h1>${e(page.title)}</h1><p class="meta"><span>Last edited ${e(relative(latest.createdAt))} by ${author(latest)}</span></p>${nav}<article class="wprose">${renderPageText(latest.text,page.title,e,list.pages)}</article>${onward}`,
    `<aside class="rail"><section class="panel wiki-recent"><h2>Recent changes <a href="#/wiki/${e(slug)}/history">History ›</a></h2>${history.slice(0,3).map(r=>`<p>${e(r.summary || 'Page updated')}${revisionCounts(r)}<br><small>${author(r)} · ${e(relative(r.createdAt))}</small></p>`).join('') || '<p class="note">No changes yet.</p>'}</section><section class="panel t-green"><h2>Your standing in ${e(topicName)}</h2><p class="note">${standing}</p></section></aside>`);
  const identities=showAuthorIdentities(main, api);
  wireDirectory();
  const article=main.querySelector('.wprose'), headings=[...article.querySelectorAll('h2')], names=headings.map(heading=>heading.textContent.trim());
  article.querySelectorAll('h2, h3').forEach(heading=>{const edit=document.createElement('a');edit.className='wiki-heading-edit';edit.href=`#/wiki/${encodeURIComponent(slug)}/edit`;edit.textContent='edit';edit.setAttribute('aria-label',`Edit: ${heading.textContent.trim()}`);heading.append(' ',edit);});
  if (headings.length>=3) {
    // The same list twice: beside the article where there is room, and in a bar that stays under the header where there is not.
    const here=document.createElement('details'); here.className='wiki-here';
    here.innerHTML='<summary><span>On this page</span><b data-wiki-here></b></summary>';
    const contents=document.createElement('nav'); contents.className='wiki-contents'; contents.setAttribute('aria-label','On this page');
    contents.innerHTML='<strong>On this page</strong>';
    let chosen=null, mark=()=>{};
    const links=()=>{
      const items=document.createElement('ol');
      headings.forEach((heading,index)=>{
        heading.tabIndex=-1;
        const item=document.createElement('li'), button=document.createElement('button');
        button.type='button'; button.className='text-action'; button.textContent=names[index]; button.dataset.wikiSection=String(index);
        button.onclick=()=>{here.open=false;heading.focus({preventScroll:true});heading.scrollIntoView({block:'start'});chosen={index,y:window.scrollY};mark();};
        item.append(button);items.append(item);
      });
      return items;
    };
    contents.append(links()); here.append(links());
    const pagesItem=document.createElement('li'), pages=document.createElement('button');
    pages.type='button'; pages.className='text-action wiki-here-pages'; pages.textContent='Wiki pages';
    pages.onclick=()=>{here.open=false;const nav=main.querySelector('.wiki-directory'), current=nav.querySelector('a[aria-current]') || nav.querySelector('a');current?.focus({preventScroll:true});nav.scrollIntoView({block:'start'});};
    pagesItem.append(pages);here.querySelector('ol').append(pagesItem);
    here.addEventListener('keydown',event=>{if(event.key==='Escape' && here.open){here.open=false;here.querySelector('summary').focus();}});
    article.before(here);main.querySelector('.rail').prepend(contents);
    const top=document.createElement('a');
    top.href=location.hash;top.className='wiki-back';top.textContent='Back to top';
    const title=main.querySelector('h1');
    title.tabIndex=-1;
    top.onclick=event=>{event.preventDefault();title.focus({preventScroll:true});window.scrollTo(0,0);};
    article.append(top);
    // The section being read: the last heading to pass under the header. Headings too near the end of the page to
    // get there share the last stretch of scrolling in order; one just chosen from the list stays marked until the page moves.
    const label=here.querySelector('[data-wiki-here]'), marks=[...main.querySelectorAll('[data-wiki-section]')];
    let queued=0;
    mark=()=>{
      queued=0;
      if (!article.isConnected) {window.removeEventListener('scroll',onScroll);return;}
      const y=window.scrollY, end=document.documentElement.scrollHeight-window.innerHeight, line=parseFloat(getComputedStyle(headings[0]).scrollMarginTop)+8;
      const starts=headings.map(heading=>heading.getBoundingClientRect().top+y-line), reach=starts.filter(start=>start<=end).length, from=reach ? starts[reach-1] : 0, stop=Math.max(from,end-24);
      let current=-1;
      if (end>0) starts.forEach((start,index)=>{if(y>=(index<reach ? start : from+(stop-from)*(index-reach+1)/(starts.length-reach))-1) current=index;});
      if (chosen && Math.abs(y-chosen.y)<2) current=chosen.index; else chosen=null;
      marks.forEach(button=>{if(Number(button.dataset.wikiSection)===current) button.setAttribute('aria-current','location'); else button.removeAttribute('aria-current');});
      label.textContent=current<0 ? '' : names[current];
    };
    const onScroll=()=>{queued ||= requestAnimationFrame(mark);};
    window.addEventListener('scroll',onScroll,{passive:true}); mark();
  }
  // Back to this entry: the block that was at the top returns to where it was, and focus to the link that was followed.
  const entry=historyEntry(), place=places.get(entry), hash=location.hash;
  reading={entry, slug, article};
  if (place && returning===entry && place.slug===slug && place.y>0) {
    places.delete(entry); returning=null;
    const block=article.children[place.index];
    const settle=()=>{if(block?.isConnected && location.hash===hash) window.scrollBy(0, block.getBoundingClientRect().top-place.top);};
    settle();
    const link=place.href && [...article.querySelectorAll('a[href]')].find(a=>a.getAttribute('href')===place.href);
    if (link) link.focus({preventScroll:true}); else if (block) {block.tabIndex=-1;block.focus({preventScroll:true});}
    const y=window.scrollY; void Promise.resolve(identities).then(()=>{if(Math.abs(window.scrollY-y)<2) settle();},()=>{});
  }
  main.querySelectorAll('[data-copy-address]').forEach(button=>button.onclick=async()=>{const status=main.querySelector('#wiki-copy-status');try{await navigator.clipboard.writeText(button.dataset.copyAddress);status.textContent='Address copied.';}catch{status.textContent='Copy unavailable. Open the address to select it.';}});
}
