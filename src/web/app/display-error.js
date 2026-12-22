/** Keep runtime exceptions out of user-facing messages. */
export function displayError(error, fallback = 'Could not complete that action. Try again.') {
  if (!error || (error instanceof Error && error.constructor !== Error)) return fallback;
  const message=typeof error.message === 'string' ? error.message : '';
  if (!message || /cannot read properties|is not a function|is not defined|cannot access .* before initialization|cannot convert .* to a bigint/i.test(message)) return fallback;
  return message;
}

/** A plan that could not be checked never reaches the wallet. Say so without repeating what the failed request reported. */
export function planError(error) {
  if (typeof error?.code === 'string' && error.code !== 'unavailable') return error;
  const refusal = Error('We couldn’t check the remaining steps. No new transaction was sent.');
  refusal.code = 'plan-unavailable';
  return refusal;
}
