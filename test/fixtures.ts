/**
 * Recorded gateway bodies, extracted programmatically from the probe ledgers —
 * never hand-typed. Sources (byte-identical):
 *
 *  - research/providers/dahl/raw/probe-results.json   (round 2026-11-26)
 *  - research/providers/dahl/raw/build-probe-results.json  (build round 1, 2026-11-27)
 *  - research/providers/dahl/raw/build-probe2-results.json (build round 2, 2026-11-27)
 *
 * The 402 bodies are the ONE exception: the keys were funded, so no 402 was
 * ever captured live. They are documented dialects (report.md § Quirks 5,
 * vendor docs) and are labelled as such — never presented as recorded.
 *
 * Re-extraction recipe: the bodies live under free_rejections.* /
 * free_rejections.responses_* / invalid_enum.* in those JSON files.
 */

/** chat 401, no Authorization header (probe-results.json no_auth_empty_body, 2026-11-26) */
export const CHAT_401_MISSING = "{\"error\":{\"code\":\"invalid_api_key\",\"message\":\"Missing API token\",\"type\":\"authentication_error\"}}";


/** chat 401, fake bearer (probe-results.json fake_key_empty_body, 2026-11-26) */
export const CHAT_401_FAKE = "{\"error\":{\"code\":\"invalid_api_key\",\"message\":\"invalid API token\",\"type\":\"authentication_error\"}}";


/** chat 404, impossible id + real key (probe-results.json key_oracle[0].impossible_id_max1, 2026-11-26) */
export const CHAT_404_MODEL_NOT_FOUND = "{\"error\":{\"code\":\"model_not_found\",\"message\":\"This model is not currently offered: __no_such_model__. Available models: MiniMaxAI/MiniMax-M2.7, deepseek-ai/DeepSeek-V4-Flash-0731, zai-org/GLM-5.3-Flash. To switch, set \\\"model\\\" in your request to one of these IDs exactly as written. The current list is always at GET /v1/models.\",\"type\":\"invalid_request_error\"}}";


/** chat 429 model_concurrency (probe-results.json key_oracle[1].empty_body, 2026-11-26) */
export const CHAT_429_MODEL_CONCURRENCY = "{\"error\":{\"code\":\"model_concurrency\",\"message\":\"This model is at concurrency capacity. Signed-in and paid accounts are admitted first. Create an account at https://inference.dahl.global/account and link this API key there, retry after Retry-After, or switch model. Other models available now: MiniMaxAI/MiniMax-M2.7, deepseek-ai/DeepSeek-V4-Flash-0731, zai-org/GLM-5.3-Flash. You can switch to one of them.\",\"type\":\"rate_limit_error\"}}";


/** chat 400, illegal reasoning_effort enum (build-probe2-results.json invalid_enum.chat_mm, 2026-11-27) */
export const CHAT_400_BAD_EFFORT = "{\"error\":{\"message\":\"reasoning_effort: unsupported value: got \\\"__pi_dahl_bogus_effort__\\\"\"}}";


/** chat 400, empty body + valid key (probe-results.json key_oracle[0].empty_body, 2026-11-26) */
export const CHAT_400_MESSAGES_REQUIRED = "{\"error\":{\"message\":\"messages is required\"}}";


/** responses 401, no Authorization header (build-probe-results.json free_rejections.responses_no_auth, 2026-11-27) */
export const RESPONSES_401_MISSING = "{\"error\":{\"code\":\"invalid_api_key\",\"message\":\"Missing API token\",\"type\":\"authentication_error\"}}";


/** responses 404, impossible id (build-probe-results.json free_rejections.responses_impossible_id, 2026-11-27) */
export const RESPONSES_404_MODEL_NOT_FOUND = "{\"error\":{\"code\":\"model_not_found\",\"message\":\"This model is not currently offered: __no_such_model__. Available models: MiniMaxAI/MiniMax-M2.7, deepseek-ai/DeepSeek-V4-Flash-0731, zai-org/GLM-5.3-Flash. To switch, set \\\"model\\\" in your request to one of these IDs exactly as written. The current list is always at GET /v1/models.\",\"type\":\"invalid_request_error\"}}";


/** responses 400, empty body + valid key (build-probe-results.json free_rejections.responses_empty_body, 2026-11-27) */
export const RESPONSES_400_MODEL_REQUIRED = "{\"error\":{\"code\":\"invalid_request\",\"message\":\"model is required\",\"type\":\"invalid_request_error\"}}";


/** chat 200, reasoning_effort=none at max_tokens=8, finish_reason=length (build-probe2-results.json bounded chat_effort_none_mm_retry, 2026-11-27) */
export const CHAT_MINIMAX_INLINE_CONTENT = "<think>The user simply says \"Say OK\".";


// --- documented-but-unmeasured (NOT recorded) ------------------------------
/** NOT RECORDED LIVE (keys were funded). Vendor-docs dialect, report.md § Quirks 5:
 *  402 "available tokens exhausted" — a key at 0. Fixture-labelled, never
 *  presented as a measurement. */
export const DOCUMENTED_402_EXHAUSTED = JSON.stringify({
  error: { code: "insufficient_tokens", message: "available tokens exhausted", type: "billing_error" },
});

/** NOT RECORDED LIVE. The coverage-check dialect: prompt + max_tokens must fit
 *  the key balance, otherwise the request is refused pre-inference. */
export const DOCUMENTED_402_COVERAGE = JSON.stringify({
  error: { code: "insufficient_tokens", message: "this API key has 0 tokens and this request needs at least 8232", type: "billing_error" },
});

/** Recorded `GET /v1/models` body, public listing (probe-results.json catalog.body, 2026-11-26). */
export const MODELS_LISTING = "{\"data\":[{\"id\":\"MiniMaxAI/MiniMax-M2.7\",\"object\":\"model\",\"created\":1677610602,\"owned_by\":\"gonka\"},{\"id\":\"deepseek-ai/DeepSeek-V4-Flash-0731\",\"object\":\"model\",\"created\":1677610602,\"owned_by\":\"gonka\"},{\"id\":\"zai-org/GLM-5.3-Flash\",\"object\":\"model\",\"created\":1677610602,\"owned_by\":\"gonka\"}],\"object\":\"list\"}";
