/**
 * Provider assembly.
 *
 * Split out from `index.ts` so it loads under plain Node (and `node --test`):
 * everything here resolves through pi-ai's core entrypoint. The one symbol that
 * does not — `openAICompletionsApi` / `openAIResponsesApi`, which pi's loader
 * serves from the compat entrypoint — is injected by `index.ts` instead of
 * imported here, and exactly one surface's adapter is constructed per
 * registration (see models.ts § Surface policy).
 */

import {
  createProvider,
  envApiKeyAuth,
  type ApiKeyAuth,
  type Provider,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import { fetchDahlModels } from "./discovery.ts";
import {
  API_KEY_ENV_VAR,
  API_KEYS_URL,
  buildModels,
  DOCS_TOKENS_URL,
  PROVIDER_ID,
  resolveBaseUrl,
  type GatewayApi,
} from "./models.ts";

export { API_KEYS_URL, DOCS_TOKENS_URL };
export const API_KEY_AUTH_NAME = "Dahl API key";
export { API_KEY_ENV_VAR, BASE_URL_ENV_VAR, SURFACE_ENV_VAR } from "./models.ts";

type EnvReader = (name: string) => string | undefined;

const processEnv: EnvReader = (name) =>
  typeof process !== "undefined" ? process.env?.[name] : undefined;

/** An id that cannot exist; a valid key gets a pre-inference 404, a dead one 401. */
export const PROBE_MODEL_ID = "__pi_dahl_probe_nonexistent__";

export interface ProbeResult {
  /** True only when the gateway answered the impossible-id 404 (key accepted). */
  accepted: boolean;
  /** True when the gateway rejected the credential itself (401/403). */
  rejected: boolean;
  status: number;
  detail: string;
}

/**
 * Interpret the impossible-model response. Pure so the table is unit-testable
 * without a network. Measured 2026-11-26/27 on BOTH surfaces:
 *   404 {"error":{"code":"model_not_found","message":"This model is not
 *       currently offered: … Available models: …"}}  -> key accepted
 *   401 {"error":{"code":"invalid_api_key","message":"Missing API token"}}   -> no/bad key
 *   401 {"error":{"code":"invalid_api_key","message":"invalid API token"}}   -> fake key
 * Auth runs before body validation on this gateway (empty body + real key
 * answers 400 "messages is required"; empty body + no/fake key answers 401),
 * so the impossible-id probe splits the credentials without inference.
 */
export function classifyProbeResponse(status: number, body: string): ProbeResult {
  const detail = body.trim().slice(0, 300);
  if (status === 404 && /model_not_found/i.test(body)) {
    return { accepted: true, rejected: false, status, detail };
  }
  if (status === 401 || status === 403) {
    return { accepted: false, rejected: true, status, detail };
  }
  return { accepted: false, rejected: false, status, detail };
}

/**
 * Zero-inference key validation. Never throws: a network failure or an
 * unexpected status leaves the credential usable rather than blocking login.
 */
export async function probeKey(
  baseUrl: string,
  key: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs = 8_000,
): Promise<ProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(
      `${baseUrl.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: PROBE_MODEL_ID,
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 1,
        }),
        signal: controller.signal,
      },
    );
    return classifyProbeResponse(response.status, await response.text());
  } catch {
    return { accepted: false, rejected: false, status: 0, detail: "network/timeout during probe" };
  } finally {
    clearTimeout(timer);
  }
}

export interface AuthDeps {
  fetchImpl?: typeof fetch;
}

/**
 * Standard stored-key-then-env resolution with three Dahl touches: the account
 * page during `/login`, whitespace trimming on both paths, and a free
 * impossible-model probe that rejects a dead key before it is saved.
 */
export function dahlApiKeyAuth(deps: AuthDeps = {}): ApiKeyAuth {
  const base = envApiKeyAuth(API_KEY_AUTH_NAME, [API_KEY_ENV_VAR]);
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  return {
    ...base,

    async login(interaction) {
      interaction.signal.throwIfAborted();
      interaction.notify({
        type: "info",
        message:
          "Dahl keys live on the account page (sign-in is browser-only); allocate " +
          "pool tokens to the key or it answers 402 until funded:",
        links: [
          { url: API_KEYS_URL, label: "Dahl account" },
          { url: DOCS_TOKENS_URL, label: "Tokens & keys docs" },
        ],
      });
      const entered = await interaction.prompt({
        type: "secret",
        message: API_KEY_AUTH_NAME,
        placeholder: "dahl_…",
      });
      interaction.signal.throwIfAborted();
      const key = entered.trim();
      if (!key) throw new Error("No API key entered.");
      if (!key.startsWith("dahl_")) {
        // Accept it anyway — rejecting on shape would lock users out the
        // moment Dahl changes its key format.
        interaction.notify({
          type: "info",
          message: "That does not look like a Dahl key (expected dahl_…). Saving it regardless.",
        });
      }

      const probe = await probeKey(resolveBaseUrl(), key, fetchImpl);
      if (probe.rejected) {
        throw new Error(
          `Dahl rejected this key (HTTP ${probe.status}: ${probe.detail}). ` +
            `Check it at ${API_KEYS_URL} and try again.`,
        );
      }
      if (!probe.accepted) {
        interaction.notify({
          type: "info",
          message:
            `Could not verify the key online (HTTP ${probe.status}: ${probe.detail}). ` +
            "Saving it anyway — remove it with /logout if requests fail.",
        });
      }
      return { type: "api_key", key };
    },

    async resolve(input) {
      const resolved = await base.resolve(input);
      const key = resolved?.auth.apiKey?.trim();
      if (!resolved || !key) return undefined;
      return { ...resolved, auth: { ...resolved.auth, apiKey: key } };
    },
  };
}

/**
 * Build the `dahl` provider for ONE wire surface.
 *
 * `models` is the curated baseline, always present and never network-dependent.
 * `fetchModels` layers live discovery on top (public listing): pi merges the
 * overlay per id, persists it through its own ModelsStore and restores it
 * offline, so a new upstream id shows up without a catalog edit while a failed
 * listing degrades to the baseline. `streams` must be the adapter matching
 * `api`; only that one is registered (see models.ts § Surface policy).
 */
export function buildDahlProvider(
  api: GatewayApi,
  streams: ProviderStreams,
  env: EnvReader = processEnv,
  baseUrl: string = resolveBaseUrl(env),
): Provider<GatewayApi> {
  return createProvider<GatewayApi>({
    id: PROVIDER_ID,
    name: "Dahl Inference",
    baseUrl,
    auth: { apiKey: dahlApiKeyAuth() },
    models: buildModels(api, baseUrl),
    fetchModels: (context) => fetchDahlModels(api, baseUrl, context),
    api: streams,
  });
}
