export type CaseRole = 'proposer' | 'challenger' | 'keeper' | 'observer';
export function caseRoles(input: { connected: boolean; account?: string | null; proposer?: string | null; challenger?: string | null; seats: number }): CaseRole[];
export function caseTimeline(input: { phase?: string | null; closed: boolean; opened?: string | null; dates?: Record<string, string>; deadline?: string | null; cutoff?: string | null }):
  { title: string; notes: string[]; state: 'done' | 'current' | 'ahead' }[];
export function appealCutoff(start: unknown, end: unknown): string | null;
export function caseBrief(input: Record<string, unknown>): { html: string; roles: CaseRole[]; closed: boolean };
