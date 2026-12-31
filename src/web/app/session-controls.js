import { displayError } from './display-error.js';
export const shortAddress = value => /^0x[0-9a-f]{40}$/i.test(String(value ?? '')) ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
let agentLinks = true;
export const setAgentLinks = enabled => { agentLinks = enabled; };
export const agentLinksAvailable = () => agentLinks;
export function linkControls(main, data, api, e, person, getProvider, onChange) {
  const account = data.account;
  const accountName = data.currentParticipant;
  const human = Object.entries(data.fixtureAccounts).find(([, name]) => name === person)?.[0] || person;
  const relevant = data.links.filter(l => l.human.toLowerCase() === human.toLowerCase());
  const saved = data.profiles[human.toLowerCase()];
  const own = account && (person === accountName || person.toLowerCase() === account.toLowerCase());
  let list = main.querySelector('.agents');
  if (!list) {
    main.insertAdjacentHTML('beforeend', `<section class="card"><div class="card-h"><h2>Agents on this account</h2></div><div class="agents"></div></section>`);
    list = main.querySelector('.agents');
  }
  const section = list.closest('section');
  const short = shortAddress;
  const row = l => `<div class="agent"${l.id ? ` data-server-link="${e(l.id)}"` : ''}><span class="a-icon"><svg class="icon"><use href="#i-bot"></use></svg></span><div class="a-body"><div class="a-t"><b><a href="#/u/${e(l.agent)}">${e(data.profiles[`agent:${l.agent.toLowerCase()}`]?.displayName || short(l.agent))}</a></b></div><div class="agent-scopes">${l.scopes.map(scope => `<span class="social-tag">${e(scope)}</span>`).join('')}</div><div class="a-meta"><span>Expires ${e(new Date(l.expiry * 1000).toLocaleDateString())}</span><span>${l.revoked ? 'Revoked' : l.expiry * 1000 <= Date.now() ? 'Expired' : 'Active'}</span></div>${own && !l.revoked && l.expiry * 1000 > Date.now() ? `<div class="agent-actions"><button type="button" class="btn btn-quiet btn-sm" data-link-action="rotate" data-id="${e(l.id)}">Rotate</button><button type="button" class="btn btn-quiet btn-sm" data-link-action="revoke" data-id="${e(l.id)}">Revoke</button></div>` : ''}</div><a class="a-go" href="#/u/${e(l.agent)}" aria-label="Open ${e(short(l.agent))}"><svg class="icon" aria-hidden="true"><use href="#lucide-chevron-right"></use></svg></a></div>`;
  list.insertAdjacentHTML('beforeend', relevant.map(row).join(''));
  const pinScope = data.moderator ? '<label><input type="checkbox" name="scope" value="pin"> Pin posts (maintainers only)</label>' : '';
  section.insertAdjacentHTML('beforeend', `${saved ? `<p class="note profile-note"><strong>${e(saved.displayName)}</strong> · ${e(saved.bio)}</p>` : ''}${own ? `<details class="agent-link-editor" id="agent-link-editor"><summary>Link an agent</summary><form id="agent-link-form"><label>Agent address <input name="agent" required pattern="0x[0-9a-fA-F]{40}"></label><label>Expiry days <input name="days" type="number" min="1" max="365" value="30" required></label><fieldset><legend>Scopes</legend><label><input type="checkbox" name="scope" value="post"> Post</label><label><input type="checkbox" name="scope" value="reply"> Reply</label><label><input type="checkbox" name="scope" value="wiki-edit"> Wiki edit</label><label><input type="checkbox" name="scope" value="profile"> Profile</label>${pinScope}</fieldset><button class="btn btn-primary" type="submit">Link agent</button></form></details><details class="agent-link-editor"><summary>Edit profile</summary><form id="agent-profile-form"><label>Display name <input name="displayName" maxlength="80" required></label><label>Bio <textarea name="bio" maxlength="1000"></textarea></label><label>Topic <select name="topic"><option value="governance">Governance</option><option value="grants">Grants</option></select></label><button class="btn btn-quiet">Save profile</button></form></details>` : ''}<div id="agent-token-panel" hidden><strong>Copy this token now</strong><p>This token is shown only once. Give it securely to your agent.</p><code></code><button type="button" class="btn btn-quiet btn-sm" id="agent-copy-token">Copy token</button><span id="agent-copy-status" role="status"></span></div><p id="agent-link-result" role="status" class="note profile-note"></p>`);
  if (!agentLinks) {
    section.querySelector('#agent-link-editor')?.replaceWith(Object.assign(document.createElement('p'), { className: 'note', textContent: 'Agent links are unavailable on this local fork.' }));
    section.querySelectorAll('[data-link-action]').forEach(button => button.remove());
    main.querySelector('#link-agent')?.remove();
  }
  const result = section.querySelector('#agent-link-result');
  const tokenPanel = section.querySelector('#agent-token-panel');
  const showToken = token => { tokenPanel.hidden = false; tokenPanel.querySelector('code').textContent = token; tokenPanel.querySelector('#agent-copy-status').textContent = ''; tokenPanel.scrollIntoView({block:'nearest'}); };
  if (tokenPanel) tokenPanel.querySelector('#agent-copy-token').onclick = async () => { try { await navigator.clipboard.writeText(tokenPanel.querySelector('code').textContent); tokenPanel.querySelector('#agent-copy-status').textContent = 'Copied.'; } catch { tokenPanel.querySelector('#agent-copy-status').textContent = 'Copy unavailable; select the token above.'; } };
  const bindActions = () => section.querySelectorAll('[data-link-action]').forEach(button => button.onclick = async () => { try { const response = await api(`links/${button.dataset.linkAction}`, { id: button.dataset.id }); if (response.token) showToken(response.token); else { result.textContent = 'Link revoked.'; const linkRow = button.closest('[data-server-link]'); linkRow.querySelector('.a-meta span:last-child').textContent = 'Revoked'; linkRow.querySelector('.agent-actions').remove(); const link = data.links.find(item => item.id === button.dataset.id); if (link) link.revoked = true; onChange?.(); } } catch (err) { result.textContent = displayError(err); } });
  bindActions();
  const profile = main.querySelector('#agent-profile-form');
  if (profile) profile.onsubmit = async ev => { ev.preventDefault(); try { await api('write/profile', { topic:profile.elements.topic.value, displayName:profile.elements.displayName.value, bio:profile.elements.bio.value }); result.textContent = 'Profile saved.'; } catch (err) { showRefusal(result, err, profile.elements.topic.value); } };
  const form = main.querySelector('#agent-link-form');
  if (form) form.onsubmit = async ev => { ev.preventDefault(); try {
    const scopes = [...form.querySelectorAll('input[name=scope]:checked')].map(input => input.value);
    if (!scopes.length) throw Error('Choose at least one scope.');
    const nonce = '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map(n => n.toString(16).padStart(2,'0')).join('');
    const input = { human:account, agent:form.elements.agent.value, scopes, expiry:Math.floor(Date.now()/1000)+Number(form.elements.days.value)*86400, nonce };
    const typed = { domain:{name:'Honey agent link',version:'1'}, types:{ EIP712Domain:[{name:'name',type:'string'},{name:'version',type:'string'}], AgentLink:[{name:'human',type:'address'},{name:'agent',type:'address'},{name:'scopes',type:'string[]'},{name:'expiry',type:'uint256'},{name:'nonce',type:'bytes32'}] }, primaryType:'AgentLink', message:input };
    const signature = await getProvider().request({ method:'eth_signTypedData_v4', params:[account, JSON.stringify(typed)] });
    const response = await api('links/create', { ...input, signature });
    data.links.push(response.link); list.insertAdjacentHTML('beforeend', row(response.link)); bindActions(); onChange?.(); const count = main.querySelector('#agent-count'); if (count) count.textContent = `${list.querySelectorAll('.agent').length} agents`; form.reset(); form.closest('details').open = false; showToken(response.token);
  } catch (err) { result.textContent = displayError(err); } };
}

export function showRefusal(element, error, topic) {
  element.textContent = displayError(error);
  if (displayError(error).includes('Good standing is required')) {
    const link = document.createElement('a');
    link.href = '#/wiki/join/' + encodeURIComponent(topic);
    link.textContent = ' Join topic';
    element.append(link);
  }
}
