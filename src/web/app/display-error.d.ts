export function displayError(error: unknown, fallback?: string): string;
export function planError(error: unknown): Error & { code?: string };
