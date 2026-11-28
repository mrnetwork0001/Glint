/**
 * The Glint assistant: "Ask Glint" (feature 1) and thread summary + suggested replies (feature 7).
 *
 * `createAssistant` picks the provider once from the environment (Anthropic -> Groq -> RULES, or
 * whatever GLINT_ASSISTANT_PROVIDER forces) and returns two methods. Both are read-only over the
 * AssistantDataPort: the assistant has no trading tool and never sends a message. Both resolve
 * for every upstream failure (they fall back to the deterministic RULES answer and explain why in
 * `note`), so a route handler can await them without a 5xx path for model errors.
 */
import type { GlintCoin } from '../../src/types/glint.ts';
import type { AskAnswer, AssistSource, ThreadAssist } from '../../src/types/glint_plus.ts';
import { askGlint } from './ask_glint.ts';
import { createLlm, type AssistantEnv, type FetchLike } from './llm.ts';
import type { AssistantDataPort } from './ports.ts';
import { summarizeThread } from './thread_assist.ts';

export interface Assistant {
  /** CLAUDE or GROQ when a model is configured, else RULES. */
  readonly provider: AssistSource;
  /** Configured model id, or null for RULES. */
  readonly model: string | null;
  ask(input: { question: string; focusSignalId?: string | null }): Promise<AskAnswer>;
  summarizeThread(input: {
    signalId: string;
    chatId: string;
    chatTitle: string;
    focusText: string;
    direction: 'LONG' | 'SHORT' | 'NEUTRAL';
    coin: GlintCoin;
  }): Promise<ThreadAssist>;
}

export interface CreateAssistantOptions {
  env: AssistantEnv;
  data: AssistantDataPort;
  /** Transport for both providers (tests inject it). Default: global fetch. */
  fetchImpl?: FetchLike;
  /** Epoch ms clock, used for `ms` and message ages. Default Date.now. */
  now?: () => number;
  /** Total budget per question, model requests and tool calls included. Default 12 s. */
  timeoutMs?: number;
  log?: (message: string) => void;
}

export function createAssistant(opts: CreateAssistantOptions): Assistant {
  const llm = createLlm({ env: opts.env, fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs });
  const forced = (opts.env.GLINT_ASSISTANT_PROVIDER ?? '').trim().toLowerCase();
  if (forced && !['claude', '0g', 'zerog', 'groq', 'rules'].includes(forced)) {
    opts.log?.(`[assistant] GLINT_ASSISTANT_PROVIDER="${forced}" is not claude | 0g | groq | rules: using ${llm.provider}`);
  }
  const ctx = {
    data: opts.data,
    llm: llm.client,
    rulesReason: llm.rulesReason,
    now: opts.now ?? Date.now,
    log: opts.log,
  };
  return {
    provider: llm.provider,
    model: llm.model,
    ask: (input) => askGlint(ctx, input),
    summarizeThread: (input) => summarizeThread(ctx, input),
  };
}

export { selectProvider, DEFAULT_ASSIST_TIMEOUT_MS, DEFAULT_CLAUDE_MODEL, DEFAULT_GROQ_CHAT_MODEL, DEFAULT_MAX_TOOL_ROUNDS } from './llm.ts';
export type { AssistantEnv, FetchLike, ProviderSelection } from './llm.ts';
export type { AssistantDataPort } from './ports.ts';
