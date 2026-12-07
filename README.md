# pi-dahl — Dahl Inference provider for pi

Registers **`dahl`** with the pi coding agent: the three-model catalog of
[inference.dahl.global](https://inference.dahl.global/) (an OpenAI-compatible
broker over the decentralised Gonka network), one wire surface per process,
`/login` with a zero-inference key oracle, an additive live model overlay, and
an error/thinking layer built from measured gateway behaviour.

```bash
node scripts/link-pi.mjs        # once: link the installed pi's packages for typecheck/tests
npm run typecheck               # tsc -p tsconfig.json against pi 1.6.1 types
npm test                        # offline suite (no-network guard preloaded)
npm run live                    # live harness, gated on a real key (spends grant tokens)
pi install git:github.com/RarogCmex/pi-dahl@main  # then set DAHL_API_KEY or run /login dahl
```

Key resolution: `DAHL_API_KEY` env → stored credential from the in-TUI
`/login dahl`. (`pi auth login/check --provider dahl` on pi 1.6.1 answers
`Unknown provider "dahl"` / `provider_not_found` — those CLI commands resolve
built-in providers only, measured 2026-11-27; use the env var or `/login`.)

## Models

Flat pricing for every model (USD per 1M tokens, prepaid token pool):

| id | context † | max out † | thinking | images |
|---|---:|---:|---|---|
| `MiniMaxAI/MiniMax-M2.7` | 180 000 † | 8 192 † | forced (inline `<think>`, off hidden) | no |
| `deepseek-ai/DeepSeek-V4-Flash-0731` | 400 000 † | 8 192 † | effort knob, `none` = measured off | no |
| `zai-org/GLM-5.3-Flash` | 400 000 † | 8 192 † | no off switch (off hidden, floor `low`) | no |

† **vendor-stated, unverified.** Context windows come from the vendor docs
table (read 2026-11-26); the cap oracle is **dead** on this gateway —
`max_tokens: 99999999` answers HTTP 200 with a *clamped* generation
(`research/providers/dahl/raw/probe-results.json`, `cap_oracle_note`), and the
oversized-prompt probe was **deliberately not run** (an accepted overshoot is
billed in full). `maxTokens` (8 192) is the docs' default output budget (the
coverage rule bills `prompt + max_tokens, else 8192`); requested small caps ARE
enforced — chat `max_tokens: 8` stops at `finish_reason: length` with
`completion_tokens: 8`, responses `max_output_tokens: 16` returns
`incomplete_details.reason: "max_output_tokens"` (both measured 2026-11-27).

**Pricing:** $0.02 per 1M tokens, in + out + cached, all models (docs pricing,
read 2026-11-26). The promo rate ($0.01/1M until 2026-11-30 21:00 UTC) is
quoted verbatim by a measured 429 body — that quote is also the evidence that
cached tokens bill at the same flat rate, hence `cacheRead = input` in the
cost object (publishing `cacheRead: 0` would under-report cost whenever
`cached_tokens > 0`). The standard rate is published so cost is never
under-reported after the promo ends. Balance: `GET
https://inference.dahl.global/tokens/current` (service root, **not** `/v1`).

## Surfaces (three states, dated)

| surface | state | evidence |
|---|---|---|
| `POST /v1/chat/completions` | **registered** (floor via `DAHL_SURFACE=chat`) | bounded generations on all 3 ids, 2026-11-26/27 |
| `POST /v1/responses` | **registered** (default, house priority) | bounded generations on all 3 ids + pi's exact request shape accepted, 2026-11-26/27 |
| `POST /v1/messages` (Anthropic) | checked and **absent** as of 2026-11-26 | keyless GET → 404 `Invalid URL` |
| `POST /v1/embeddings` | checked and **absent** as of 2026-11-26 | keyless GET → 404 `Invalid URL` |
| image input (`image_url` parts) | checked and **absent** as of 2026-11-26 | vendor docs: vision not offered; parts rejected with 400 (docs) |
| image/video *generation* endpoints | deliberately not investigated | not offered in docs; no route probe run |

