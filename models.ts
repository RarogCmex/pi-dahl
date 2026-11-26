/**
 * Catalog → pi `Model` conversion, plus the two env switches
 * (`DAHL_SURFACE`, `DAHL_BASE_URL`).
 *
 * The gateway matches none of pi's URL auto-detection branches (inference.dahl
 * .global is not in `detectCompat`'s list, pi-ai 1.6.1), so every compat flag
 * below is pinned deliberately. Each one is backed by a dated measurement in
 * the catalog header or README § "Compat flags".
 *
 * Surface policy (measured uniform matrix → one switch, one adapter):
 * both surfaces serve all three ids (bounded generations 2026-11-26/27), so
 * per the house discriminator a single `DAHL_SURFACE` env var selects the
 * surface for the whole catalog and only that adapter is registered — the
 * picker shows 3 ids rather than 6, and a model can never point at an adapter
 * that was not constructed. Default `responses` (house priority: OpenAI
 * Responses first); `DAHL_SURFACE=chat` is the downgrade.
 *
 * Pricing: the flat $0.02/1M rate (in + out + cached) is provider-wide, so
 * catalog and overlay entries share one cost object. `cacheRead` equals the
 * input rate because the measured 429 promo text bills "in + out + cached" at
 * one rate — a cache hit is not cheaper on this gateway, and publishing
 * cacheRead 0 would under-report cost whenever `cached_tokens` > 0.
 */

