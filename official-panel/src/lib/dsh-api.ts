import type { PublicUser } from './teamApi';

export interface DshProject { id: string; name: string; teamId: string }
export interface DshCatalog {
  ok: true;
  user: { id: string; name: string };
  teams: { id: string; name: string }[];
  memories: DshProject[];
}
export interface DshSession {
  id: string; title: string; cwd?: string; live?: boolean; eligible?: boolean;
  parentSessionId?: string | null; memberName?: string | null;
  provider?: string; model?: string;
}
export type PipelineState = 'not-enabled' | 'queued' | 'running' | 'succeeded' | 'failed';
export interface PipelineReport {
  state: PipelineState; error?: string; updatedAt?: string;
}
export interface DshBinding {
  id: string; sessionId: string; agentId: string; teamId: string; userId: string;
  enabled: boolean; parentSessionId?: string; memberName?: string; title?: string;
  status?: {
    phase?: string; confirmed?: number; pending?: boolean | number;
    lastSync?: string; error?: string;
    pipelines?: Partial<Record<'raw' | 'memory' | 'skill', PipelineReport>>;
  };
}
export interface DshAutoWiki { bindingId: string; wikiId: string | null; state: string; error: string | null }
export interface DshSnapshot {
  ok: true; csrf?: string;
  connector: { online: boolean; lastSeen?: string };
  settings: { credentialConfigured: boolean; agentSelection?: boolean; autoJoinMembers?: boolean };
  sessions: DshSession[]; bindings: DshBinding[]; autoWiki?: DshAutoWiki[];
}
export type AutoWikiState = 'new' | 'waiting' | 'generating' | 'ready' | 'unknown' | 'generation_failed' | 'generation_unconfirmed' | 'retry_waiting' | 'attention';
export function autoWikiStatus(snapshot: DshSnapshot | null, binding: DshBinding | undefined): { state: AutoWikiState | 'unavailable'; error: 'team' | 'conflict' | 'unknown' | 'other' | null } {
  const entry = binding?.enabled && Array.isArray(snapshot?.autoWiki) ? snapshot.autoWiki.find((item) => item?.bindingId === binding.id) : undefined;
  if (!entry) return { state: 'unavailable', error: null };
  const states: string[] = ['new', 'waiting', 'generating', 'ready', 'unknown', 'generation_failed', 'generation_unconfirmed', 'retry_waiting', 'attention'];
  const state = states.includes(entry.state) ? entry.state as AutoWikiState : 'unknown';
  const error = entry.error === 'TEAM_SHARED_UNSAFE' ? 'team' : entry.error === 'RAW_CONFLICT' ? 'conflict' : entry.error === 'UNKNOWN' ? 'unknown' : entry.error ? 'other' : null;
  return { state, error };
}

export interface LocalPanelAuth {
  ok: true;
  auth: { instance_id: string; user_key: string; user: PublicUser };
}

/** Only the desk Cookie/CSRF contract. Official /api/v1 requests keep their stock client. */
export class DshClient {
  private csrf = '';

  async request<T>(path: string, input?: object, bootstrap = false): Promise<T> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    const post = input !== undefined;
    try {
      if (post && !bootstrap && !this.csrf) throw new Error('DSH_SESSION_REQUIRED');
      const response = await fetch(path, {
        method: post ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        headers: {
          accept: 'application/json',
          ...(post ? { 'content-type': 'application/json' } : {}),
          ...(post && this.csrf ? { 'x-memory-csrf': this.csrf } : {}),
        },
        ...(post ? { body: JSON.stringify(input) } : {}), signal: controller.signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.ok !== true) {
        const detail = result?.error?.message;
        throw new Error(typeof detail === 'string' ? detail.slice(0, 800) : `HTTP ${response.status}`);
      }
      return result as T;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async bootstrap(): Promise<DshSnapshot> {
    const result = await this.request<DshSnapshot>('/api/bootstrap', {}, true);
    if (!result.csrf) throw new Error('DSH_SESSION_REQUIRED');
    this.csrf = result.csrf;
    return result;
  }

  catalog(): Promise<DshCatalog> { return this.request('/api/catalog', {}); }
  state(): Promise<DshSnapshot> { return this.request('/api/state'); }
}

export function identityMatches(officialId: string, instanceId: string, catalog: DshCatalog | null): boolean {
  return instanceId === 'default' && !!officialId && officialId === catalog?.user?.id;
}

/** Never infer Memory/Skill success from the legacy raw archive counters. */
export function pipelineState(binding: DshBinding | undefined, kind: 'raw' | 'memory' | 'skill'): PipelineState | 'unknown' {
  if (!binding?.enabled) return 'not-enabled';
  const value = binding.status?.pipelines?.[kind]?.state;
  if (value && ['not-enabled', 'queued', 'running', 'succeeded', 'failed'].includes(value)) return value;
  if (kind !== 'raw') return 'unknown';
  const status = binding.status;
  if (status?.error || status?.phase === 'failed' || status?.phase === 'error') return 'failed';
  if (status?.phase === 'running' || status?.phase === 'syncing') return 'running';
  if (status?.pending || status?.phase === 'waiting' || status?.phase === 'queued') return 'queued';
  // A legacy counter proves earlier raw writes only, not completion of the current queue.
  return 'unknown';
}
