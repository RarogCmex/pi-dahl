/**
 * Curated Dahl catalog (inference.dahl.global).
 *
 * Provenance — every field below carries its source and date; nothing is
 * guessed from memory. Raw evidence: `research/providers/dahl/report.md`,
 * `raw/probe-results.json` (2026-11-26) and `raw/build-probe*-results.json`
 * with the spend ledger in `raw/build-ledger.json` (2026-11-27, this build).
 *
 *   ids / surfaces      GET /v1/models (public), 2026-11-26: exactly three
 *                       ids. Both wire surfaces serve all three (bounded
 *                       generations, 2026-11-26/27): `POST /v1/responses`
 *                       answered with real output on MiniMax/DeepSeek/GLM, and
 *                       chat completions likewise — a uniform all-yes matrix,
 *                       which is why one surface is registered per process
 *                       (DAHL_SURFACE) instead of per-model pinning.
 *   contextWindow       vendor docs table (inference.dahl.global/docs/models/,
 *                       read 2026-11-26): MiniMax M2.7 180K, DeepSeek V4 Flash
 *                       400K, GLM 5.3 Flash 400K. NOT verified by an
 *                       oversized-prompt rejection (deliberately not run: an
 *                       accepted overshoot would be billed in full) and the
 *                       cap oracle is DEAD on this gateway — `max_tokens:
 *                       99999999` answers 200 with a clamped generation
 *                       (raw/probe-results.json `cap_oracle_note`). Treated as
 *                       vendor-stated hypotheses, marked in README.
 *   maxTokens           8192 for every entry: the docs' coverage rule states a
 *                       request needs balance >= prompt + (max_tokens, else
 *                       8192), i.e. the gateway's default output budget
 *                       (pricing/tokens pages, read 2026-11-26). The enforced
 *                       ceiling is unmeasured (cap oracle dead); 8192 is
 *                       published as the clamp ceiling and the UI figure.
 *                       Requested caps ARE enforced when small: chat
 *                       `max_tokens: 8` stopped at finish_reason=length with
 *                       completion_tokens=8, responses `max_output_tokens: 16`
 *                       came back `incomplete_details.reason:
 *                       "max_output_tokens"` with output_tokens=16 (both
 *                       surfaces, 2026-11-27).
 *   pricing             flat $0.02 per 1M tokens (in + out + cached), all
 *                       models, prepaid token pool — docs pricing page
 *                       2026-11-26; the promo rate "$0.01 per 1M tokens (in +
 *                       out + cached)" is quoted verbatim by a measured 429
 *                       body (raw/probe-results.json, 2026-11-27), which is
 *                       also the evidence that cached tokens bill at the same
 *                       flat rate (hence cacheRead = input). The standard rate
 *                       is published so cost is never under-reported after the
 *                       promo ends 2026-11-30 21:00 UTC.
 *   thinking            measured live 2026-11-26/27 (see per-entry comments):
 *                       every `reasoning_effort` value pi can send — none, low,
 *                       minimal, medium, high, xhigh, max — is ACCEPTED (200)
 *                       on all three ids on chat, and an illegal enum is
 *                       rejected free with `400 reasoning_effort: unsupported
 *                       value`. Acceptance ≠ honoured: the behavioural readout
 *                       (reasoning_tokens / reasoning deltas / reasoning output
 *                       items at max_tokens<=8) is per entry below.
 *
 * Deliberately NOT here (see EXCLUDED_MODELS for the per-id reason):
 *   Qwen/Qwen3.8-Flash-Next — docs mark it "Soon"; absent from the live list.
 *   moonshotai/Kimi-K2.6, zai-org/GLM-5.2-FP8 — docs mark them retired;
 *   absent from the live list 2026-11-26.
 */

import type {
  OpenAICompletionsCompat,
  OpenAIResponsesCompat,
  ThinkingLevelMap,
} from "@earendil-works/pi-ai";

/** Both wire surfaces Dahl serves; exactly one is registered per process. */
export type GatewayApi = "openai-responses" | "openai-completions";

/**
 * Thinking control. Every catalog model is an effort-knob reasoner: the knob's
 * acceptance was measured per value, the off-switch behaviour per model (see
 * the per-entry comments). The overlay's unmeasured ids get `kind: "none"` —
 * `reasoning: false` and no level map (pitfalls T27).
 */
export type ThinkingControl =
  | { kind: "none" }
  | { kind: "effort"; levels: ThinkingLevelMap };

export interface CatalogEntry {
  /** Exact gateway id — case-sensitive (unknown ids answer 404 model_not_found). */
  id: string;
  name: string;
  /** Vendor-stated total prompt+output window (docs table 2026-11-26), unverified. */
  contextWindow: number;
  /** Docs' default output budget (8192); the enforced ceiling is unmeasured. */
  maxTokens: number;
  input: ("text" | "image")[];
  reasoning: boolean;
  thinking: ThinkingControl;
  /** Provenance of the thinking row, verbatim for the README generator. */
  thinkingNote: string;
}

/**
 * Full pass-through effort map: every pi level maps to the same token, and the
 * vendor validated every one of them live (2026-11-27: minimal/low/medium/
 * high/xhigh/max all answered 200 on all three ids; `none` likewise). `off` is
 * set per model — only DeepSeek honours it.
 */
