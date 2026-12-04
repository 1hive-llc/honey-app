/** Keep runtime exceptions out of user-facing messages. */
export function displayError(error, fallback = 'Could not complete that action. Try again.') {
  if (!error || (error instanceof Error && error.constructor !== Error)) return fallback;
  const message=typeof error.message === 'string' ? error.message : '';
  if (!message || /cannot read properties|is not a function|is not defined|cannot access .* before initialization|cannot convert .* to a bigint/i.test(message)) return fallback;
  return message;
}
