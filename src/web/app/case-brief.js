// Case brief for the dispute page. Pure rendering over the proposal/decision
// read (`d`) and the jury read (`j`): every sentence states an observed fact or
// an existing rule of the flow. Nothing here signs, previews or fetches.

const closedStates = { Accepted: 'cancelled', Rejected: 'stands', Voided: 'voided' };
const phaseStep = { evidence: 1, commit: 2, vote: 2, appeal: 3, execution: 4 };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/**
 * Losing choices may fund only before the midpoint of the appeal window
 * (DisputeKitClassic LOSER_APPEAL_PERIOD_MULTIPLIER = 5000 basis points).
 * Returns unix seconds as a string, or null when either end is unknown.
 */
export function appealCutoff(start, end) {
  if (!/^\d+$/.test(String(start ?? '')) || !/^\d+$/.test(String(end ?? ''))) return null;
  const a = BigInt(start), b = BigInt(end);
  return b > a ? String(a + (b - a) * 5000n / 10000n) : null;
}

/** Who the connected account is on this case. Roles can overlap on chain. */
export function caseRoles({ connected, account, proposer, challenger, seats }) {
  if (!connected) return [];
  const roles = [];
  if (same(account, proposer)) roles.push('proposer');
  if (same(account, challenger)) roles.push('challenger');
  if (seats > 0) roles.push('keeper');
  return roles.length ? roles : ['observer'];
}

/** Timeline steps with only the dates the chain reported. */
export function caseTimeline({ phase, closed, opened, dates = {}, deadline, cutoff }) {
  const current = closed ? 5 : phaseStep[phase] ?? 1;
  const voteOpened = dates.vote || dates.commit;
  const steps = [
    ['Challenged', opened ? [opened] : []],
    ['Evidence', dates.evidence ? [`Opened ${dates.evidence}`] : []],
    ['Keepers rule', [voteOpened ? `Opened ${voteOpened}` : null, current === 2 && deadline ? (phase === 'commit' ? `Can move to voting after ${deadline}` : `Can be closed after ${deadline}`) : null]],
    ['Appeal window', [dates.appeal ? `Opened ${dates.appeal}` : null, current === 3 && cutoff ? `Losing choices fund before ${cutoff}` : null, current === 3 && deadline ? `Closing allowed from ${deadline}${cutoff ? `, or from ${cutoff} if no choice is fully funded` : ''}` : null, current === 3 && deadline ? 'Stays open until someone closes it' : null]],
    [closed ? 'Resolved' : 'Ruling final', [dates.execution ? `Ruling final ${dates.execution}` : null, dates.settled ? `Keeper rewards settled ${dates.settled}` : null]]
  ];
  return steps.map(([title, notes], index) => ({
    title, notes: notes.filter(Boolean),
    state: index < current || closed ? 'done' : index === current ? 'current' : 'ahead'
  }));
}

/**
 * @returns {{html: string, roles: string[], closed: boolean}}
 */
