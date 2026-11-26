/**
 * Discovery overlay: listing parse, the known = registered ∪ excluded
 * predicate, overlay selection, and the never-throw fetch contract.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID, EXCLUDED_MODELS } from "../catalog.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";
import {
  buildOverlay,
  fetchDahlModels,
  isKnownId,
  parseListing,
  selectOverlayIds,
} from "../discovery.ts";
import { MODELS_LISTING } from "./fixtures.ts";

function refreshContext(overrides: Partial<RefreshModelsContext> = {}): RefreshModelsContext {
  return {
    allowNetwork: true,
    signal: new AbortController().signal,
    ...overrides,
  } as RefreshModelsContext;
}

describe("parseListing", () => {
  test("extracts ids from the recorded public listing", () => {
    const rows = parseListing(JSON.parse(MODELS_LISTING));
    assert.deepEqual(
      rows.map((r) => r.id).sort(),
      ["MiniMaxAI/MiniMax-M2.7", "deepseek-ai/DeepSeek-V4-Flash-0731", "zai-org/GLM-5.3-Flash"].sort(),
    );
    // The listing carries only id/object/created/owned_by — no limits to read.
    assert.deepEqual(Object.keys(rows[0]), ["id"]);
  });

  test("garbage in, empty out — never throws", () => {
    assert.deepEqual(parseListing(null), []);
    assert.deepEqual(parseListing({}), []);
    assert.deepEqual(parseListing({ data: "nope" }), []);
    assert.deepEqual(parseListing({ data: [{ id: "  " }, { nope: 1 }, null] }), []);
  });
});

describe("known = registered ∪ excluded (C28)", () => {
  test("registered ids are known, case- and whitespace-normalised", () => {
    assert.equal(isKnownId("MiniMaxAI/MiniMax-M2.7"), true);
    assert.equal(isKnownId("minimaxai/minimax-m2.7"), true);
    assert.equal(isKnownId("  zai-org/GLM-5.3-Flash "), true);
  });

  test("excluded ids are known under every spelling, so a refresh cannot re-add them", () => {
    for (const id of Object.keys(EXCLUDED_MODELS)) {
      assert.equal(isKnownId(id), true, id);
      assert.equal(isKnownId(id.toUpperCase()), true, id);
    }
    assert.equal(isKnownId("Qwen/Qwen3.8-Flash-Next"), true);
    assert.equal(isKnownId("qwen/qwen3.8-flash-next"), true);
  });

  test("an undecided id is not known", () => {
    assert.equal(isKnownId("some/brand-new-model"), false);
  });
});

describe("overlay selection and construction", () => {
  test("keeps only undecided, chat-capable ids", () => {
    const rows = [
      { id: "MiniMaxAI/MiniMax-M2.7" }, // registered
      { id: "moonshotai/Kimi-K2.6" }, // excluded (retired)
      { id: "Qwen/Qwen3.8-Flash-Next" }, // excluded (not yet served)
      { id: "acme/embedding-large" }, // non-chat family
      { id: "acme/new-chat-model" }, // the only overlay candidate
    ];
    assert.deepEqual(selectOverlayIds(rows).map((r) => r.id), ["acme/new-chat-model"]);
  });

  test("an overlay model is reasoning-off, conservatively windowed, flat-priced", () => {
    const [model] = buildOverlay([{ id: "acme/new-chat-model" }], "openai-responses", DEFAULT_BASE_URL);
    assert.equal(model.id, "acme/new-chat-model");
    assert.equal(model.provider, PROVIDER_ID);
    assert.equal(model.api, "openai-responses");
    assert.equal(model.reasoning, false);
    assert.equal("thinkingLevelMap" in model, false);
    assert.equal(model.contextWindow, 32_768);
    assert.equal(model.cost.input, 0.02);
    assert.equal(model.cost.cacheWrite, 0);
  });

  test("the recorded live listing yields an EMPTY overlay today (all ids known)", () => {
    const overlay = buildOverlay(parseListing(JSON.parse(MODELS_LISTING)), "openai-completions", DEFAULT_BASE_URL);
    assert.deepEqual(overlay, []);
    assert.equal(CATALOG_BY_ID.size, 3);
  });
});

describe("fetchDahlModels never throws, never prunes", () => {
  test("allowNetwork:false returns [] without dialing", async () => {
    const rows = await fetchDahlModels("openai-completions", DEFAULT_BASE_URL, refreshContext({ allowNetwork: false }));
    assert.deepEqual(rows, []);
  });

  test("an aborted signal returns [] without dialing", async () => {
    const controller = new AbortController();
    controller.abort();
    const rows = await fetchDahlModels(
      "openai-completions",
      DEFAULT_BASE_URL,
      refreshContext({ signal: controller.signal }),
    );
    assert.deepEqual(rows, []);
  });

  test("a failing fetch degrades to the baseline ([]), never rejects", async () => {
    // globalThis.fetch is the no-network throwing stub — any attempt surfaces
    // here, and the contract says the provider must survive it.
    const rows = await fetchDahlModels("openai-completions", DEFAULT_BASE_URL, refreshContext());
    assert.deepEqual(rows, []);
  });

  test("a non-OK response degrades to []", async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response("nope", { status: 503 })) as unknown as typeof fetch;
      const rows = await fetchDahlModels("openai-responses", DEFAULT_BASE_URL, refreshContext());
      assert.deepEqual(rows, []);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("a successful public listing (no auth header) maps to overlay models", async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: any, init: any) => {
        assert.equal(String(input), "https://inference.dahl.global/v1/models");
        assert.equal(init?.headers, undefined, "the listing is public — no Authorization");
        return new Response(MODELS_LISTING, { status: 200 });
      }) as unknown as typeof fetch;
      const rows = await fetchDahlModels("openai-completions", DEFAULT_BASE_URL, refreshContext());
      assert.deepEqual(rows, [], "today's listing is fully known -> additive overlay stays empty");
    } finally {
      globalThis.fetch = original;
    }
  });
});
