/**
 * Live verification harness for the Dahl provider — run explicitly with
 * `npm run live`, NEVER part of `npm test` (it spends grant tokens).
 *
 * Cost classes (stated per check, proven by the ledger below):
 *
 *   FREE (rejected / no inference)
 *     - `GET /v1/models` (public), `GET /tokens/current` (bearer, free GET)
 *     - no-auth 401 and fake-key 401 on the chat route
 *     - impossible-id 404 on both routes (the /login oracle end-to-end)
 *     - an illegal `reasoning_effort` enum -> free 400 (the vocabulary oracle)
 *
 *   BOUNDED GENERATION (accepted -> billed against the free 100M-token grant,
 *   output capped client-side: chat `max_tokens <= 8`, responses
 *   `max_output_tokens <= 16` = pi's own floor)
 *     - per-model "Say OK" on both surfaces (3 + 3 calls)
 *     - per-model thinking readouts: DeepSeek `none` must zero the reasoning,
 *       GLM `low` must produce no reasoning, MiniMax must inline `think`
 *     - the measured effort vocabulary spot-check (one value per model)
 *
 *   Worst case ≈ 10 accepted calls × ≤16 tokens ≈ ≤500 grant tokens
 *   (≈ $0.00001 at the documented $0.02/1M rate). Zero USD out of pocket.
 *
 * Every accepted call is itemized in the ledger table; the final check fails
 * on a hole (missing usage / unexpected status / a `?`), so "these checks were
 * cheap" is something a reader verifies against the printed rows rather than a
 * header claim (pitfalls L35/L42).
 *
 * Key source, in order: `DAHL_API_KEY`, `./secret.env` (KEY1, the build
 * workspace copy), `~/.pi/agent/auth.json` (stored dahl credential).
 */

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.DAHL_BASE_URL?.trim().replace(/\/+$/, "") ||
  "https://inference.dahl.global/v1";
const ROOT = BASE.replace(/\/v1$/, "");
const SERVICE_ROOT = "https://inference.dahl.global";

interface Check {
  name: string;
  costClass: "free" | "bounded";
  pass: boolean;
  detail: string;
  model?: string;
  bound?: string;
  usage?: Usage;
}

const checks: Check[] = [];

function record(check: Check): Check {
  checks.push(check);
  console.log(`${check.pass ? "[PASS]" : "[FAIL]"} ${check.name}`);
  console.log(`        ${check.detail}`);
  return check;
}

function loadKey(): string {
  const envKey = process.env.DAHL_API_KEY?.trim();
  if (envKey) return envKey;
  const here = fileURLToPath(new URL(".", import.meta.url));
  for (const candidate of [join(here, "..", "secret.env"), join(here, "secret.env")]) {
    if (!existsSync(candidate)) continue;
    const text = readFileSync(candidate, "utf8");
    const match = /^KEY1=(.+)$/m.exec(text);
    if (match?.[1]) return match[1].trim();
  }
  try {
    const auth = JSON.parse(readFileSync(join(homedir(), ".pi", "agent", "auth.json"), "utf8"));
    const dahl = auth?.providers?.dahl?.auth?.apiKey;
    if (typeof dahl === "string" && dahl) return dahl.trim();
  } catch {
    /* no stored credential — fall through to the explicit error */
  }
  throw new Error(
    "No Dahl key found. Set DAHL_API_KEY, put KEY1=… in ./secret.env, or run /login dahl.",
  );
}

const KEY = loadKey();
const FAKE_KEY = "dahl" + "_" + "fake_0000000000000000";

interface HttpResult {
  status: number;
  body: string;
}

async function post(url: string, payload: unknown, key: string | null): Promise<HttpResult> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: response.status, body: (await response.text()).slice(0, 4000) };
}

async function get(url: string, key?: string): Promise<HttpResult> {
  const headers: Record<string, string> = {};
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  return { status: response.status, body: (await response.text()).slice(0, 4000) };
}

/** Loosely typed: the chat and responses dialects disagree on usage field names. */
type Usage = Record<string, any> | undefined;

function usageOf(body: string): Usage {
  try {
    const parsed = JSON.parse(body) as { usage?: Usage };
    return parsed.usage;
  } catch {
    return undefined;
  }
}

