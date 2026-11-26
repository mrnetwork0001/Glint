/**
 * Language-model provider layer for the Glint assistant (Ask Glint + thread summary).
 *
 * What is real here:
 *  - CLAUDE: the Anthropic Messages API through the official SDK (`@anthropic-ai/sdk`), with tool
 *    use. Key `ANTHROPIC_API_KEY`, model `GLINT_ASSISTANT_MODEL` (default `claude-opus-5-5`).
 *  - GROQ: Groq's OpenAI-compatible chat completions with tool calling. Key `GROQ_API_KEY` (the
 *    same key server/voice/stt.ts uses for Whisper), model `GLINT_GROQ_CHAT_MODEL`.
 *  - ZEROG: the 0G Compute router's OpenAI-compatible chat completions, which serve Claude and
 *    other models with tool calling. Key `ZEROG_API_KEY`, model `GLINT_ZEROG_MODEL`.
 *  - RULES: no model. Nothing in this file answers for a model: with no key, or after any
 *    upstream failure, `complete()` reports the failure and the caller answers deterministically
 *    and labels the result `RULES`.
 *
 * Selection order: Anthropic -> 0G -> Groq -> RULES. `GLINT_ASSISTANT_PROVIDER` = claude | 0g |
 * groq | rules
 * forces one (a forced provider without its key resolves to RULES and says why).
 *
 * Safety properties this layer enforces:
 *  - The model can only call the tools it is handed, and the assistant only ever hands it the
 *    READ-ONLY AssistantDataPort methods. There is no trading tool, by design.
 *  - The tool loop is bounded (4 tool rounds) and the whole call has one wall-clock deadline
 *    (12 s by default) that also covers tool execution.
 *  - `complete()` never throws for upstream failures: it returns `{ ok: false, error, ... }`.
 *
 * Tests inject the transport through `fetchImpl` (handed to the Anthropic SDK as its `fetch`
 * option and used directly for Groq), so no test touches the network.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { AssistSource } from '../../src/types/glint_plus.ts';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type AssistantEnv = Record<string, string | undefined>;

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';
/**
 * Checked against Groq's model and deprecation pages on 2026-11-25: a production model with tool
 * use and JSON object mode, and not scheduled for shutdown (`llama-3.3-70b-versatile` is listed
 * there as shut down on 2026-08-16 with this model as its replacement). It does not make
 * parallel tool calls, so each tool round carries one call. Override with GLINT_GROQ_CHAT_MODEL.
 */
export const DEFAULT_GROQ_CHAT_MODEL = 'openai/gpt-oss-120b';

/**
 * Default model on the 0G Compute router. Its public catalog (GET /v1/models, read 2026-11-26)
 * lists this id with `tools` and `tool_choice`; a live tool-call round trip was checked the same
 * day. A small, fast model suits a heads-up display. Override with GLINT_ZEROG_MODEL.
 */
export const DEFAULT_ZEROG_MODEL = 'claude-haiku-5.5';
export const ZEROG_CHAT_COMPLETIONS_URL = 'https://router-api.0g.ai/v1/chat/completions';

export const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com';
export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';

/** One deadline for the whole question: every model request plus every tool call. */
export const DEFAULT_ASSIST_TIMEOUT_MS = 12_000;
/**
 * The model may ask for tools in at most this many rounds. A request after the last round must
 * be the answer; if it asks for tools again the call fails with TOOL_LOOP_LIMIT.
 */
export const DEFAULT_MAX_TOOL_ROUNDS = 4;

/**
 * Thinking is always on for current Claude models and counts toward `max_tokens`, so this leaves
 * room for it even though the visible answer is three short lines.
 */
export const CLAUDE_MAX_TOKENS = 8_000;
/** Short tool tasks read on a HUD: `low` keeps time to first token down. Set explicitly because the default differs per model. */
export const CLAUDE_EFFORT = 'low';
/**
 * Server-side refusal fallback: when a safety classifier declines a request, the API re-runs it
 * on the model Anthropic recommends for that refusal category instead of returning the refusal.
 * Models without fallback support run the request alone, so this is safe for any model id.
 */