import type {
  Model,
  ModelCost,
  OpenAICompletionsCompat,
  OpenAIResponsesCompat,
  ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import {
  CATALOG,
  USD_PER_1M,
  type CatalogEntry,
  type GatewayApi,
  type ThinkingControl,
} from "./catalog.ts";

export type { GatewayApi } from "./catalog.ts";
export { USD_PER_1M, PRICE_NOTE } from "./catalog.ts";

export const PROVIDER_ID = "dahl";
export const DEFAULT_BASE_URL = "https://inference.dahl.global/v1";
export const API_KEYS_URL = "https://inference.dahl.global/account";
export const DOCS_TOKENS_URL = "https://inference.dahl.global/docs/tokens/";

export const SURFACE_ENV_VAR = "DAHL_SURFACE";
export const BASE_URL_ENV_VAR = "DAHL_BASE_URL";
export const API_KEY_ENV_VAR = "DAHL_API_KEY";

/** House priority: Responses first, chat as the floor (measured equal support). */
export const DEFAULT_SURFACE: GatewayApi = "openai-responses";

/**
 * Resolve the wire surface. Accepts the pi api id or its short name
 * (`responses` / `chat`), trims, case-insensitive; anything unrecognized falls
 * back to the default rather than failing at startup, and `recognized: false`
 * is what lets index.ts warn (pitfalls P52 — a typo must not silently land on
 * the other surface).
 */
export function resolveSurface(
  env: (name: string) => string | undefined = (n) => process.env[n],
): { api: GatewayApi; requested?: string; recognized: boolean } {
  const raw = env(SURFACE_ENV_VAR)?.trim();
  if (!raw) return { api: DEFAULT_SURFACE, recognized: true };
  const lowered = raw.toLowerCase();
  if (lowered === "responses" || lowered === "openai-responses")
    return { api: "openai-responses", requested: raw, recognized: true };
  if (lowered === "chat" || lowered === "completions" || lowered === "openai-completions")
    return { api: "openai-completions", requested: raw, recognized: true };
  return { api: DEFAULT_SURFACE, requested: raw, recognized: false };
}

/** Endpoint override for a proxy; applied verbatim to whichever surface is active. */
export function resolveBaseUrl(
  env: (name: string) => string | undefined = (n) => process.env[n],
): string {
  const trimmed = env(BASE_URL_ENV_VAR)?.trim().replace(/\/+$/, "");
  return trimmed ? trimmed : DEFAULT_BASE_URL;
}

/**
 * Chat-completions flags shared by every catalog model.
 *
 * - `maxTokensField: "max_tokens"` — measured enforced: `max_tokens: 8`
 *   stopped at finish_reason=length with completion_tokens=8 (2026-11-26).
 *   pi's auto-detect for an unknown host would send `max_completion_tokens`,
 *   which this gateway never validated — an ignored cap is an unbounded
 *   generation, so the measured field wins.
 * - `thinkingFormat: "openai"` + `supportsReasoningEffort: true` — top-level
 *   `reasoning_effort` accepted per value on all three ids; an illegal enum
 *   answers a free 400 (2026-11-27).
 * - `supportsDeveloperRole: false` — pi would otherwise emit `developer`;
 *   `system` is the measured-accepted role (2026-11-27).
 * - `supportsStore: false` — pi sends `store:false` on unknown hosts by
 *   default; the field is undocumented for Dahl and acceptance was never
 *   probed on chat, so it is not sent (the responses surface sends it and its
 *   acceptance IS measured, 2026-11-27).
 * - `supportsStrictMode: false` — Dahl rejects `$ref` in tool schemas and
 *   caps schemas at 256 nodes (pi discussion #8136, read 2026-11-26); strict
 *   JSON-schema tooling would send shapes this gateway refuses.
 * - `supportsLongCacheRetention: false` — no cache TTL is documented; keeps
 *   `prompt_cache_retention` off the wire.
 * - `requiresToolResultName: true` — the measured tool replay carried
 *   `name` on the tool message (2026-11-27); omission was never probed, so
 *   the measured shape is what ships.
 * - `requiresNonNullAssistantContent: false` — `content: null` on an
 *   assistant tool-call turn was accepted (2026-11-27).
 * - usage/finish flags stay on: they are how the live harness accounts tokens.
 */
export const CHAT_COMPAT: OpenAICompletionsCompat = {
  maxTokensField: "max_tokens",
  thinkingFormat: "openai",
  supportsReasoningEffort: true,
  supportsDeveloperRole: false,
  supportsStore: false,
  supportsLongCacheRetention: false,
  supportsStrictMode: false,
  supportsUsageInStreaming: true,
  supportsFinishReason: true,
  requiresToolResultName: true,
  requiresAssistantAfterToolResult: false,
  requiresNonNullAssistantContent: false,
  requiresToolsWithToolHistory: false,
  requiresThinkingAsText: false,
  requiresReasoningContentOnAssistantMessages: false,
  supportsOpenAIGrammarTools: false,
};

/**
 * Responses flags. Measured 2026-11-27: the exact shape pi 1.6.1 builds —
 * `store:false`, `prompt_cache_key`, `reasoning:{effort, summary:"auto"}`,
 * `include:["reasoning.encrypted_content"]`, `max_output_tokens` — was
 * accepted on all three ids, `max_output_tokens: 16` came back enforced
 * (`incomplete_details.reason: "max_output_tokens"`), and system+user input
 * items plus function_call/function_call_output replay were accepted.
 *
 * - `supportsMaxOutputTokens: true` — measured enforced (above).
 * - `supportsDeveloperRole: false` — sends `system` input items; `system` is
 *   the measured-accepted role (2026-11-27). The default would be `true`.
 * - `supportsMidConvoSystemMessages: false` — later system messages fold into
 *   the leading one (default kept explicit).
 * - `supportsMidConvoEffort: false` — `configuration_update` items were never
 *   probed; false keeps them off the wire.
 * - `supportsLongCacheRetention: false` / `supportsExplicitPromptCacheMode:
 *   false` — no TTL is documented, so `prompt_cache_retention` and
 *   `prompt_cache_options` are never sent. `prompt_cache_key` (auto mode) IS
 *   sent from the session id and was measured accepted — it buys nothing
 *   cost-wise (flat rate covers cached tokens) but is harmless.
 * - `supportsStrictMode: false` — same $ref / 256-node evidence as chat.
 */
export const RESPONSES_COMPAT: OpenAIResponsesCompat = {
  supportsDeveloperRole: false,
  supportsMidConvoSystemMessages: false,
  supportsMidConvoEffort: false,
  supportsLongCacheRetention: false,
  supportsExplicitPromptCacheMode: false,
  supportsStrictMode: false,
  supportsMaxOutputTokens: true,
  supportsOpenAIGrammarTools: false,
  supportsAdditionalTools: false,
  supportsToolSearch: false,
};

const COST: ModelCost = { ...USD_PER_1M };

export type DahlModel = Model<GatewayApi>;

/** The invariant part of a catalog entry, before the per-surface `api`/`compat`. */
interface SharedModelFields {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  input: ("text" | "image")[];
  cost: ModelCost;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  thinkingLevelMap?: ThinkingLevelMap;
}

function sharedFields(entry: CatalogEntry, baseUrl: string): SharedModelFields {
  const thinking: ThinkingControl = entry.thinking;
  const base: SharedModelFields = {
    id: entry.id,
    name: entry.name,
    provider: PROVIDER_ID,
    baseUrl,
    input: entry.input,
    cost: { ...COST },
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens,
    reasoning: entry.reasoning,
  };
  // The level map ships only next to reasoning:true — a map beside
  // reasoning:false is a claim that contradicts itself (and only a test
  // catches it, catalog-and-models.md).
  if (entry.reasoning && thinking.kind === "effort") {
    return { ...base, thinkingLevelMap: thinking.levels };
  }
  return base;
}

/** One surface wiring per conversion — the invariant part is `sharedFields`. */
export function entryToModel(entry: CatalogEntry, api: GatewayApi, baseUrl: string): DahlModel {
  const shared = sharedFields(entry, baseUrl);
  if (api === "openai-completions") {
    const model: Model<"openai-completions"> = {
      ...shared,
      api: "openai-completions",
      compat: { ...CHAT_COMPAT },
    };
    return model;
  }
  const model: Model<"openai-responses"> = {
    ...shared,
    api: "openai-responses",
    compat: { ...RESPONSES_COMPAT },
  };
  return model;
}

export function buildModels(api: GatewayApi, baseUrl: string): DahlModel[] {
  return CATALOG.map((entry) => entryToModel(entry, api, baseUrl));
}

/**
 * Family guesses for an id this build has never measured. They only fill the
 * window fields; an unseen model gets `reasoning: false` and therefore no
 * thinking map (an unmeasured id must not be sent a thinking parameter —
 * pitfalls T27). The flat provider-wide rate still applies, because it is
 * documented for all models.
 */
export function guessContextWindow(id: string): number {
  if (/minimax/i.test(id)) return 180_000;
  if (/deepseek/i.test(id)) return 400_000;
  if (/zai-org\/glm|glm-/i.test(id)) return 400_000;
  // Conservative floor: compaction fires early rather than overflowing.
  return 32_768;
}

export const UNKNOWN_MAX_TOKENS = 8_192;

export function unknownModelToModel(id: string, api: GatewayApi, baseUrl: string): DahlModel {
  const shared = {
    id,
    name: id,
    provider: PROVIDER_ID,
    baseUrl,
    input: ["text"] as ("text" | "image")[],
    cost: { ...COST },
    contextWindow: guessContextWindow(id),
    maxTokens: UNKNOWN_MAX_TOKENS,
    reasoning: false,
  };
  if (api === "openai-completions") {
    const model: Model<"openai-completions"> = {
      ...shared,
      api: "openai-completions",
      compat: { ...CHAT_COMPAT },
    };
    return model;
  }
  const model: Model<"openai-responses"> = {
    ...shared,
    api: "openai-responses",
    compat: { ...RESPONSES_COMPAT },
  };
  return model;
}
