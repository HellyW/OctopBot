import type { ExpertCreateBody } from '../expert-create';
import type { HttpClient } from './http';
import { agentPath } from './paths';
import type { AgentStatus, AgentSummary, AgentWelcome, UploadResult } from './types';

export type AgentScope = 'mine' | 'all';

export class AgentsApi {
  constructor(private readonly http: HttpClient) {}

  list(scope: AgentScope = 'mine'): Promise<AgentSummary[]> {
    return this.http.get(`/api/agents?scope=${scope}`);
  }

  get(agentId: string): Promise<AgentSummary> {
    return this.http.get(agentPath(agentId));
  }

  status(agentId: string): Promise<AgentStatus> {
    return this.http.get(`${agentPath(agentId)}/status`);
  }

  start(agentId: string): Promise<void> {
    return this.http.post(`${agentPath(agentId)}/start`);
  }

  stop(agentId: string): Promise<void> {
    return this.http.post(`${agentPath(agentId)}/stop`);
  }

  markRead(agentId: string): Promise<void> {
    return this.http.post(`${agentPath(agentId)}/read`);
  }

  /** A UTF-8 text file of the expert's workspace (`SOUL.md`, …); rejects when it is missing. */
  workspaceFile(agentId: string, path: string): Promise<{ path: string; content: string }> {
    return this.http.get(`${agentPath(agentId)}/workspace/file?path=${encodeURIComponent(path)}`);
  }

  /** Per-expert welcome payload: greeting, quick prompts, routine examples. */
  welcome(agentId: string): Promise<AgentWelcome> {
    return this.http.get(`${agentPath(agentId)}/chat/welcome`);
  }

  /**
   * Uploads a file into the agent workspace `inbound/` (multipart field `file`).
   * Pass a Blob from `localFilePart` — Expo fetch rejects RN `{ uri, name, type }`.
   */
  upload(
    agentId: string,
    file: Blob,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<UploadResult> {
    const form = new FormData();
    form.append('file', file);
    return this.http.postForm(`${agentPath(agentId)}/upload`, form, {
      signal: options.signal,
      // Large images on slow uplinks need more than the 60s default.
      timeoutMs: options.timeoutMs ?? 180_000,
    });
  }

  /**
   * Creates an expert and returns its row. The server loads the runtime
   * before answering (a failed load still returns 201 with `state:"failed"`),
   * so the call gets more time than ordinary JSON requests.
   */
  create(body: ExpertCreateBody): Promise<AgentSummary> {
    return this.http.post('/api/agents', body, { timeoutMs: 60_000 });
  }

  /** Expert market (octop.cloud / SkillHub) search; raw payload, parsed by expert-market. */
  hubExperts(query: string): Promise<unknown> {
    return this.http.get(`/api/experts/hub?q=${encodeURIComponent(query)}`);
  }

  /** Bundled expert library; raw payload, parsed by expert-market. */
  bundledExperts(): Promise<unknown> {
    return this.http.get('/api/experts');
  }

  /** Installs a market expert by slug and returns its agent row. */
  installHubExpert(slug: string, name: string): Promise<AgentSummary> {
    return this.http.post(
      `/api/experts/hub/${encodeURIComponent(slug)}/install`,
      { name },
      { timeoutMs: 60_000 },
    );
  }

  /** Creates an agent from a bundled library expert. */
  createFromExpert(expertId: string, name: string): Promise<AgentSummary> {
    return this.http.post(
      `/api/agents/from-expert/${encodeURIComponent(expertId)}`,
      { name },
      { timeoutMs: 60_000 },
    );
  }

  /** DELETE without throwing — cleanup paths tolerate missing agents. */
  async deleteAgentQuietly(agentId: string): Promise<void> {
    try {
      await this.http.delete(agentPath(agentId));
    } catch {
      // cleanup only
    }
  }
}