export const CLAUDE_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export const GROQ_MAX_COMPLETION_TOKENS = 2_048;
export const GROQ_TEMPERATURE = 0.2;

// ---------------------------------------------------------------------------
// Provider selection
// ---------------------------------------------------------------------------

export interface ProviderSelection {
  provider: AssistSource;
  /** Model id that will be requested, or null for RULES. */
  model: string | null;
  /** Why no model is used (only when provider is RULES), phrased for a `note`. */
  rulesReason: string | null;
}

const clean = (value: string | undefined): string => (value ?? '').trim();

/** Pure: which provider the environment selects, and why when it is RULES. */
export function selectProvider(env: AssistantEnv): ProviderSelection {
  const anthropicKey = clean(env.ANTHROPIC_API_KEY);
  const groqKey = clean(env.GROQ_API_KEY);
  const zerogKey = clean(env.ZEROG_API_KEY);
  const zerog: ProviderSelection = {
    provider: 'ZEROG',
    model: clean(env.GLINT_ZEROG_MODEL) || DEFAULT_ZEROG_MODEL,
    rulesReason: null,
  };
  const claude: ProviderSelection = {
    provider: 'CLAUDE',
    model: clean(env.GLINT_ASSISTANT_MODEL) || DEFAULT_CLAUDE_MODEL,
    rulesReason: null,
  };
  const groq: ProviderSelection = {
    provider: 'GROQ',
    model: clean(env.GLINT_GROQ_CHAT_MODEL) || DEFAULT_GROQ_CHAT_MODEL,
    rulesReason: null,
  };
  const rules = (rulesReason: string): ProviderSelection => ({ provider: 'RULES', model: null, rulesReason });

  const forced = clean(env.GLINT_ASSISTANT_PROVIDER).toLowerCase();
  if (forced === 'rules') return rules('GLINT_ASSISTANT_PROVIDER=rules');
  if (forced === 'claude') {
    return anthropicKey ? claude : rules('GLINT_ASSISTANT_PROVIDER=claude but ANTHROPIC_API_KEY is not set');
  }
  if (forced === '0g' || forced === 'zerog') {
    return zerogKey ? zerog : rules('GLINT_ASSISTANT_PROVIDER=0g but ZEROG_API_KEY is not set');
  }
  if (forced === 'groq') {
    return groqKey ? groq : rules('GLINT_ASSISTANT_PROVIDER=groq but GROQ_API_KEY is not set');
  }
  // Unset (or an unknown value): Anthropic first, then 0G, then Groq, then no model.
  if (anthropicKey) return claude;
  if (zerogKey) return zerog;
  if (groqKey) return groq;
  return rules('No AI key configured');
}

// ---------------------------------------------------------------------------
// Provider-neutral request / result
// ---------------------------------------------------------------------------

/** A tool the model may call. `run` must be read-only. */
export interface LlmTool {
  name: string;
  description: string;
  /** JSON Schema of the input object. */
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
  /** Returns a JSON-serializable value. Throwing reports an error result to the model. */
  run(input: Record<string, unknown>): Promise<unknown>;
}

export interface LlmRequest {
  system: string;
  user: string;
  tools?: readonly LlmTool[];
  /**
   * Ask for a JSON object. Claude gets it as a structured-output schema (`output_config.format`),
   * Groq as JSON object mode. The caller still validates the result.
   */
  jsonSchema?: Record<string, unknown>;
}

export type LlmErrorCode =
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'REFUSAL'
  | 'TOOL_LOOP_LIMIT'
  | 'TRUNCATED'
  | 'EMPTY_ANSWER'
  | 'BAD_RESPONSE';

export interface LlmSuccess {
  ok: true;
  text: string;
  /** The model that produced the answer (a refusal fallback can differ from the requested one). */
  model: string;
  /** Tools that were run, in call order. */
  toolsUsed: string[];
  /** Model requests made. */
  requests: number;
}