const PASS_THROUGH_EFFORT: ThinkingLevelMap = {
  off: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/**
 * GLM-5.3-Flash has no measured off switch: `reasoning_effort: "none"` is
 * ACCEPTED and ignored (reasoning_tokens 8 on chat, a 16-token reasoning-only
 * budget on responses — 2026-11-26/27), and `thinking:{type:"disabled"}` is
 * accepted and ignored the same way. `low` produced zero reasoning on trivial
 * prompts on BOTH surfaces (chat: content "2 + 2 = 4", reasoning_tokens 0;
 * responses: completed message, no reasoning item), so `low` is the measured
 * floor. `off: null` hides the off-switch from pi's picker; a request for
 * `off` clamps UP (pi scans upward first) and lands on `minimal`, which maps
 * to `low` — minimization, not a fictitious off (pitfalls T5).
 */
const GLM_EFFORT: ThinkingLevelMap = {
  off: null,
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/**
 * MiniMax M2.7 is a forced thinker on this gateway: reasoning arrives INLINE
 * in `content` as `<think>…` (usage reports reasoning_tokens 0 — the inline
 * tokens are not counted), and four off-switch attempts all still reasoned:
 * `reasoning_effort: "none"`, `reasoning_effort: "low"`,
 * `thinking:{type:"disabled"}` and `enable_thinking:false` (2026-11-26/27).
 * `off: null` hides the switch; the remaining levels pass through — all were
 * accepted live, their effect on non-trivial prompts is unmeasured.
 */
const MINIMAX_EFFORT: ThinkingLevelMap = {
  off: null,
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/**
 * DeepSeek V4 Flash honours the off switch: `reasoning_effort: "none"`
 * returned reasoning_tokens 0 with direct content on chat and a 2-token
 * completed response (no reasoning item) on responses, while `low` reasoned on
 * both surfaces (2026-11-26/27). Full pass-through otherwise.
 */
const DEEPSEEK_EFFORT: ThinkingLevelMap = { ...PASS_THROUGH_EFFORT };

/** Flat prepaid rate; documented for ALL models (docs pricing 2026-11-26). */
export const USD_PER_1M = { input: 0.02, output: 0.02, cacheRead: 0.02, cacheWrite: 0 } as const;

export const PRICE_NOTE =
  "flat $0.02 per 1M tokens (in + out + cached), prepaid token pool; " +
  "promo $0.01/1M ran until 2026-11-30 21:00 UTC — pi publishes the standard " +
  "rate so cost is never under-reported after the promo; balance: GET /tokens/current";

/** Text-only: vision is not offered (`image_url` parts rejected with 400, docs 2026-11-26). */
const TEXT_ONLY: ("text" | "image")[] = ["text"];

export const CATALOG: readonly CatalogEntry[] = [
  {
    id: "MiniMaxAI/MiniMax-M2.7",
    name: "MiniMax M2.7",
    contextWindow: 180_000,
    maxTokens: 8_192,
    input: TEXT_ONLY,
    reasoning: true,
    thinking: { kind: "effort", levels: MINIMAX_EFFORT },
    thinkingNote:
      "forced thinker: inline <think> in content, four off-switch attempts all " +
      "still reasoned (2026-11-26/27); off hidden, remaining levels accepted " +
      "live, effect on non-trivial prompts unmeasured",
  },
  {
    id: "deepseek-ai/DeepSeek-V4-Flash-0731",
    name: "DeepSeek V4 Flash",
    contextWindow: 400_000,
    maxTokens: 8_192,
    input: TEXT_ONLY,
    reasoning: true,
    thinking: { kind: "effort", levels: DEEPSEEK_EFFORT },
    thinkingNote:
      "reasoning_effort \"none\" is a measured off switch " +
      "(reasoning_tokens 0 on chat, no reasoning item on responses, " +
      "2026-11-26/27); low and the rest accepted and reasoned",
  },
  {
    id: "zai-org/GLM-5.3-Flash",
    name: "GLM-5.3 Flash",
    contextWindow: 400_000,
    maxTokens: 8_192,
    input: TEXT_ONLY,
    reasoning: true,
    thinking: { kind: "effort", levels: GLM_EFFORT },
    thinkingNote:
      "no off switch: effort \"none\" and thinking:{type:disabled} are " +
      "accepted and ignored (2026-11-26/27); \"low\" produced zero reasoning " +
      "on trivial prompts on both surfaces and is the measured floor; off hidden",
  },
];

export const CATALOG_BY_ID: ReadonlyMap<string, CatalogEntry> = new Map(
  CATALOG.map((entry) => [entry.id, entry]),
);

/**
 * Ids deliberately kept out of the picker. The discovery overlay treats
 * "known" as registered ∪ excluded, so a refresh can never re-add one of these
 * under a spelling change.
 */
export const EXCLUDED_MODELS: Readonly<Record<string, string>> = {
  "Qwen/Qwen3.8-Flash-Next":
    "vendor docs list it as \"Soon\" (read 2026-11-26); absent from GET /v1/models on 2026-11-26 — register only once it serves",
  "moonshotai/Kimi-K2.6": "marked retired in vendor docs (read 2026-11-26); absent from the live list",
  "zai-org/GLM-5.2-FP8": "marked retired in vendor docs (read 2026-11-26); absent from the live list",
};

/** Non-chat families the listing may start carrying (embeddings etc. are absent today). */
export const EXCLUDED_ID_RE =
  /(embed|rerank|bge|vector|whisper|stt|tts|asr|speech|audio|image|video|vision|ocr|translate|transliter|diariz|doc)/i;