/** One bounded generation, with a single 429 backoff (free-tier capacity queue). */
async function boundedPost(
  url: string,
  payload: unknown,
  key: string,
): Promise<HttpResult> {
  let result = await post(url, payload, key);
  if (result.status === 429) {
    const retryAfter = /retry-after["\s:]+(\d+)/i.exec(result.body)?.[1];
    const waitSec = Math.min(Number(retryAfter ?? 10), 30);
    console.log(`        429 — waiting ${waitSec}s once and retrying (capacity queue)`);
    await new Promise((resolve) => setTimeout(resolve, waitSec * 1000));
    result = await post(url, payload, key);
  }
  return result;
}

function checkRejects(
  name: string,
  result: HttpResult,
  expectStatus: number,
  expectBody: RegExp,
): void {
  const ok = result.status === expectStatus && expectBody.test(result.body);
  record({
    name,
    costClass: "free",
    pass: ok,
    detail: `HTTP ${result.status} ${result.body.slice(0, 160)}`,
  });
}

const MODELS = [
  "MiniMaxAI/MiniMax-M2.7",
  "deepseek-ai/DeepSeek-V4-Flash-0731",
  "zai-org/GLM-5.3-Flash",
];

console.log(`Dahl live check — base ${BASE}, key sha256/12 ${await sha12(KEY)}`);
console.log("Cost classes: free = rejection or no-auth GET; bounded = ≤8 (chat) / ≤16 (responses) output tokens\n");

// ── FREE: listings, balance, auth oracles ────────────────────────────────────
{
  const listing = await get(`${BASE}/models`);
  let ids: string[] = [];
  try {
    ids = (JSON.parse(listing.body).data as { id: string }[]).map((m) => m.id);
  } catch {
    /* handled by the pass condition */
  }
  record({
    name: "GET /v1/models is public and serves every catalog id",
    costClass: "free",
    pass: listing.status === 200 && MODELS.every((id) => ids.includes(id)),
    detail: `HTTP ${listing.status}, ids: ${ids.join(", ") || "(unparseable)"}`,
  });
}
{
  const balance = await get(`${SERVICE_ROOT}/tokens/current`, KEY);
  const tokens = /"available_tokens"\s*:\s*(\d+)/.exec(balance.body)?.[1];
  record({
    name: "balance oracle GET /tokens/current (service root) answers for the key",
    costClass: "free",
    pass: balance.status === 200 && tokens !== undefined,
    detail: `HTTP ${balance.status}, available_tokens=${tokens ?? "?"}`,
  });
}
checkRejects(
  "chat rejects a missing key with 401 invalid_api_key (free)",
  await post(`${BASE}/chat/completions`, {}, null),
  401,
  /invalid_api_key/,
);
checkRejects(
  "chat rejects a fake key with 401 (free)",
  await post(`${BASE}/chat/completions`, {}, FAKE_KEY),
  401,
  /invalid_api_key/,
);
checkRejects(
  "chat impossible-id 404 model_not_found = the /login oracle (free)",
  await post(`${BASE}/chat/completions`, {
    model: "__pi_dahl_live_probe_nonexistent__",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 1,
  }, KEY),
  404,
  /model_not_found/,
);
checkRejects(
  "responses impossible-id 404 model_not_found = the /login oracle (free)",
  await post(`${BASE}/responses`, {
    model: "__pi_dahl_live_probe_nonexistent__",
    input: "hi",
    max_output_tokens: 16,
  }, KEY),
  404,
  /model_not_found/,
);
checkRejects(
  "an illegal reasoning_effort enum is a free 400 (vocabulary oracle)",
  await post(`${BASE}/chat/completions`, {
    model: MODELS[1],
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 1,
    reasoning_effort: "__pi_dahl_bogus__",
  }, KEY),
  400,
  /unsupported value/,
);

// ── BOUNDED: per-model generations on both surfaces ─────────────────────────
for (const id of MODELS) {
  const result = await boundedPost(`${BASE}/chat/completions`, {
    model: id,
    messages: [{ role: "user", content: "Say OK" }],
    max_tokens: 8,
    stream: false,
  }, KEY);
  const usage = usageOf(result.body);
  const completion = usage?.completion_tokens ?? Number.NaN;
  const ok =
    result.status === 200 &&
    Number.isFinite(completion) &&
    completion <= 8;
  record({
    name: `chat bounded generation on ${id}`,
    costClass: "bounded",
    pass: ok,
    detail: `HTTP ${result.status}, completion_tokens=${usage?.completion_tokens ?? "?"}`,
    model: id,
    bound: "max_tokens=8",
    usage,
  });
  await new Promise((resolve) => setTimeout(resolve, 3000));
}

for (const id of MODELS) {
  const result = await boundedPost(`${BASE}/responses`, {
    model: id,
    input: "Say OK",
    store: false,
    max_output_tokens: 16,
  }, KEY);
  const usage = usageOf(result.body);
  const output = usage?.output_tokens ?? Number.NaN;
  const ok =
    result.status === 200 &&
    Number.isFinite(output) &&
    output <= 16;
  record({
    name: `responses bounded generation on ${id}`,
    costClass: "bounded",
    pass: ok,
    detail: `HTTP ${result.status}, output_tokens=${usage?.output_tokens ?? "?"}`,
    model: id,
    bound: "max_output_tokens=16",
    usage,
  });
  await new Promise((resolve) => setTimeout(resolve, 3000));
}

// ── BOUNDED: the thinking readouts behind the catalog maps ──────────────────
{
  const result = await boundedPost(`${BASE}/chat/completions`, {
    model: MODELS[1],
    messages: [{ role: "user", content: "Say OK" }],
    max_tokens: 8,
    stream: false,
    reasoning_effort: "none",
  }, KEY);
  const usage = usageOf(result.body);
  const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
  record({
    name: 'DeepSeek reasoning_effort "none" is a real off switch (reasoning_tokens 0)',
    costClass: "bounded",
    pass: result.status === 200 && reasoning === 0,
    detail: `HTTP ${result.status}, reasoning_tokens=${reasoning ?? "?"}`,
    model: MODELS[1],
    bound: "max_tokens=8",
    usage,
  });
}
{
  const result = await boundedPost(`${BASE}/chat/completions`, {
    model: MODELS[2],
    messages: [{ role: "user", content: "2+2?" }],
    max_tokens: 8,
    stream: false,
    reasoning_effort: "low",
  }, KEY);
  const usage = usageOf(result.body);
  const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
  record({
    name: 'GLM effort "low" is the measured floor (reasoning_tokens 0 on trivial prompts)',
    costClass: "bounded",
    pass: result.status === 200 && reasoning === 0,
    detail: `HTTP ${result.status}, reasoning_tokens=${reasoning ?? "?"}`,
    model: MODELS[2],
    bound: "max_tokens=8",
    usage,
  });
}
{
  const result = await boundedPost(`${BASE}/chat/completions`, {
    model: MODELS[0],
    messages: [{ role: "user", content: "Say OK" }],
    max_tokens: 8,
    stream: false,
    reasoning_effort: "none",
  }, KEY);
  const inlineThink = result.body.includes("<think>");
  record({
    name: "MiniMax still reasons inline with effort none (forced thinker)",
    costClass: "bounded",
    pass: result.status === 200 && inlineThink,
    detail: `HTTP ${result.status}, inline <think> present: ${inlineThink}`,
    model: MODELS[0],
    bound: "max_tokens=8",
    usage: usageOf(result.body),
  });
}
{
  // The measured legal vocabulary, one accepted value per model beyond none/low.
  for (const id of MODELS) {
    const result = await boundedPost(`${BASE}/chat/completions`, {
      model: id,
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 1,
      reasoning_effort: "medium",
    }, KEY);
    const ok = result.status === 200 || (result.status === 400 && /unsupported value/.test(result.body));
    record({
      name: `effort vocabulary: "medium" on ${id} (200 accepted or free 400 — never a hang)`,
      costClass: result.status === 200 ? "bounded" : "free",
      pass: ok,
      detail: `HTTP ${result.status}`,
      model: id,
      bound: "max_tokens=1",
      usage: usageOf(result.body),
    });
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

// ── Ledger: itemize every accepted call, fail on a hole ─────────────────────
const accepted = checks.filter((c) => c.costClass === "bounded");
console.log("\nLedger (accepted = billed against the grant):");
let totalIn = 0;
let totalOut = 0;
let holes = 0;
for (const c of accepted) {
  const input = c.usage?.prompt_tokens ?? c.usage?.input_tokens;
  const output = c.usage?.completion_tokens ?? c.usage?.output_tokens;
  if (input === undefined || output === undefined) holes += 1;
  totalIn += input ?? 0;
  totalOut += output ?? 0;
  console.log(
    `  ${c.pass ? "ok" : "FAIL"}  ${c.model ?? "-"}  ${c.bound ?? "-"}  ` +
      `in=${input ?? "?"} out=${output ?? "?"}  ${c.name}`,
  );
}
const usd = ((totalIn + totalOut) * 0.02) / 1_000_000;
console.log(`  total: in=${totalIn} out=${totalOut} tokens ≈ $${usd.toFixed(8)} at list rate`);
console.log("  usd_out_of_pocket: $0 (free grant tokens only)");

const failed = checks.filter((c) => !c.pass);
if (holes > 0) {
  console.error(`\n[FAIL] ledger has ${holes} row(s) without captured usage`);
  process.exitCode = 1;
}
if (failed.length > 0) {
  console.error(`\n${failed.length} check(s) FAILED:`);
  for (const c of failed) console.error(`  - ${c.name}: ${c.detail}`);
  process.exitCode = 1;
} else {
  console.log(`\nAll ${checks.length} checks passed.`);
}

async function sha12(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}