export interface LlmFailure {
  ok: false;
  error: LlmErrorCode;
  status?: number;
  /** Short diagnostic for the server log. Never contains the API key. */
  detail: string;
  toolsUsed: string[];
  requests: number;
}

export type LlmResult = LlmSuccess | LlmFailure;

export interface LlmClient {
  readonly provider: Exclude<AssistSource, 'RULES'>;
  readonly model: string;
  readonly timeoutMs: number;
  readonly maxToolRounds: number;
  complete(request: LlmRequest): Promise<LlmResult>;
}

export interface LlmSetup extends ProviderSelection {
  /** Null when the provider is RULES. */
  client: LlmClient | null;
}

export interface CreateLlmOptions {
  env: AssistantEnv;
  fetchImpl?: FetchLike;
  /** Total budget per `complete()` call. Default 12 s. */
  timeoutMs?: number;
  maxToolRounds?: number;
}

export function createLlm(opts: CreateLlmOptions): LlmSetup {
  const selection = selectProvider(opts.env);
  const shared = {
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? DEFAULT_ASSIST_TIMEOUT_MS,
    maxToolRounds: opts.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS,
  };
  if (selection.provider === 'CLAUDE' && selection.model) {
    const client = createClaudeClient({
      ...shared,
      apiKey: clean(opts.env.ANTHROPIC_API_KEY),
      model: selection.model,
      baseURL: clean(opts.env.ANTHROPIC_BASE_URL) || ANTHROPIC_DEFAULT_BASE_URL,
    });
    return { ...selection, client };
  }
  if (selection.provider === 'ZEROG' && selection.model) {
    const client = createOpenAiCompatibleClient(
      { ...shared, apiKey: clean(opts.env.ZEROG_API_KEY), model: selection.model },
      // The router forwards to different model families; send only fields its catalog lists for
      // every tool-capable model. JSON answers are requested in the prompt and validated by the caller.
      { provider: 'ZEROG', url: clean(opts.env.ZEROG_BASE_URL) || ZEROG_CHAT_COMPLETIONS_URL, extraBody: { max_tokens: GROQ_MAX_COMPLETION_TOKENS }, jsonMode: false },
    );
    return { ...selection, client };
  }
  if (selection.provider === 'GROQ' && selection.model) {
    const client = createGroqClient({ ...shared, apiKey: clean(opts.env.GROQ_API_KEY), model: selection.model });
    return { ...selection, client };
  }
  return { ...selection, client: null };
}

/** "Claude request failed (HTTP 529)" style fragment for a `note`. No trailing period. */
export function describeLlmFailure(client: Pick<LlmClient, 'provider' | 'timeoutMs' | 'maxToolRounds'>, failure: LlmFailure): string {
  const name = providerName(client.provider);
  switch (failure.error) {
    case 'HTTP_ERROR':
      return `${name} request failed (HTTP ${failure.status ?? 'error'})`;
    case 'TIMEOUT':
      return `${name} timed out after ${Math.round(client.timeoutMs / 100) / 10} s`;
    case 'NETWORK_ERROR':
      return `${name} request failed (network error)`;
    case 'REFUSAL':
      return `${name} declined the request`;
    case 'TOOL_LOOP_LIMIT':
      return `${name} did not finish within ${client.maxToolRounds} tool rounds`;
    case 'TRUNCATED':
      return `${name} ran out of output tokens`;
    case 'EMPTY_ANSWER':
      return `${name} returned no text`;
    case 'BAD_RESPONSE':
      return `${name} returned an unreadable response`;
  }
}

export function providerName(provider: Exclude<AssistSource, 'RULES'>): string {
  return provider === 'CLAUDE' ? 'Claude' : provider === 'ZEROG' ? '0G' : 'Groq';
}

// ---------------------------------------------------------------------------
// Tool execution (shared by both providers)
// ---------------------------------------------------------------------------

interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