Both served surfaces support the whole catalog — a **uniform matrix** — so per
the house discriminator one `DAHL_SURFACE` env var selects the surface for the
whole catalog and only that adapter is registered (the picker shows 3 ids, not
6, and a model can never point at an adapter that was not constructed).
`DAHL_SURFACE` accepts `responses`/`chat` (and the pi api ids); an
unrecognized value falls back to the default **and** warns from `session_start`
in TUI mode — a typo must not silently change billing behaviour.
`DAHL_BASE_URL` overrides the base (proxies), applied verbatim.

## Thinking (measured matrix, 2026-11-26/27)

Every `reasoning_effort` value pi can send — `none`, `low`, `minimal`,
`medium`, `high`, `xhigh`, `max` — is **accepted** (HTTP 200) on all three ids
on chat; an illegal enum answers a free 400 `reasoning_effort: unsupported
value` (both surfaces). Acceptance ≠ honoured; the behavioural readouts
(`reasoning_tokens`, reasoning deltas, responses reasoning items at
`max_tokens ≤ 8`):

| model | `none` | `low` | other knobs |
|---|---|---|---|
| DeepSeek V4 Flash | **off** (`reasoning_tokens: 0`, direct content; responses: 2-token completed reply, no reasoning item) | reasoning on | accepted, effect on non-trivial prompts unmeasured |
| GLM-5.3 Flash | **accepted and ignored** (reasoning stays on) | zero reasoning on trivial prompts, both surfaces — the measured floor | accepted, unmeasured effects |
| MiniMax M2.7 | reasoning on (inline `</think>` in `content`; usage reports `reasoning_tokens: 0` — inline tokens are not counted) | reasoning on | accepted, unmeasured effects |

Off-switch attempts on MiniMax (`none`, `low`, `thinking:{type:disabled}`,
`enable_thinking:false`) all still reasoned → forced thinker → `off: null`
hides the switch from the picker (a request for `off` clamps **upward** to
`minimal`; GLM's `minimal` maps to the measured floor `low` — minimization,
not a fictitious off). GLM has no measured off either (`none` and
`thinking:{type:disabled}` are accepted-and-ignored) → `off: null` there too.
DeepSeek maps `off → "none"` — a real, measured switch.

MiniMax writes reasoning **inline** in `content` as unterminated `<think>…`;
`errors.ts` moves it into pi `thinking` blocks at `message_end` before
persistence (pitfalls T26). An unterminated block with a paragraph break keeps
the final paragraph as the visible answer — measured the hard way: the first
real-pi tool run printed *nothing* because the answer `0.1.0` lived after the
unclosed tag (fixed 2026-11-27, covered by `test/errors.test.ts`).

## Compat flags (why each pin exists)

