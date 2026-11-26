/**
 * Provider assembly: the zero-inference login oracle and the createProvider
 * wiring. No network — probeKey runs against an injected fetch.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { Provider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  buildDahlProvider,
  classifyProbeResponse,
  probeKey,
  PROBE_MODEL_ID,
} from "../provider.ts";
import { CHAT_401_FAKE, CHAT_401_MISSING, CHAT_404_MODEL_NOT_FOUND } from "./fixtures.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";

const BASE = DEFAULT_BASE_URL;

function stubFetch(status: number, body: string): typeof fetch {
  return (async () =>
    new Response(body, { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
}

describe("classifyProbeResponse (measured dialects, 2026-11-26/27)", () => {
  test("impossible-id 404 with model_not_found means the key is accepted", () => {
    const r = classifyProbeResponse(404, CHAT_404_MODEL_NOT_FOUND);
    assert.equal(r.accepted, true);
    assert.equal(r.rejected, false);
    assert.ok(r.detail.includes("model_not_found"));
  });

  test("401 invalid_api_key means rejected — both measured message variants", () => {
    for (const body of [CHAT_401_MISSING, CHAT_401_FAKE]) {
      const r = classifyProbeResponse(401, body);
      assert.equal(r.rejected, true, body.slice(0, 40));
      assert.equal(r.accepted, false);
    }
    assert.equal(classifyProbeResponse(403, "forbidden").rejected, true);
  });

  test("anything else is unknown (login saves with a warning, never blocks)", () => {
    for (const status of [0, 400, 429, 500]) {
      const r = classifyProbeResponse(status, "whatever");
      assert.equal(r.accepted, false);
      assert.equal(r.rejected, false);
      assert.equal(r.status, status);
    }
  });
});

describe("probeKey (injected fetch, bounded, zero-inference)", () => {
  test("posts the impossible id with max_tokens 1 to the chat endpoint", async () => {
    let seen: { url: string; init?: any } | undefined;
    const fetchImpl = (async (input: any, init: any) => {
      seen = { url: String(input), init };
      return new Response(CHAT_404_MODEL_NOT_FOUND, { status: 404 });
    }) as unknown as typeof fetch;
    const r = await probeKey(BASE, "dahl_test_key_not_real", fetchImpl);
    assert.equal(r.accepted, true);
    assert.equal(seen!.url, `${BASE}/chat/completions`);
    const body = JSON.parse(seen!.init.body);
    assert.equal(body.model, PROBE_MODEL_ID);
    assert.equal(body.max_tokens, 1);
    assert.equal(seen!.init.headers.authorization, "Bearer dahl_test_key_not_real");
  });

  test("a dead key reads as rejected", async () => {
    const r = await probeKey(BASE, "dahl_bad", stubFetch(401, CHAT_401_MISSING));
    assert.equal(r.rejected, true);
    assert.equal(r.accepted, false);
  });

  test("network failure is unknown, never a throw (login must not be blocked)", async () => {
    const fetchImpl = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const r = await probeKey(BASE, "dahl_x", fetchImpl);
    assert.equal(r.accepted, false);
    assert.equal(r.rejected, false);
    assert.equal(r.status, 0);
  });
});

describe("buildDahlProvider wiring", () => {
  function build(): Provider<any> {
    return buildDahlProvider("openai-completions", openAICompletionsApi(), () => undefined, BASE);
  }

  test("registers id/name/base with the curated baseline and a live overlay", () => {
    const provider = build();
    assert.equal(provider.id, PROVIDER_ID);
    assert.equal(provider.name, "Dahl Inference");
    assert.equal(provider.baseUrl, BASE);
    const models = provider.getModels();
    assert.equal(models.length, 3);
    for (const m of models) {
      assert.equal(m.provider, PROVIDER_ID);
      assert.equal(m.api, "openai-completions", "this build registered the chat surface");
      assert.equal(m.baseUrl, BASE);
      assert.ok(m.reasoning);
      assert.ok(m.thinkingLevelMap);
    }
    assert.ok(typeof provider.refreshModels === "function", "fetchModels surfaces as refreshModels");
    assert.ok(provider.auth.apiKey, "the provider must offer /login on auth presence");
  });

  test("the base URL is re-resolved per build, not captured once", () => {
    const override = buildDahlProvider(
      "openai-responses",
      openAICompletionsApi(),
      (n) => (n === "DAHL_BASE_URL" ? "https://proxy.example/dahl" : undefined),
    );
    assert.equal(override.baseUrl, "https://proxy.example/dahl");
    assert.equal(override.getModels()[0].baseUrl, "https://proxy.example/dahl");
  });
});
