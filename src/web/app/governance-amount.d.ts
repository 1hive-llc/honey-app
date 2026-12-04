export function formatGovernanceAmount(value: unknown, token: {symbol: string; decimals: number} | null | undefined, formatExactAmount: (value: unknown, token: {symbol: string; decimals: number} | null | undefined) => {text: string; title: string}): {text: string; title: string};
export function supportChange(current: bigint, selected: bigint | null | undefined, symbol: string, pretty: (value: bigint) => string, exact: (value: bigint) => string): {text: string; title: string};
export function neededSupportRaw(read: {stakedTokens?: unknown; extraSupportNeeded?: unknown; neededShare?: unknown; effectiveSupplyRaw?: unknown}): bigint | null;
export function supportBuildTime(decay: unknown, base: unknown): string;
