/**
 * Model conversion and the two env switches. Pure functions, no network.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { ThinkingLevel } from "@earendil-works/pi-ai";
import { CATALOG } from "../catalog.ts";
import {
  buildModels,
  CHAT_COMPAT,
  DEFAULT_BASE_URL,
  DEFAULT_SURFACE,
  entryToModel,
  guessContextWindow,
  PROVIDER_ID,
  RESPONSES_COMPAT,
  resolveBaseUrl,
  resolveSurface,
  unknownModelToModel,
} from "../models.ts";

const env = (vars: Record<string, string | undefined>) => (n: string) => vars[n];

describe("surface switch (DAHL_SURFACE)", () => {
  test("defaults to responses (house priority)", () => {
    assert.deepEqual(resolveSurface(env({})), { api: DEFAULT_SURFACE, recognized: true });
    assert.equal(DEFAULT_SURFACE, "openai-responses");
  });

  test("accepts both the pi api ids and the short names", () => {
    assert.equal(resolveSurface(env({ DAHL_SURFACE: "chat" })).api, "openai-completions");
    assert.equal(resolveSurface(env({ DAHL_SURFACE: "CHAT " })).api, "openai-completions");
    assert.equal(resolveSurface(env({ DAHL_SURFACE: "completions" })).api, "openai-completions");
    assert.equal(resolveSurface(env({ DAHL_SURFACE: "responses" })).api, "openai-responses");
    assert.equal(resolveSurface(env({ DAHL_SURFACE: "openai-responses" })).api, "openai-responses");
  });

  test("an unrecognized value falls back to the default AND reports itself (P52)", () => {
    // A typo must register the default (never fail startup) but must not pass
    // silently: index.ts warns from session_start when recognized is false.
    const r = resolveSurface(env({ DAHL_SURFACE: "completio" }));
    assert.equal(r.api, DEFAULT_SURFACE);
    assert.equal(r.requested, "completio");
    assert.equal(r.recognized, false);
    // Whitespace-only is "unset", not "requested".
    assert.deepEqual(resolveSurface(env({ DAHL_SURFACE: "   " })).requested, undefined);
  });
});

describe("base URL", () => {
  test("defaults to the measured base and trims an override's trailing slashes", () => {
    assert.equal(resolveBaseUrl(env({})), DEFAULT_BASE_URL);
    assert.equal(DEFAULT_BASE_URL, "https://inference.dahl.global/v1");
    assert.equal(
      resolveBaseUrl(env({ DAHL_BASE_URL: "https://proxy.example/dahl///" })),
      "https://proxy.example/dahl",
    );
  });
});

describe("compat pins", () => {
  test("chat pins the measured field names and suppresses the unmeasured ones", () => {
    assert.equal(CHAT_COMPAT.maxTokensField, "max_tokens"); // enforced, measured 2026-11-26
    assert.equal(CHAT_COMPAT.thinkingFormat, "openai");
    assert.equal(CHAT_COMPAT.supportsReasoningEffort, true); // accepted per value 2026-11-27
    assert.equal(CHAT_COMPAT.supportsDeveloperRole, false); // system is the measured role
    assert.equal(CHAT_COMPAT.supportsStore, false); // never probed on chat -> not sent
    assert.equal(CHAT_COMPAT.supportsStrictMode, false); // $ref forbidden, 256-node cap (#8136)
    assert.equal(CHAT_COMPAT.supportsLongCacheRetention, false); // no TTL documented
    assert.equal(CHAT_COMPAT.supportsUsageInStreaming, true);
    assert.equal(CHAT_COMPAT.supportsFinishReason, true);
    assert.equal(CHAT_COMPAT.requiresToolResultName, true); // measured replay carried name
    assert.equal(CHAT_COMPAT.requiresNonNullAssistantContent, false); // null accepted 2026-11-27
    assert.equal(CHAT_COMPAT.requiresReasoningContentOnAssistantMessages, false);
  });

  test("responses pins only measured/documented flags", () => {
    assert.equal(RESPONSES_COMPAT.supportsMaxOutputTokens, true); // enforced, measured 2026-11-27
    assert.equal(RESPONSES_COMPAT.supportsDeveloperRole, false); // system items measured accepted
    assert.equal(RESPONSES_COMPAT.supportsLongCacheRetention, false);
    assert.equal(RESPONSES_COMPAT.supportsExplicitPromptCacheMode, false);
    assert.equal(RESPONSES_COMPAT.supportsStrictMode, false);
    assert.equal(RESPONSES_COMPAT.supportsMidConvoEffort, false); // configuration_update unprobed
  });
});

describe("entryToModel", () => {
  test("wires one api per conversion and keeps the shared fields identical", () => {
    for (const entry of CATALOG) {
      const chat = entryToModel(entry, "openai-completions", DEFAULT_BASE_URL);
      const resp = entryToModel(entry, "openai-responses", DEFAULT_BASE_URL);
      assert.equal(chat.api, "openai-completions");
      assert.equal(resp.api, "openai-responses");
      for (const m of [chat, resp]) {
        assert.equal(m.id, entry.id);
        assert.equal(m.provider, PROVIDER_ID);
        assert.equal(m.baseUrl, DEFAULT_BASE_URL);
        assert.equal(m.contextWindow, entry.contextWindow);
        assert.equal(m.maxTokens, entry.maxTokens);
        assert.equal(m.reasoning, true);
        assert.deepEqual(m.input, ["text"]);
        // Flat documented rate, in USD per 1M.
        assert.deepEqual(
          { input: m.cost.input, output: m.cost.output, cacheRead: m.cost.cacheRead, cacheWrite: m.cost.cacheWrite },
          { input: 0.02, output: 0.02, cacheRead: 0.02, cacheWrite: 0 },
        );
        // A reasoning model carries its level map — and never without reasoning.
        assert.ok(m.thinkingLevelMap, `${entry.id} lost its level map`);
      }
      assert.deepEqual(chat.compat, { ...CHAT_COMPAT });
      assert.deepEqual(resp.compat, { ...RESPONSES_COMPAT });
    }
  });

  test("the surface's own terminal path is what the adapter will append", () => {
    const chat = entryToModel(CATALOG[0], "openai-completions", DEFAULT_BASE_URL);
    const resp = entryToModel(CATALOG[0], "openai-responses", DEFAULT_BASE_URL);
    assert.equal(`${chat.baseUrl}/chat/completions`, "https://inference.dahl.global/v1/chat/completions");
    assert.equal(`${resp.baseUrl}/responses`, "https://inference.dahl.global/v1/responses");
  });
});

describe("unknown (overlay) models", () => {
  test("an unmeasured id gets no thinking control and conservative windows", () => {
    const chat = unknownModelToModel("some/new-model", "openai-completions", DEFAULT_BASE_URL);
    assert.equal(chat.reasoning, false);
    assert.equal("thinkingLevelMap" in chat, false, "a map beside reasoning:false contradicts itself");
    assert.equal(chat.maxTokens, 8_192);
    assert.equal(chat.contextWindow, 32_768); // conservative floor by default
    assert.equal(chat.cost.input, 0.02); // the flat rate is provider-wide (documented)
    assert.equal(chat.api, "openai-completions");

    const resp = unknownModelToModel("deepseek-ai/DeepSeek-V9", "openai-responses", DEFAULT_BASE_URL);
    assert.equal(resp.contextWindow, 400_000, "family heuristic from the docs table");
    assert.equal(resp.api, "openai-responses");
    assert.equal(unknownModelToModel("MiniMaxAI/MiniMax-M9", "openai-completions", DEFAULT_BASE_URL).contextWindow, 180_000);
    assert.equal(unknownModelToModel("zai-org/GLM-9", "openai-completions", DEFAULT_BASE_URL).contextWindow, 400_000);
    assert.equal(guessContextWindow("totally-unknown/id"), 32_768);
  });

  test("buildModels maps the whole catalog for the active surface", () => {
    assert.equal(buildModels("openai-completions", DEFAULT_BASE_URL).length, CATALOG.length);
    assert.equal(buildModels("openai-responses", DEFAULT_BASE_URL).length, CATALOG.length);
    for (const m of buildModels("openai-responses", DEFAULT_BASE_URL)) {
      assert.equal(m.api, "openai-responses");
    }
  });
});

describe("level maps survive conversion verbatim", () => {
  test("null stays null and strings stay strings for every pi level", () => {
    const levels: ThinkingLevel[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
    for (const entry of CATALOG) {
      const model = entryToModel(entry, "openai-completions", DEFAULT_BASE_URL);
      assert.ok(model.thinkingLevelMap);
      for (const level of levels) {
        const expected = (entry.thinking as { levels: Record<string, string | null> }).levels[level];
        assert.equal(model.thinkingLevelMap![level], expected, `${entry.id}.${level}`);
      }
      const off = (entry.thinking as { levels: Record<string, string | null> }).levels.off;
      assert.equal(model.thinkingLevelMap!.off, off, `${entry.id}.off`);
    }
  });
});