export function caseBrief(input) {
  const { e, id, kind, label, d, j, connected, account, proposer, amount, canRule, unavailable, caseNumber, date, day, short, ruling, link } = input;
  const { jury, keeper } = j;
  const isDecision = kind === 'votes';
  const subject = isDecision ? 'decision' : 'proposal';
  const Subject = isDecision ? 'Decision' : 'Proposal';
  const href = isDecision ? `#/decisions/${e(id)}` : `#/proposal/${e(id)}`;
  const challenger = d.court?.challenger || null;
  const seats = connected ? jury.seats.length : 0;
  const pending = connected ? jury.seats.filter(seat => !seat.voted).length : 0;
  const roles = caseRoles({ connected, account, proposer, challenger, seats });
  const party = roles.includes('proposer') || roles.includes('challenger');
  const phase = jury.period;
  const voting = phase === 'vote' || phase === 'commit';
  const closedAs = closedStates[d.court?.challengeState];
  const closed = Boolean(closedAs);
  // My activity offers evidence to proposal authors and to active challengers, not
  // to Decision authors acting only as proposer. The SDK refuses after ruling delivery.
  const evidenceRole = !closed && (roles.includes('challenger') || (!isDecision && roles.includes('proposer')));
  const lateEvidence = phase === 'appeal' || phase === 'execution';
  const seatWord = n => `${n} ${String(n) === '1' ? 'seat' : 'seats'}`;
  const total = e(jury.totalSeats);
  const who = address => address ? `<span class="case-party-address" title="${e(address)}">${e(short(address))}</span>${connected && same(address, account) ? ' <b class="case-you">You</b>' : ''}` : '<span class="note">Not available</span>';
  const named = /^(Proposal|Decision) #\d+$/.test(label) ? '' : ` “${e(label)}”`;
  // A full timestamp never breaks in the middle on a narrow screen. Applied to escaped text only.
  const stamp = html => html.replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/g, when => `<span class="case-when">${when}</span>`);
  const subjectLink = `<a class="textlink" href="${href}">${Subject} #${e(id)}${named}</a>`;

  // Role: participant, Keeper or observer, and what that role may do here.
  const seatText = `${seats} of ${total} ${jury.totalSeats === '1' ? 'seat' : 'seats'}`;
  const roleNames = { proposer: `You made this ${subject}`, challenger: `You challenged this ${subject}`, keeper: `You are a Keeper on this case with ${seatText}`, observer: 'You are following this case' };
  const roleTitle = !connected ? 'You are viewing this case without a wallet'
    : roles.map((role, index) => index ? roleNames[role].replace(/^You /, 'you ') : roleNames[role]).join(' and ');
  const may = [];
  if (!connected && !closed) may.push('Connect a wallet to see whether you are a party or a drawn Keeper.');
  if (party) may.push(closed ? 'You were a party to this case.'
    : !evidenceRole ? 'Only the challenger can add evidence to a Decision case here.'
    : lateEvidence ? 'Voting has closed, so Keepers no longer consider new evidence. My activity may still accept it until the Disputes ruling is delivered.'
    : 'As a party you can add evidence. Keepers can only consider it before voting closes.');
  if (roles.includes('keeper')) {
    may.push(closed || !voting ? (pending ? '' : 'Your ruling is cast.')
      : !pending ? 'Your ruling is recorded.'
      : canRule ? `Your ruling is needed for ${seatWord(pending)}.`
      : unavailable ? 'Your ruling is due, but it cannot be cast here.' : 'Your ruling is due.');
  }
  const jump = !closed && canRule && pending ? '<button class="btn btn-primary case-jump" type="button" data-case-jump="#ballot-form">Go to your ruling</button>' : '';
  const involved = party || roles.includes('keeper');
  const role = `<div class="case-role${involved ? '' : ' case-role-quiet'}" data-case-roles="${e(roles.join(' ') || 'guest')}">${involved ? `<b>${e(roleTitle)}</b>` : ''}${may.filter(Boolean).map(text => `<p>${e(text)}</p>`).join('')}${jump}</div>`;

  // What happened and the disputed action.
  const opened = day(d.challengeOpenedAt);
  const happened = `${challenger ? `${who(challenger)} challenged` : `A member challenged`} ${subjectLink}${opened ? ` on ${e(opened)}` : ''}. The challenge went to Disputes as ${e(caseNumber)}.`;
  const action = amount ? `${Subject} #${e(id)} asks for ${e(amount)}.` : '';

  // Outcome or ruling so far. A ruling is only named once voting has closed.
  const votingClosed = closed || phase === 'appeal' || phase === 'execution' || Boolean(keeper?.settled);
  const ruled = votingClosed && keeper?.ruling ? (keeper.ruling.tied ? 'The rulings were tied' : ruling(keeper.ruling.choice)) : '';
  const closedText = { cancelled: `${Subject} #${id} is cancelled.`, stands: `${Subject} #${id} stands.`, voided: `Voided: ${Subject} #${id} stands.` }[closedAs];
  const settledOn = date(keeper?.dates?.settled);
  const outcome = closed ? `<section class="case-brief-block case-outcome" aria-labelledby="case-outcome-title"><h2 id="case-outcome-title">Outcome</h2><p class="case-outcome-line"><b>${e(closedText)}</b></p>${ruled ? `<p>Keepers ruled: ${e(ruled.toLowerCase())}.</p>` : ''}${settledOn ? `<p class="note">${stamp(e(`Keeper rewards settled ${settledOn}.`))}</p>` : ''}</section>` : '';

  // Consequence of each ruling, in the terms the ballot and the proposal page already use.
  const consequence = closed ? '' : `<section class="case-brief-block" aria-labelledby="case-consequence-title"><h2 id="case-consequence-title">What the ruling changes</h2><ul class="case-consequences"><li><b>${e(ruling('2'))}</b><span>The challenge fails.</span></li><li><b>${e(ruling('1'))}</b><span>The challenge succeeds.</span></li><li><b>${e(ruling('0'))}</b><span>Ruling 0: Keepers refused to rule or the vote tied. The challenge is voided.</span></li></ul></section>`;

  // Open case: where it stands leads, in the same type as a resolved outcome. No ruling is named before voting closes.
  const decides = `whether the ${subject} stands or is cancelled.`;
  const standingNow = {
    evidence: ['Not decided yet.', `Evidence is open. Keepers will rule on ${decides}`],
    commit: ['Not decided yet.', `Keepers are committing private rulings on ${decides}`],
    vote: ['Not decided yet.', `Keepers are ruling on ${decides}`],
    appeal: ['Not final yet.', 'Voting has closed and the appeal window is open.'],
    execution: ['Ruling final, challenge still open.', `${ruled ? '' : 'The ruling is not shown. '}The ruling is not applied until the Agreement challenge is resolved.`]
  }[phase] || ['Not decided yet.', `Keepers decide ${decides}`];
  const rulingSoFar = ruled ? `<p class="case-ruling-so-far"><b>${phase === 'execution' ? 'Final ruling' : 'Ruling so far'}:</b> ${e(ruled.toLowerCase())}${phase === 'appeal' ? ', unless funding changes it' : ''}.</p>` : '';
  const standing = closed ? '' : `<section class="case-brief-block case-standing" aria-labelledby="case-standing-title"><h2 id="case-standing-title">Where it stands</h2><p class="case-standing-line"><b>${e(standingNow[0])}</b></p>${phase === 'execution' ? rulingSoFar : ''}${standingNow[1] ? `<p>${e(standingNow[1])}</p>` : ''}${phase === 'execution' ? '' : rulingSoFar}</section>`;

  // Next decision and who may make it. Reward settlement, ruling delivery and
  // Agreement resolution are separate steps; the case page names the ones the
  // chain currently allows next to their controls (data-case-actions-note).
  const deadline = date(j.timing?.timeThreshold);
  const cutoffRaw = phase === 'appeal' ? appealCutoff(keeper?.dates?.appeal, j.timing?.timeThreshold) : null;
  const cutoff = date(cutoffRaw);
  const funded = phase === 'appeal' && Array.isArray(j.timing?.fundedChoices) ? j.timing.fundedChoices : null;
  const seatsTotal = seatWord(jury.totalSeats);
  const steps = 'Settling Keeper rewards, delivering the Disputes ruling and resolving the Agreement challenge are separate steps. Anyone can take each one once the chain allows it.';
  const appealOutcome = !funded ? 'Honey could not read which choices are fully funded.'
    : funded.length === 0 ? `No choice is fully funded yet.${cutoff ? ` If none is fully funded by ${cutoff}, the window can be closed from then and the current ruling stands.` : ''}`
    : funded.length === 1 ? `${ruling(funded[0])} is fully funded. If no other choice is fully funded before the window closes, that choice becomes the ruling, even if Keepers ruled otherwise.`
    : 'Two choices are fully funded, so the case goes to a new round with new Keepers.';
  const next = closed
    ? [keeper && !keeper.settled ? 'Keeper rewards may still need settling.' : '', keeper && !keeper.settled ? 'Anyone can settle Keeper rewards when the case allows it. Settling can release or penalize the stake held for this case.' : '']
    : phase === 'commit' ? [`${seatsTotal} are drawn; one Keeper can hold several. Rulings are committed privately first.${deadline ? ` Voting can open after ${deadline}, or sooner once every seat has committed.` : ' Voting can open once every seat has committed or the commit period ends.'}`, 'Only drawn Keepers rule. Rulings on this case are committed privately until the reveal period, so no count is shown.']
    : voting ? [`${seatsTotal} are drawn; one Keeper can hold several.${deadline ? ` Voting can be closed after ${deadline}, or sooner once every seat has voted.` : ''}`, `Only drawn Keepers rule.${jury.hiddenVotes ? ' Rulings on this case are committed privately until the reveal period, so no count is shown.' : ''}`]
    : phase === 'appeal' ? [`Appeal window: losing choices must be fully funded${cutoff ? ` before ${cutoff}` : ' in the first half of the window'}. Anyone may close the window from ${deadline || 'its end'}${cutoff ? `, or from ${cutoff} if no choice is fully funded by then` : ', or after its first half if no choice is fully funded'}. It stays open until someone closes it, so it can close later.`, 'Anyone can fund an appeal, but funding is not available in this app.']
    : phase === 'execution' ? [keeper?.settled ? 'The ruling is final and Keeper rewards are settled. The ruling may still need delivering and the Agreement challenge resolving.' : 'The ruling is final.', steps]
    : ['Keepers are drawn and voting opens.', isDecision ? 'The challenger can add evidence now.' : 'The proposer and the challenger can add evidence now.'];
  const nextMore = !closed && phase === 'appeal' ? `<p>${stamp(e(appealOutcome))}</p>` : '';
  const partyLink = evidenceRole && !lateEvidence ? '<p><a class="textlink" href="#/activity">Add evidence from My activity</a></p>' : '';
  const nextBlock = `<section class="case-brief-block case-next" aria-labelledby="case-next-title"><h2 id="case-next-title"${next[0] ? '' : ' hidden'}>${closed ? 'What is left' : 'What happens next'}</h2>${next[0] ? `<p>${stamp(e(next[0]))}</p>` : ''}${nextMore}${next[1] ? `<p class="note"><b>Who can act:</b> ${e(next[1])}</p>` : ''}<p class="note" data-case-actions-note hidden></p>${partyLink}</section>`;

  // Parties.
  const idRow = (name, address) => address ? `<div><dt>${name}</dt><dd>${e(address)}</dd></div>` : '';
  const ids = proposer || challenger ? `<details class="case-ids"><summary>Full addresses</summary><dl>${idRow('Proposer', proposer)}${idRow('Challenger', challenger)}</dl></details>` : '';
  const parties = `<section class="case-brief-block" aria-labelledby="case-parties-title"><h2 id="case-parties-title">Parties</h2><dl class="case-parties"><div><dt>Proposer</dt><dd>${who(proposer)}</dd></div><div><dt>Challenger</dt><dd>${who(challenger)}</dd></div><div><dt>Keepers</dt><dd>${total} ${jury.totalSeats === '1' ? 'seat' : 'seats'}${seats ? ` · you hold ${seats}` : ''}</dd></div></dl>${ids}</section>`;

  // Timeline and deadlines.
  const stepDates = Object.fromEntries(Object.entries(keeper?.dates || {}).map(([name, raw]) => [name, date(raw)]).filter(([, value]) => value));
  const timelineSteps = caseTimeline({ phase, closed, opened, dates: stepDates, deadline, cutoff });
  const stateLabel = { done: 'Done', current: 'Now', ahead: 'Later' };
  const timeline = `<section class="case-brief-block" aria-labelledby="case-timeline-title"><h2 id="case-timeline-title">Timeline</h2><ol class="case-timeline">${timelineSteps.map(step => `<li data-state="${step.state}"${step.state === 'current' ? ' aria-current="step"' : ''}><div class="case-timeline-step"><b>${e(step.title)}</b> <span class="case-timeline-state">${stateLabel[step.state]}</span></div>${step.notes.length ? `<div class="case-timeline-notes">${step.notes.map(note => `<small>${stamp(e(note))}</small>`).join('')}</div>` : ''}</li>`).join('')}</ol></section>`;

  // Evidence, attributed to the party that sent it.
  // A link Honey will not open is never rendered, but its absence is stated: nothing about it is shown.
  const sent = Array.isArray(j.evidence?.items) ? j.evidence.items : [];
  const items = sent.flatMap(item => {
    if (!item) return [];
    const target = link(item.uri);
    if (!target) return [];
    const from = same(item.submitter, challenger) ? 'the challenger' : same(item.submitter, proposer) ? 'the proposer' : item.submitter ? short(item.submitter) : '';
    let host = ''; try { const url = new URL(target); host = url.protocol === 'ipfs:' ? 'IPFS' : url.host; } catch { host = ''; }
    return [`<li><a class="textlink evidence-reference" href="${e(target)}" rel="noopener noreferrer" target="_blank">${e(String(item.uri))} ↗</a><span class="case-evidence-meta">${from ? `<span class="note">From ${e(from)}</span>` : ''}${host ? `<span class="case-evidence-host">${e(host)}</span>` : ''}</span></li>`];
  });
  const omitted = sent.length > items.length ? 'Some evidence links could not be shown.' : '';
  const unread = j.evidence?.status === 'unavailable' ? 'Evidence links are unavailable. Reload to try again.' : j.evidence?.status !== 'complete' ? 'Evidence links may be incomplete.' : '';
  // "None added" is only said when the read was complete and the list is truly empty.
  const evidenceNote = unread || omitted ? `<p class="note case-caveat"${omitted ? ' data-case-evidence-omitted' : ''}>${[unread, omitted].filter(Boolean).join(' ')}</p>`
    : items.length ? '' : '<p class="note">No evidence links have been added.</p>';
  const evidence = `<section class="case-brief-block" aria-labelledby="case-evidence-title"><h2 id="case-evidence-title">Evidence</h2>${evidenceNote}${items.length ? `<ul class="case-evidence-list">${items.join('')}</ul>` : ''}</section>`;

  const happenedBlock = `<section class="case-brief-block case-happened" aria-labelledby="case-happened-title"><h2 id="case-happened-title">What happened</h2><p>${happened}</p>${action ? `<p>${action}</p>` : ''}</section>`;
  // Resolved: the outcome leads and the record follows. Open: the connected party or Keeper's
  // duty leads, then where the case stands, the challenge, what comes next and the evidence. Guests and observers
  // keep a quiet slot at the end (the case-actions jump is appended there).
  const lead = involved ? role : '', tail = involved ? '' : role;
  const html = closed
    ? `<div class="case-brief" data-case-closed>${outcome}${lead}${happenedBlock}${evidence}${parties}${timeline}${nextBlock}${tail}</div>`
    : `<div class="case-brief">${lead}${standing}${happenedBlock}${nextBlock}${evidence}${consequence}${parties}${timeline}${tail}</div>`;
  return { html, roles, closed };
}
