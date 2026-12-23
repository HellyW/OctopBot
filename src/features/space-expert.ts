/**
 * Space-builder expert lifecycle (alpha.82): lazily created once,
 * adopted by exact name afterwards — same pattern as the classifier
 * expert. Creation failure returns null; the caller falls back to
 * letting the domain expert implement its own brief so a space
 * request never dead-ends.
 */

import { AgentsApi } from '@/core/api/agents';
import type { HttpClient } from '@/core/api/http';
import type { AgentSummary } from '@/core/api/types';
import { buildExpertCreateBody } from '@/core/expert-create';
import {
  SPACE_EXPERT_NAME,
  buildSpaceExpertRolePrompt,
  isSpaceExpertName,
} from '@/core/space-expert';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { useChatPreferencesStore } from '@/store/chat-preferences-store';

const SPACE_EXPERT_KEY = 'space-builder-expert';

export interface SpaceExpertRecord {
  agentId: string;
  name: string;
  createdAt: number;
}

export async function readSpaceExpertRecord(
  scope: string | null,
): Promise<SpaceExpertRecord | null> {
  if (!scope) return null;
  const raw = await readDataCache<unknown>(scope, SPACE_EXPERT_KEY).catch(() => null);
  if (raw && typeof raw === 'object') {
    const row = raw as Partial<SpaceExpertRecord>;
    if (typeof row.agentId === 'string' && row.agentId) {
      return {
        agentId: row.agentId,
        name: typeof row.name === 'string' ? row.name : SPACE_EXPERT_NAME,
        createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
      };
    }
  }
  return null;
}

export async function ensureSpaceExpert(
  http: HttpClient,
  scope: string | null,
  agents: AgentSummary[],
): Promise<AgentSummary | null> {
  // Configured space builder (alpha.84) wins; stale id falls through.
  const configuredId = useChatPreferencesStore.getState().mainChatSpaceExpertId;
  const configured = configuredId
    ? agents.find(agent => agent.agent_id === configuredId)
    : undefined;
  if (configured) {
    if (scope) {
      void writeDataCache(scope, SPACE_EXPERT_KEY, {
        agentId: configured.agent_id,
        name: configured.name,
        createdAt: Date.now(),
      } satisfies SpaceExpertRecord);
    }
    return configured;
  }
  const record = await readSpaceExpertRecord(scope);
  const recorded = record ? agents.find(agent => agent.agent_id === record.agentId) : undefined;
  if (recorded) return recorded;
  // Id record above wins; name match adopts an already-created expert.
  const existing = agents.find(agent => isSpaceExpertName(agent.name));
  if (existing) {
    if (scope) {
      void writeDataCache(scope, SPACE_EXPERT_KEY, {
        agentId: existing.agent_id,
        name: existing.name,
        createdAt: Date.now(),
      } satisfies SpaceExpertRecord);
    }
    return existing;
  }
  try {
    const api = new AgentsApi(http);
    const created = await api.create(
      buildExpertCreateBody({
        name: SPACE_EXPERT_NAME,
        description: '系统专家：专职构建空间应用，接收其他专家整理的需求简报并实现',
        rolePrompt: buildSpaceExpertRolePrompt(),
      }),
    );
    await api.start(created.agent_id).catch(() => undefined);
    if (scope) {
      void writeDataCache(scope, SPACE_EXPERT_KEY, {
        agentId: created.agent_id,
        name: created.name,
        createdAt: Date.now(),
      } satisfies SpaceExpertRecord);
    }
    return created;
  } catch {
    return null;
  }
}
