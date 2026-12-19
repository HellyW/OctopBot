/**
 * Semantic recall for main-chat routing — pure vector math and the strict
 * gate that decides when a local embedding match may skip the classifier.
 *
 * The platform layer supplies vectors (Apple NLContextualEmbedding on iOS,
 * nothing elsewhere). Embeddings only *recall*: they understand synonyms the
 * keyword index misses ("挂载又掉了" ≈ rclone/OpenList), but they do not
 * understand negation, responsibility, or multi-intent messages. The gate is
 * therefore deliberately conservative — 宁可兜底不要错分 applies here too:
 * a semantic shortcut needs a high absolute similarity, a clear margin over
 * the runner-up, and (unless the match is overwhelming) agreement from the
 * keyword heuristic. Anything less still goes to the classifier, with the
 * semantic ranking only narrowing the candidate list it has to read.
 */

import type { MainChatRouteDecision, RouteCandidateExpert } from './main-chat';

export type EmbeddingVector = readonly number[];

/** Cosine similarity in [-1, 1]; 0 for empty/mismatched/zero vectors. */
export function cosineSimilarity(a: EmbeddingVector, b: EmbeddingVector): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface SemanticThreadScore {
  threadId: string;
  title: string;
  score: number;
}

export interface SemanticExpertScore {
  agentId: string;
  /** Best profile/thread similarity for this expert. */
  score: number;
  /** Similarity of the expert profile text alone. */
  profileScore: number;
  threads: SemanticThreadScore[];
}

/**
 * Ranks experts by embedding similarity. An expert's score is the better of
 * its profile similarity and its best conversation similarity (discounted:
 * having once discussed a topic is weaker evidence than the remit itself).
 */
export function rankSemanticExperts(
  messageVector: EmbeddingVector,
  experts: readonly {
    agentId: string;
    profileVector: EmbeddingVector | null;
    threads: readonly { threadId: string; title: string; vector: EmbeddingVector | null }[];
  }[],
): SemanticExpertScore[] {
  return experts
    .map(expert => {
      const profileScore = expert.profileVector
        ? cosineSimilarity(messageVector, expert.profileVector)
        : 0;
      const threads = expert.threads
        .filter(thread => thread.vector !== null)
        .map(thread => ({
          threadId: thread.threadId,
          title: thread.title,
          score: cosineSimilarity(messageVector, thread.vector as EmbeddingVector),
        }))
        .sort((a, b) => b.score - a.score);
      const bestThread = threads[0]?.score ?? 0;
      const secondThread = threads[1]?.score ?? 0;
      // Agreement bonus: profile and conversations pointing the same way
      // (or two conversations) is stronger than either alone — the max
      // threw that corroboration away.
      const agreement =
        Math.min(Math.max(profileScore, 0), Math.max(bestThread, 0)) * 0.03 +
        (secondThread > 0.6 ? 0.01 : 0);
      return {
        agentId: expert.agentId,
        score: Math.min(0.99, Math.max(profileScore, bestThread * 0.97) + agreement),
        profileScore,
        threads,
      };
    })
    .sort((a, b) => b.score - a.score);
}

/** Absolute similarity a semantic shortcut must clear. */
export const SEMANTIC_ROUTE_MIN_SCORE = 0.8;
/** Margin over the runner-up expert a semantic shortcut must clear. */
export const SEMANTIC_ROUTE_MIN_MARGIN = 0.06;
/** Overwhelming match: may skip even without keyword agreement. */
export const SEMANTIC_ROUTE_OVERWHELMING_SCORE = 0.88;
export const SEMANTIC_ROUTE_OVERWHELMING_MARGIN = 0.1;
/** Reusing a conversation semantically needs near-duplicate similarity. */
export const SEMANTIC_THREAD_MIN_SCORE = 0.87;
export const SEMANTIC_THREAD_MIN_MARGIN = 0.05;

/**
 * The strict semantic shortcut. Returns a decision only when the embedding
 * match is strong, unambiguous, and corroborated; otherwise null and the
 * caller classifies as before. The default expert never needs a shortcut
 * (it is the fallback anyway), and a thread is reused only on a
 * near-duplicate match — otherwise the expert gets a fresh conversation.
 */
