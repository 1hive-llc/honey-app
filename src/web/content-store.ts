import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSocialFixture } from './social-fixture.js';
import { createWikiFixture, topics } from './wiki-fixture.js';

export type WikiPage = { seedRevision?:number; section?:string; slug:string; topic:import('./wiki-fixture.js').TopicId; title:string; revisions:Array<{revision:number; text:string; author:string; agent:boolean; summary:string; createdAt:number}> };
export type ContentState = {
  proposalDrafts?: Array<{id:string; author:string; title:string; body:string; funding?:{amount:string; beneficiary:string; stable:boolean}}>;
  wikiPages?: Record<string, WikiPage>;
  schemaVersion?: number;
  social: ReturnType<ReturnType<typeof createSocialFixture>['read']>;
  wiki: ReturnType<ReturnType<typeof createWikiFixture>['read']>;
  profiles: Record<string, { displayName: string; bio: string }>;
  votes: Record<string, string[]>;
  downvotes?: Record<string, string[]>;
  publishedDrafts: Record<string, string>;
  drafts: Array<{id:string; human:string; agent:string; linkId:string; topic?:import('./wiki-fixture.js').TopicId; title:string; body:string}>;
  links: Array<{ id: string; human: string; agent: string; scopes: string[]; expiry: number; nonce: string; tokenHash: string; revoked: boolean }>;
};
export function dataDirectory(): string { return process.env.HONEY_APP_DATA_DIR || join(tmpdir(), 'honey-app-state'); }
export function resetContentStore(dir = dataDirectory()): void { rmSync(join(dir, 'state.jsonl'), { force: true }); }
export class StoreCapacity extends Error {}
let warnedUnsupportedSync = false;
export class ContentStore {
  readonly path: string;
  state: ContentState;
  private committed!: ContentState;
  private committedBytes = 0;
  constructor(dir: string | null = dataDirectory(), initial: 'fixture' | 'empty' = 'fixture', private readonly maxBytes = Infinity, fixtureTime?: number) {
    if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.path = dir ? join(dir, 'state.jsonl') : '';
    if (this.path && existsSync(this.path)) {
      const contents = readFileSync(this.path, 'utf8');
      let state: ContentState;
      try { state = JSON.parse(contents); }
      catch { throw new Error(`Unsupported content store format.`); }
      if (!state || typeof state !== 'object' || state.schemaVersion !== 2) throw new Error(`Unsupported content store format.`);
      this.committedBytes = Buffer.byteLength(contents);
      this.state = state;
      this.committed = structuredClone(state);
    } else {
      const sections = Object.fromEntries(Object.entries(topics).map(([id, topic]) => [id, { name: topic.name }]));
      const social = initial === 'fixture' ? createSocialFixture(fixtureTime).read() : { posts: [], topics: sections, participants: {}, humans: {}, agents: {}, config: {}, currentParticipant: null } as unknown as ContentState['social'];
      const wiki = initial === 'fixture' ? createWikiFixture().read() : { topics: sections, participants: {}, rules: '', contributions: [], page: null, navigation: [], tokens: {}, draftPoolRaw: '0', currentParticipant: null } as unknown as ContentState['wiki'];
      this.state = { schemaVersion: 2, social, wiki, wikiPages: {}, profiles: {}, drafts: [], publishedDrafts: {}, votes: initial === 'fixture' ? { pollinator: ['0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'] } : {}, links: [] };
      this.save();
    }
  }
  save(): void {
    if (!this.path) return;
    const temp = `${this.path}.${randomUUID()}.tmp`;
    let bytes: number;
    try {
      const contents = JSON.stringify(this.state);
      bytes = Buffer.byteLength(contents);
      if (bytes > Math.max(this.maxBytes, this.committedBytes)) throw new StoreCapacity();
      const fd = openSync(temp, 'wx', 0o600);
      try { writeFileSync(fd, contents); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temp, this.path);
    } catch (error) {
      rmSync(temp, {force:true});
      if (this.committed) this.state = structuredClone(this.committed);
      throw error;
    }
    this.committedBytes = bytes;
    this.committed = structuredClone(this.state);
    // Rename commits the snapshot. Directory sync failures affect durability, not publication.
    try {
      const dir = openSync(join(this.path, '..'), 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOTSUP' || code === 'EINVAL') {
        if (!warnedUnsupportedSync) console.warn('Content store directory sync is unsupported.');
        warnedUnsupportedSync = true;
      } else console.warn('Content store snapshot published, but directory sync failed.');
    }
  }
}