interface ToolOutcome {
  id: string;
  name: string;
  /** JSON text handed back to the model. */
  content: string;
  isError: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const short = (text: string, max = 200): string => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** Rejects as soon as the deadline fires, so a slow tool cannot outlive the budget. */
function withDeadline<T>(work: Promise<T>, deadline: AbortSignal): Promise<T> {
  if (deadline.aborted) return Promise.reject(deadline.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(deadline.reason);
    deadline.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => deadline.removeEventListener('abort', onAbort));
  });
}

/**
 * Runs every tool call of one round concurrently. A missing tool or a failing tool becomes an
 * error result for the model (never an exception); only the deadline aborts the round.
 */
async function runToolCalls(
  calls: readonly ToolCall[],
  tools: readonly LlmTool[],
  toolsUsed: string[],
  deadline: AbortSignal,
): Promise<ToolOutcome[]> {
  return Promise.all(
    calls.map(async (call): Promise<ToolOutcome> => {
      const tool = tools.find((t) => t.name === call.name);
      if (!tool) {
        const content = JSON.stringify({ error: 'UNKNOWN_TOOL', message: `There is no tool named ${short(call.name, 60)}.` });
        return { id: call.id, name: call.name, content, isError: true };
      }
      toolsUsed.push(tool.name); // runs synchronously per call, so this keeps the model's call order
      try {
        const value = await withDeadline(tool.run(isRecord(call.input) ? call.input : {}), deadline);
        return { id: call.id, name: tool.name, content: JSON.stringify(value ?? null), isError: false };
      } catch (err) {
        if (deadline.aborted) throw err;
        const content = JSON.stringify({ error: 'TOOL_FAILED', message: short(errorMessage(err), 160) });
        return { id: call.id, name: tool.name, content, isError: true };
      }
    }),
  );
}

const isAbort = (err: unknown): boolean =>
  err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');

// ---------------------------------------------------------------------------
// Anthropic (official SDK, Messages API, manual bounded tool loop)
// ---------------------------------------------------------------------------

interface ProviderOptions {
  apiKey: string;
  model: string;
  fetchImpl?: FetchLike;
  timeoutMs: number;
  maxToolRounds: number;
}

type ClaudeMessage = Anthropic.Beta.BetaMessageParam;

function classifyClaudeError(err: unknown, deadline: AbortSignal): Pick<LlmFailure, 'error' | 'status' | 'detail'> {
  // Most specific first: in this SDK the connection errors are subclasses of APIError.
  if (deadline.aborted || err instanceof Anthropic.APIUserAbortError || err instanceof Anthropic.APIConnectionTimeoutError) {
    return { error: 'TIMEOUT', detail: 'deadline reached' };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { error: 'NETWORK_ERROR', detail: short(err.message) };
  }
  if (err instanceof Anthropic.APIError) {
    return { error: 'HTTP_ERROR', status: err.status, detail: short(err.message) };
  }
  return { error: 'BAD_RESPONSE', detail: short(errorMessage(err)) };
}