export function semanticRouteDecision(
  ranked: readonly SemanticExpertScore[],
  candidates: readonly RouteCandidateExpert[],
  defaultAgentId: string,
  keywordDecision: MainChatRouteDecision | null,
): MainChatRouteDecision | null {
  const best = ranked[0];
  if (!best || best.agentId === defaultAgentId) return null;
  const candidate = candidates.find(row => row.agentId === best.agentId);
  if (!candidate) return null;
  const runnerUp = ranked[1]?.score ?? 0;
  const margin = best.score - runnerUp;
  const overwhelming =
    best.score >= SEMANTIC_ROUTE_OVERWHELMING_SCORE && margin >= SEMANTIC_ROUTE_OVERWHELMING_MARGIN;
  // Corroboration: the strict heuristic agreeing, or the candidate's own
  // local index score showing concrete remit overlap. Requiring the
  // heuristic *decision* alone almost never fired — it defaults unless
  // overwhelming, which is exactly the case semantic recall exists for.
  const corroborated =
    best.score >= SEMANTIC_ROUTE_MIN_SCORE &&
    margin >= SEMANTIC_ROUTE_MIN_MARGIN &&
    ((keywordDecision !== null && keywordDecision.agentId === best.agentId) ||
      ((candidate.localScore ?? 0) >= 0.55 && (candidate.matched?.length ?? 0) >= 2));
  if (!overwhelming && !corroborated) return null;

  // Thread reuse: only a near-duplicate conversation, clearly ahead of the
  // expert's other conversations, and actually offered as a candidate.
  const offered = new Set(candidate.threads.map(thread => thread.threadId));
  const thread = best.threads[0];
  const threadRunnerUp = best.threads[1]?.score ?? 0;
  const reuse =
    thread !== undefined &&
    offered.has(thread.threadId) &&
    thread.score >= SEMANTIC_THREAD_MIN_SCORE &&
    thread.score - threadRunnerUp >= SEMANTIC_THREAD_MIN_MARGIN
      ? thread
      : null;
  return {
    agentId: best.agentId,
    threadId: reuse?.threadId ?? null,
    reason: reuse ? `本地语义匹配「${reuse.title.slice(0, 24)}」` : `本地语义匹配${candidate.name}`,
    confidence: Math.min(0.99, Math.max(0, best.score)),
    threadConfidence: reuse ? Math.min(0.99, Math.max(0, reuse.score)) : null,
    evidence: null,
    suggestedExpert: null,
    source: 'heuristic',
  };
}

/**
 * Narrows the classifier's roster to the plausible experts: the default
 * (always, for fallback/no-match judgement) plus the top semantic/keyword
 * contenders. A shorter prompt is a faster classification (less prefill)
 * and fewer irrelevant experts to be distracted by. Returns the full list
 * when there is no semantic signal to narrow on.
 */
export function narrowRouterCandidates(
  candidates: readonly RouteCandidateExpert[],
  ranked: readonly SemanticExpertScore[],
  defaultAgentId: string,
  limit = 12,
): RouteCandidateExpert[] {
  if (ranked.length === 0 || candidates.length <= limit) {
    return [...candidates];
  }
  // Weak/flat semantic signal must not hide experts from the classifier:
  // when even the best match is faint, the ranking is noise and the
  // decision model needs the full roster to judge ownership itself.
  if ((ranked[0]?.score ?? 0) < 0.5) {
    return [...candidates];
  }
  const keep = new Set<string>([defaultAgentId]);
  // Keyword contenders first: a concrete local match outranks semantic
  // filler, which previously filled every slot and dropped them.
  const byKeyword = [...candidates].sort((a, b) => (b.localScore ?? 0) - (a.localScore ?? 0));
  for (const row of byKeyword) {
    if (keep.size >= limit) break;
    if ((row.localScore ?? 0) > 0) keep.add(row.agentId);
  }
  for (const row of ranked) {
    if (keep.size >= limit) break;
    keep.add(row.agentId);
  }
  const narrowed = candidates.filter(row => keep.has(row.agentId));
  return narrowed.length > 1 ? narrowed : [...candidates];
}