Chat (`CHAT_COMPAT`): `maxTokensField: "max_tokens"` (measured enforced;
pi's auto-detect would send `max_completion_tokens`, never validated here —
an ignored cap is an unbounded generation); `thinkingFormat: "openai"` +
`supportsReasoningEffort: true` (measured); `supportsDeveloperRole: false`
(`system` is the measured role, 2026-11-27); `supportsStore: false` (pi sends
`store:false` on unknown hosts; chat acceptance never probed → not sent);
`supportsStrictMode: false` (Dahl rejects `$ref` in tool schemas and caps
schemas at 256 nodes — pi discussion #8136, read 2026-11-26);
`supportsLongCacheRetention: false` (no TTL documented);
`requiresToolResultName: true` (the measured tool replay carried `name`);
`requiresNonNullAssistantContent: false` (`content: null` accepted
2026-11-27); `requiresReasoningContentOnAssistantMessages: false` (measured
replay without it accepted — the docs' reverse-field requirement for DeepSeek
history is unmeasured on *this* gateway).

Responses (`RESPONSES_COMPAT`): `supportsMaxOutputTokens: true` (enforced,
measured); `supportsDeveloperRole: false` (system input items measured
accepted); `supportsMidConvoEffort: false` (`configuration_update` items never
probed → not sent); cache-retention/strict/grammar/additional-tools/tool-search
false as above. `prompt_cache_key` (auto mode) **is** sent from the session id
and was measured accepted — it buys nothing cost-wise (flat rate covers cached
tokens) but is harmless.

## Error path (what pi composes, what we rewrite)

Driven through pi-ai 1.6.1's real adapters against recorded bodies
(`test/fixtures.ts`, extracted from the probe ledgers — never hand-typed):

- **429 `model_concurrency`** composes with `429` + `rate_limit` → pi already
  classifies it **retryable**; no rewrite ships for the throttle family, and
  tests assert it stays retryable (the sibling 429 codes `parallel_key_limit` /
  `parallel_user_limit` are the same family). Capacity queue, not a bug: retry
  after `Retry-After` or switch model.
- **401 `invalid_api_key`** (`Missing API token` / `invalid API token`) →
  rewritten to a sentence naming the account page, `/login dahl` and
  `DAHL_API_KEY`, original text appended; **non-retryable** before and after.
- **402** (two documented dialects: `available tokens exhausted`, and the
  coverage check `this API key has N tokens and this request needs at least M`)
  → rewritten to name the allocation gotcha (a fresh key starts at 0 until
  pool tokens are allocated to it) and the balance oracle; **fatal — never
  retried**. *Not captured live: the keys were funded, so the 402 fixtures are
  labelled documented-not-recorded.*
- **404 `model_not_found`** carries the full available-model list → rewritten
  for readability (`/model`, `GET /v1/models`); non-retryable.
- **Overflow: no rewrite ships.** Dahl's overflow wording was never measured —
  the oversized-prompt probe was deliberately not run (an accepted overshoot is
  billed in full) — and rewriting an unmeasured wording could trigger
  compaction on the wrong error. Vendor docs claim the standard
  `context_length_exceeded`, which pi's own pattern matches; until someone
  measures the real wording this is **state 3 (not verified)**, not a claim.

## Payload hook: deliberately none

Every request shape pi builds was probed accepted on this gateway
(2026-11-26/27): system+user messages, the full tool replay
(assistant `tool_calls` + `tool` message with `name`), assistant history
carrying pi's `reasoning` replay field, `content: null`, and on responses
`store:false`, `prompt_cache_key`, `reasoning:{effort, summary:"auto"}`,
`include:["reasoning.encrypted_content"]`, `max_output_tokens`. So there is
**no `before_provider_request` hook** — `test/entry.test.ts` asserts that
absence, so adding one later is a deliberate act. (Reopen condition: a
measured 400 naming a field pi sends.)

## Discovery

`GET /v1/models` is **public** and currently returns exactly the three
catalog ids with synthetic metadata (`created: 1677610602`,
`owned_by: "gonka"` on every row — not a release date, not the model owner).
The overlay is additive and unknowns-only: known = registered ∪ excluded
(`Qwen/Qwen3.8-Flash-Next` is docs-"Soon" and absent; `moonshotai/Kimi-K2.6`
and `zai-org/GLM-5.2-FP8` are docs-retired), so a refresh can never re-add a
decided id. Unknown ids get `reasoning: false` (no thinking parameter for an
unmeasured id), a conservative 32 K window (family guesses 180 K/400 K for
MiniMax/DeepSeek/GLM prefixes), the flat documented price, and text-only input.
A failed listing degrades to the baseline — never to an empty picker.

## Not verified (deliberate, dated 2026-11-27)

1. **Enforced context windows** — cap oracle dead; oversized-prompt probe
   deliberately not run. The published windows are vendor-stated (†).
2. **Enforced max-output ceiling** — the cap oracle clamps; 8 192 is the docs'
   default budget, published as the clamp/UI figure.
3. **Overflow wording** — see Error path above (state 3).
4. **Cache pricing behaviour** — no cache knobs documented, no cache-hit
   measurement run; `cacheRead` is priced at the flat rate from the 429 promo
   quote ("in + out + cached"), not from a cache probe.
5. **Interactive `/login dahl`** — the prompt/notify flow is unit-tested with
   stubs, not driven through a TUI; the zero-inference probe behind it *was*
   driven live (404/401 oracles, both surfaces).
6. **`pi auth login/check --provider dahl`** — pi 1.6.1's auth CLI resolves
   built-in providers only (measured: `Unknown provider "dahl"`); the in-TUI
   `/login` path (presence of `auth.apiKey`) is what registers the provider
   for interactive login.
7. **Tool-schema `$ref`/256-node rejection** — documented in pi discussion
   #8136, not re-probed here; `supportsStrictMode: false` keeps pi's own tools
   (which carry plain schemas) on the safe side. Extension/MCP tools with
   `$ref`/deep schemas may still be rejected by the gateway.
8. **Reasoning replay through a long multi-turn session** — one tool loop per
   surface was run live; sustained sessions were not.

## Non-goals (and why)

- **No Anthropic Messages / embeddings / image endpoints** — absent on the
  gateway (table above).
- **No key pool / rotation** — the three keys are one account (same listing,
  same balance semantics); rotation buys nothing the gateway measures.
- **No `promptCache` declaration** — no TTL is documented, and cache warming
  sends extra *billed* requests (pi's cache warmer only fires for models that
  declare one; declaring a guess would cost money for a cache that cannot be
  kept alive).
- **No balance command/UI** — the balance view is the documented
  `GET /tokens/current` plus the live harness's balance check; pi has no
  balance surface for custom providers.

## Verification log

- **2026-11-27** — offline suite: **82 tests, 82 pass** (`npm test`,
  node:test + no-network preload; wire-format drives pi's real adapters on
  both surfaces). `npm run typecheck` exit 0 against pi 1.6.1 (tsc 7.1.0-dev).
- **2026-11-27** — `npm run live`: **19/19 checks pass** (7 free
  rejections/GETs, 12 bounded accepted calls itemized in the harness ledger:
  in 397 + out 90 tokens ≈ $0.00001 at list rate).
- **2026-11-27** — real-pi pass (pi 1.6.1, isolated `PI_CODING_AGENT_DIR`):
  `pi install` ✓; `pi --list-models dahl` shows the 3 ids with 180K/400K/400K
  and thinking=yes ✓; dead-key `pi -p` prints the rewritten 401 on stderr and
  exits 1 (print mode) ✓; success smoke on **each** registered surface
  (responses/GLM, chat/DeepSeek) ✓; agent run **with the read tool** on each
  surface (responses/DeepSeek, chat/DeepSeek, chat/MiniMax — the MiniMax run
  caught and then confirmed the unterminated-`think` fix) ✓.
- **Spend**: $0 out of pocket. All accepted calls billed against the free
  100 M-token signup grant; the itemized ledger is
  `research/providers/dahl/raw/build-ledger.json` (key fingerprints
  sha256/12, cost class per call). See that file's `spend` block for the
  captured totals; balance deltas over the session window exceed the itemized
  total because KEY1 is shared with the parent session's probes (KEY2/KEY3
  unchanged across the window).

## Layout

```
index.ts       the only pi-runtime-coupled file: hooks + registerProvider
provider.ts    createProvider assembly, auth, zero-inference login probe
catalog.ts     pure data with per-field provenance
models.ts      catalog → pi Model, both compat tables, the two env switches
discovery.ts   public-listing overlay: additive, unknowns-only, never throws
errors.ts      readability rewrites (401/402/404) + inline `think` extraction
test/*.test.ts offline suite (wire-format, catalog invariants, no-network guard)
live/check.ts  explicit live harness (free + bounded, ledgered)
```