export function createClaudeClient(opts: ProviderOptions & { baseURL?: string }): LlmClient {
  const { model, timeoutMs, maxToolRounds, fetchImpl } = opts;
  const client = new Anthropic({
    // Explicit key and base URL: nothing is picked up from the process environment behind the
    // injected `env`.
    apiKey: opts.apiKey,
    baseURL: opts.baseURL ?? ANTHROPIC_DEFAULT_BASE_URL,
    timeout: timeoutMs,
    // The wearer is waiting on a HUD: a failed request falls straight back to RULES instead of
    // sleeping through a backoff (or a long retry-after) inside the 12 s budget.
    maxRetries: 0,
    ...(fetchImpl
      ? {
          fetch: (input: string | URL | Request, init?: RequestInit) =>
            fetchImpl(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init),
        }
      : {}),
  });

  async function complete(request: LlmRequest): Promise<LlmResult> {
    const tools = request.tools ?? [];
    const toolsUsed: string[] = [];
    let requests = 0;
    const fail = (f: Pick<LlmFailure, 'error' | 'status' | 'detail'>): LlmFailure => ({ ok: false, ...f, toolsUsed, requests });
    const deadline = AbortSignal.timeout(timeoutMs);
    const messages: ClaudeMessage[] = [{ role: 'user', content: request.user }];

    try {
      // Up to `maxToolRounds` rounds that run tools, plus the request that must be the answer.
      for (let round = 0; round <= maxToolRounds; round++) {
        requests++;
        const response = await client.beta.messages.create(
          {
            model,
            max_tokens: CLAUDE_MAX_TOKENS,
            system: request.system,
            messages,
            // Thinking is adaptive (always on for current models), so `thinking` is omitted and
            // effort is the control. No sampling parameters: current models reject them.
            output_config: {
              effort: CLAUDE_EFFORT,
              ...(request.jsonSchema ? { format: { type: 'json_schema' as const, schema: request.jsonSchema } } : {}),
            },
            betas: [CLAUDE_FALLBACK_BETA],
            fallbacks: 'default',
            ...(tools.length > 0
              ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) }
              : {}),
          },
          { signal: deadline },
        );

        // A classifier or the model declined (HTTP 200): never read partial content as an answer.
        if (response.stop_reason === 'refusal') {
          return fail({ error: 'REFUSAL', detail: `refusal category ${response.stop_details?.category ?? 'none'}` });
        }

        const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
        if (toolUses.length === 0) {
          if (response.stop_reason === 'max_tokens') return fail({ error: 'TRUNCATED', detail: 'stop_reason max_tokens' });
          // Read by block type: the response can start with (empty) thinking blocks.
          const text = response.content
            .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
            .trim();
          if (!text) return fail({ error: 'EMPTY_ANSWER', detail: `stop_reason ${response.stop_reason ?? 'none'}` });
          return { ok: true, text, model: response.model || model, toolsUsed, requests };
        }
        // A tool input cut off at max_tokens can parse as a valid partial object: do not run it.
        if (response.stop_reason === 'max_tokens') return fail({ error: 'TRUNCATED', detail: 'tool call cut off at max_tokens' });
        if (round === maxToolRounds) break;

        // Echo the assistant turn unchanged (thinking blocks included: they are bound to this
        // conversation), then answer every tool call in ONE user message.
        messages.push({ role: 'assistant', content: response.content });
        const outcomes = await runToolCalls(toolUses, tools, toolsUsed, deadline);
        messages.push({
          role: 'user',
          content: outcomes.map((o) => ({
            type: 'tool_result' as const,
            tool_use_id: o.id,
            content: o.content,
            ...(o.isError ? { is_error: true } : {}),
          })),
        });
      }
      return fail({ error: 'TOOL_LOOP_LIMIT', detail: `still asking for tools after ${maxToolRounds} rounds` });
    } catch (err) {
      return fail(classifyClaudeError(err, deadline));
    }
  }

  return { provider: 'CLAUDE', model, timeoutMs, maxToolRounds, complete };
}

// ---------------------------------------------------------------------------
// Groq (OpenAI-compatible chat completions over fetch, same bounded loop)
// ---------------------------------------------------------------------------

interface GroqToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type GroqMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: GroqToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

interface GroqChoice {
  finish_reason?: string | null;
  message?: { content?: unknown; tool_calls?: unknown };
}

function parseGroqToolCalls(raw: unknown): GroqToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: GroqToolCall[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isRecord(item.function)) continue;
    const { name, arguments: args } = item.function;
    if (typeof item.id !== 'string' || typeof name !== 'string') continue;
    calls.push({ id: item.id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : '{}' } });
  }
  return calls;
}

function parseToolArguments(text: string): unknown {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {}; // the tool validates its own input and reports what is missing
  }
}

/** How one OpenAI-compatible chat completions endpoint differs from another. */
export interface OpenAiCompatibleDialect {
  provider: Exclude<AssistSource, 'RULES' | 'CLAUDE'>;
  url: string;
  /** Sampling / length fields this endpoint accepts. */
  extraBody: Record<string, unknown>;
  /** Whether `response_format: json_object` may be sent. */
  jsonMode: boolean;
}

