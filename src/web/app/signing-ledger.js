// A confirmed step never moves backwards; retries apply only to the failed step.
const transitions = {
  pending: new Set(['waiting-wallet', 'confirming', 'done', 'failed']),
  'waiting-wallet': new Set(['confirming', 'done', 'failed']),
  confirming: new Set(['done', 'failed']),
  failed: new Set(['failed', 'pending', 'waiting-wallet', 'confirming', 'done']),
  done: new Set(['done']),
};
export function transitionStep(step, state, details = {}) {
  if (!transitions[step.state]?.has(state)) throw Error(`Invalid signing step transition: ${step.state} → ${state}`);
  if (state === 'done' && !details.receipt && !step.receipt) throw Error('A checked receipt is required to finish a step.');
  return {...step, ...details, state, error: state === 'failed' ? details.error : undefined};
}

// Only a fresh plan that exactly matches a non-empty suffix can establish that
// earlier prerequisites are no longer needed. It does not establish receipts.
export function reconcileBatch(partial, original, remaining) {
  if (!partial || ![200,400,500,600].includes(partial.status) || !Array.isArray(original) || !original.length || !Array.isArray(remaining) || !remaining.length || remaining.length > original.length) return null;
  const key = call => JSON.stringify([call.intent, String(call.to || '').toLowerCase(), String(call.data || '').toLowerCase()]);
  const offset = original.length - remaining.length;
  if (!remaining.every((call,index) => key(call) === key(original[offset + index]))) return null;
  return {satisfied:offset};
}
