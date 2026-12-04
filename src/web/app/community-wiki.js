import { showAuthorIdentities } from './identity.js';
import { username } from './forum-shell.js';
import { emptyState } from './empty-state.js';
import { displayError } from './display-error.js';
import { renderPageText, lineDiff } from './wiki-render.js';

export async function renderCommunityWiki(main, api, e, card, activeAccount) {
  const route=location.hash.slice(2).split('/'), action=route[2];
  const list=await api('community-wiki');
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
  const directory=`<nav aria-label="Wiki pages" class="wiki-directory"><label class="wiki-search"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m16 16 4 4"/></svg><input type="search" id="wiki-search" placeholder="Search wiki" aria-label="Search wiki"><kbd>/</kbd></label>${[...groups].map(([name,pages])=>`<details class="wiki-directory-group" ${pages.some(p=>p.slug===slug)?'open':''}><summary><i></i>${e(name)}</summary>${pages.map(p=>`<a data-wiki-name="${e(p.title.toLowerCase())}" href="#/wiki/${e(p.slug)}" ${p.slug===slug?'aria-current="page"':''}>${e(p.title)}</a>`).join('')}</details>`).join('')}<a class="wiki-create" href="#/wiki/new">+ Create a page</a></nav>`;
  const wireDirectory=()=>{const search=main.querySelector('#wiki-search');search?.addEventListener('input',ev=>{const q=ev.target.value.trim().toLowerCase();main.querySelectorAll('[data-wiki-name]').forEach(link=>link.hidden=!link.dataset.wikiName.includes(q));main.querySelectorAll('.wiki-directory-group').forEach(group=>{group.hidden=![...group.querySelectorAll('[data-wiki-name]')].some(link=>!link.hidden);group.open=q ? !group.hidden : Boolean(group.querySelector('[aria-current]'));});});};

  const relative=time=>{if(!time)return 'time unavailable';const n=Math.max(0,Math.floor((Date.now()-time)/1000));if(n<60)return 'just now';const unit=n<3600?'minute':n<86400?'hour':'day', size=unit==='minute'?60:unit==='hour'?3600:86400, count=Math.floor(n/size);return `${count} ${unit}${count===1?'':'s'} ago`;};
  const icon=id=>`<svg class="icon" aria-hidden="true"><use href="#i-${id}"></use></svg>`;
  const signedIn=Boolean(activeAccount);
  const sections=Object.entries(list.topics);
  const notice='<p class="note"><button type="button" class="text-action" data-connect-wallet>Connect your wallet to edit the wiki</button></p>';
  if (!slug) {
    main.innerHTML=`<div class="head"><div><h1>Wiki</h1><p>Shared knowledge, written by the community.</p></div><a class="btn btn-primary" href="#/wiki/new">Create a page</a></div>${card('Pages',list.pages.length ? list.pages.map(p=>`<p><a href="#/wiki/${e(p.slug)}">${e(p.title)}</a> · ${e(list.topics[p.topic]?.name || p.topic)} · revision ${p.revision} by ${username(p,activeAccount,e,{link:true})}</p>`).join('') : emptyState('No pages yet', 'Document something the community can use.', '<a class="btn btn-primary" href="#/wiki/new">Create a page</a>'))}`; return;
  }
  if (slug==='new') {
    main.innerHTML=`<nav class="crumbs"><a href="#/wiki">Wiki</a> › New page</nav><h1>Create a page</h1><form id="page-new" class="social-form"><label>Section<select name="topic">${sections.map(([id,t])=>`<option value="${e(id)}">${e(t.name)}</option>`).join('')}</select></label><label>Page address<input name="slug" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="80" required></label><label>Title<input name="title" maxlength="200" required></label><label>Page text<textarea name="text" maxlength="16000" rows="15" required></textarea></label>${signedIn?'<button class="btn btn-primary">Publish page</button>':notice}<p role="status"></p></form>`;
    const form=main.querySelector('#page-new');

    form.onsubmit=async ev=>{ev.preventDefault();try {const page=await api('write/page-create',{slug:form.elements.slug.value,topic:form.elements.topic.value,title:form.elements.title.value,text:form.elements.text.value});location.hash=`#/wiki/${page.slug}`;}catch(err){form.querySelector('[role=status]').textContent=displayError(err);}};return;
  }
  let result;
  try {result=await api(`community-wiki?slug=${encodeURIComponent(slug)}`);} catch {main.innerHTML=`<h1>Page not found</h1><a href="#/wiki">Wiki</a>`;return;}
  const page=result.page, latest=page.revisions.at(-1), history=[...page.revisions].reverse();
  const nav=`<nav class="seg w-tabs" aria-label="Page views"><a href="#/wiki/${e(slug)}" ${!action?'aria-current="page"':''}>${icon('book')} Read</a><a href="#/wiki/${e(slug)}/edit" ${action==='edit'?'aria-current="page"':''}>${icon('edit')} Edit</a><a href="#/wiki/${e(slug)}/history" ${action==='history'?'aria-current="page"':''}>${icon('history')} History <span class="count">${history.length}</span></a>${result.talk?`<a href="#/forum/post/${e(result.talk.id)}">${icon('msg')} Talk <span class="count">${result.talk.replyCount}</span></a>`:`<span class="wiki-tab-disabled" title="No linked discussion">${icon('msg')} Talk</span>`}</nav>`;
  const author = revision => username(revision,activeAccount,e,{link:true}) +
    (revision.agent ? ' · Agent' : `<span data-forum-author="${e(revision.author)}"></span>`);
  const report=(element,error)=>{element.textContent=displayError(error);if(displayError(error).includes('Reload')){const button=document.createElement('button');button.type='button';button.textContent='Reload latest';button.onclick=()=>renderCommunityWiki(main,api,e,card,activeAccount);element.append(' ',button);}};
  if(action==='edit') {
    main.innerHTML=`<div class="wiki-layout wiki-community-layout"><aside class="wiki-community-nav">${directory}</aside><div class="wiki-community-article"><nav class="crumbs"><a href="#/wiki">Wiki</a> › <a href="#/wiki/${e(slug)}">${e(page.title)}</a> › Edit</nav><h1>Edit ${e(page.title)}</h1><p class="meta">Based on the current page</p>${nav}<form id="page-edit" class="social-form wiki-community-edit"><nav class="seg wiki-editor-modes" aria-label="Editing view"><button type="button" data-editor-view="write" aria-pressed="true">Write</button><button type="button" data-editor-view="changes" aria-pressed="false">Show changes</button><button type="button" data-editor-view="preview" aria-pressed="false">Read draft</button></nav><label id="wiki-write">Page text<textarea name="text" maxlength="16000" rows="15" required>${e(latest.text)}</textarea></label><div id="wiki-edit-view" class="wprose" hidden></div><label>Edit summary<input name="summary" maxlength="300" required></label>${signedIn?'<button type="submit" class="btn btn-primary">Publish changes</button>':notice}<p role="status"></p></form></div><aside class="rail"><section class="panel"><h2>Editing the wiki</h2><p class="note">Keep the page useful to the community and describe your changes in the summary.</p></section></aside></div>`;
    wireDirectory();
    const form=main.querySelector('form');
    form.querySelectorAll('[data-editor-view]').forEach(button=>button.addEventListener('click',()=>{const mode=button.dataset.editorView, view=form.querySelector('#wiki-edit-view');form.querySelectorAll('[data-editor-view]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));form.querySelector('#wiki-write').hidden=mode!=='write';view.hidden=mode==='write';if(mode==='changes')view.innerHTML=lineDiff(latest.text,form.elements.text.value,e);if(mode==='preview')view.innerHTML=renderPageText(form.elements.text.value,page.title,e,list.pages);}));
    form.onsubmit=async ev=>{ev.preventDefault();try{await api('write/page-edit',{slug,baseRevision:latest.revision,text:form.elements.text.value,summary:form.elements.summary.value});location.hash=`#/wiki/${slug}/history`;}catch(err){report(form.querySelector('[role=status]'),err);}};return;
  }
  if(action==='history') {
    main.innerHTML=`<h1>${e(page.title)}</h1>${nav}<h2>Revision history</h2>${history.map(r=>`<div class="card card-b"><b>Revision ${r.revision}</b> · ${author(r)} · ${e(new Date(r.createdAt).toLocaleString())}<p>${e(r.summary)}</p><a href="#/wiki/${e(slug)}/diff/${Math.max(1,r.revision-1)}/${r.revision}">View changes</a> ${signedIn && r.revision!==latest.revision?`<button type="button" class="btn btn-quiet btn-sm" data-revert="${r.revision}">Revert to this revision</button>`:''}</div>`).join('')}<p id="wiki-result" role="status"></p>`;
    void showAuthorIdentities(main, api);
    main.querySelectorAll('[data-revert]').forEach(button=>button.onclick=async()=>{try{await api('write/page-revert',{slug,baseRevision:latest.revision,revision:Number(button.dataset.revert)});await renderCommunityWiki(main,api,e,card,activeAccount);}catch(err){report(main.querySelector('#wiki-result'),err);}});return;
  }
  if(action==='diff') {
    const before=page.revisions.find(r=>r.revision===Number(route[3])), after=page.revisions.find(r=>r.revision===Number(route[4]));
    if(!before||!after){main.innerHTML='<h1>Revision not found</h1>';return;}
    main.innerHTML=`<h1>${e(page.title)}</h1>${nav}<h2>Revision ${before.revision} → ${after.revision}</h2><div class="wiki-diff">${lineDiff(before.text,after.text,e)}</div>`;return;
  }
  const revisionCounts=r=>{const index=page.revisions.indexOf(r);if(index<1)return '';const diff=lineDiff(page.revisions[index-1].text,r.text,e);const added=(diff.match(/class="wiki-diff-line added"/g)||[]).length,removed=(diff.match(/class="wiki-diff-line removed"/g)||[]).length;return diff.includes('wiki-diff-line')?` <span class="wiki-delta"><span>+${added}</span> <span>−${removed}</span></span>`:'';};
  const topicName=list.topics[page.topic]?.name || page.topic;
  const section=page.section || topicName;
  main.innerHTML=`<div class="wiki-layout wiki-community-layout"><aside class="wiki-community-nav">${directory}</aside><div class="wiki-community-article"><nav class="crumbs"><a href="#/wiki">Wiki</a> › ${e(section)} › ${e(page.title)}</nav><h1>${e(page.title)}</h1><p class="meta"><span class="wiki-topic-chip">${e(section)}</span><span>Last edited ${e(relative(latest.createdAt))} by ${author(latest)}</span><span class="wiki-revision-count">${icon('history')} ${history.length} ${history.length===1?'revision':'revisions'}</span></p>${nav}<article class="wprose">${renderPageText(latest.text,page.title,e,list.pages)}</article></div><aside class="rail"><section class="panel t-green"><h2>Your standing in ${e(topicName)}</h2><p class="note">${!result.account ? 'Connect your wallet to check your standing.' : result.standing === 'good' ? 'Good standing · can edit' : result.standing === 'none' ? 'No standing' : 'Standing unavailable.'}</p></section><section class="panel t-violet"><h2>${e(topicName)} rules</h2><p class="note">Topic rules are not available.</p></section><section class="panel wiki-recent"><h2>Recent changes <a href="#/wiki/${e(slug)}/history">History ›</a></h2>${history.slice(0,3).map(r=>`<p>${e(r.summary || 'Page updated')}${revisionCounts(r)}<br><small>${author(r)} · ${e(relative(r.createdAt))}</small></p>`).join('') || '<p class="note">No changes yet.</p>'}</section></aside></div>`;
  void showAuthorIdentities(main, api);
  wireDirectory();
  const article=main.querySelector('.wprose'), headings=[...article.querySelectorAll('h2')];
  article.querySelectorAll('h2, h3').forEach(heading=>{const edit=document.createElement('a');edit.className='wiki-heading-edit';edit.href=`#/wiki/${encodeURIComponent(slug)}/edit`;edit.textContent='edit';heading.append(' ',edit);});
  if (headings.length>=3) {
    const contents=document.createElement('div'); contents.className='wiki-contents';
    contents.innerHTML='<strong>On this page</strong>';
    const links=document.createElement('ol');
    headings.forEach(heading=>{
      heading.tabIndex=-1;
      const item=document.createElement('li'), button=document.createElement('button');
      button.type='button'; button.className='text-action'; button.textContent=heading.childNodes[0]?.textContent || '';
      button.onclick=()=>{heading.focus({preventScroll:true});heading.scrollIntoView({block:'start'});};
      item.append(button);links.append(item);
    });
    contents.append(links);article.before(contents);
    const top=document.createElement('a');
    top.href=location.hash;top.className='wiki-back';top.textContent='Back to top';
    const title=main.querySelector('h1');
    title.tabIndex=-1;
    top.onclick=event=>{event.preventDefault();title.focus({preventScroll:true});window.scrollTo(0,0);};
    article.append(top);
  }
  main.querySelectorAll('[data-copy-address]').forEach(button=>button.onclick=async()=>{const status=main.querySelector('#wiki-copy-status');try{await navigator.clipboard.writeText(button.dataset.copyAddress);status.textContent='Address copied.';}catch{status.textContent='Copy unavailable. Open the address to select it.';}});
}