export function createGroqClient(opts: ProviderOptions): LlmClient {
  return createOpenAiCompatibleClient(opts, {
    provider: 'GROQ',
    url: GROQ_CHAT_COMPLETIONS_URL,
    extraBody: { temperature: GROQ_TEMPERATURE, max_completion_tokens: GROQ_MAX_COMPLETION_TOKENS },
    jsonMode: true,
  });
}

export function createOpenAiCompatibleClient(opts: ProviderOptions, dialect: OpenAiCompatibleDialect): LlmClient {
  const { apiKey, model, timeoutMs, maxToolRounds } = opts;
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((input, init) => fetch(input, init));

  async function complete(request: LlmRequest): Promise<LlmResult> {
    const tools = request.tools ?? [];
    const toolsUsed: string[] = [];
    let requests = 0;
    const fail = (f: Pick<LlmFailure, 'error' | 'status' | 'detail'>): LlmFailure => ({ ok: false, ...f, toolsUsed, requests });
    const deadline = AbortSignal.timeout(timeoutMs);
    const messages: GroqMessage[] = [
      { role: 'system', content: request.system },
      { role: 'user', content: request.user },
    ];

    try {
      for (let round = 0; round <= maxToolRounds; round++) {
        requests++;
        const res = await fetchImpl(dialect.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            model,
            messages,
            ...dialect.extraBody,
            ...(tools.length > 0
              ? {
                  tools: tools.map((t) => ({
                    type: 'function',
                    function: { name: t.name, description: t.description, parameters: t.inputSchema },
                  })),
                  tool_choice: 'auto',
                }
              : {}),
            ...(request.jsonSchema && dialect.jsonMode ? { response_format: { type: 'json_object' } } : {}),
          }),
          signal: deadline,
        });
        if (!res.ok) {
          // Strip the key defensively (some OpenAI-compatible APIs echo a masked key in 401 bodies).
          const body = short((await res.text().catch(() => '')).split(apiKey).join('[redacted]'));
          return fail({ error: 'HTTP_ERROR', status: res.status, detail: `HTTP ${res.status} ${body}`.trim() });
        }
        let data: { model?: unknown; choices?: GroqChoice[] };
        try {
          data = (await res.json()) as { model?: unknown; choices?: GroqChoice[] };
        } catch {
          return fail({ error: 'BAD_RESPONSE', detail: 'invalid JSON response' });
        }
        const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
        if (!choice?.message) return fail({ error: 'BAD_RESPONSE', detail: 'response has no choices[0].message' });

        const content = typeof choice.message.content === 'string' ? choice.message.content : null;
        const toolCalls = parseGroqToolCalls(choice.message.tool_calls);
        if (toolCalls.length === 0) {
          if (choice.finish_reason === 'length') return fail({ error: 'TRUNCATED', detail: 'finish_reason length' });
          // Some Groq models inline their reasoning in the content; it is not part of the answer.
          const text = (content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
          if (!text) return fail({ error: 'EMPTY_ANSWER', detail: `finish_reason ${choice.finish_reason ?? 'none'}` });
          return { ok: true, text, model: typeof data.model === 'string' && data.model ? data.model : model, toolsUsed, requests };
        }
        if (round === maxToolRounds) break;

        messages.push({ role: 'assistant', content, tool_calls: toolCalls });
        const outcomes = await runToolCalls(
          toolCalls.map((c) => ({ id: c.id, name: c.function.name, input: parseToolArguments(c.function.arguments) })),
          tools,
          toolsUsed,
          deadline,
        );
        for (const o of outcomes) messages.push({ role: 'tool', tool_call_id: o.id, name: o.name, content: o.content });
      }
      return fail({ error: 'TOOL_LOOP_LIMIT', detail: `still asking for tools after ${maxToolRounds} rounds` });
    } catch (err) {
      if (deadline.aborted || isAbort(err)) return fail({ error: 'TIMEOUT', detail: 'deadline reached' });
      return fail({ error: 'NETWORK_ERROR', detail: short(errorMessage(err)) });
    }
  }

  return { provider: dialect.provider, model, timeoutMs, maxToolRounds, complete };
}
