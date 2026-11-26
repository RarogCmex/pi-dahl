/**
 * Catalog invariants — the data itself, not the functions that read it.
 * A hand-edited row that breaks a rule fails here instead of at runtime.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  CATALOG,
  CATALOG_BY_ID,
  EXCLUDED_ID_RE,
  EXCLUDED_MODELS,
  PRICE_NOTE,
  USD_PER_1M,
} from "../catalog.ts";

const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** The measured-accepted effort vocabulary on this gateway (2026-11-27): every
 *  value pi can send answered 200 on all three ids; an illegal enum answers a
 *  free 400. The maps may only ever emit these tokens. */
const ACCEPTED_EFFORT_TOKENS = new Set([
  "none", "low", "minimal", "medium", "high", "xhigh", "max",
]);

describe("catalog invariants", () => {
  test("ids are unique and match the gateway's exact shape", () => {
    const ids = CATALOG.map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) {
      assert.match(id, /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/, `${id} is not vendor/model shaped`);
    }
    // The live listing is the source of truth (GET /v1/models, 2026-11-26).
    assert.deepEqual([...ids].sort(), [
      "MiniMaxAI/MiniMax-M2.7",
      "deepseek-ai/DeepSeek-V4-Flash-0731",
      "zai-org/GLM-5.3-Flash",
    ].sort());
  });

  test("excluded ids are absent from the catalog and non-overlapping with it", () => {
    for (const id of Object.keys(EXCLUDED_MODELS)) {
      assert.equal(CATALOG_BY_ID.has(id), false, `${id} must not be registered`);
      assert.ok(EXCLUDED_MODELS[id].length > 10, `${id} needs a real reason`);
    }
    assert.ok(EXCLUDED_ID_RE.test("some/embedding-model"));
    assert.equal(EXCLUDED_ID_RE.test("MiniMaxAI/MiniMax-M2.7"), false);
    assert.ok(PRICE_NOTE.includes("0.02"));
  });

  test("windows: contextWindow >= maxTokens, both positive", () => {
    for (const e of CATALOG) {
      assert.ok(e.contextWindow >= e.maxTokens, e.id);
      assert.ok(e.maxTokens > 0, e.id);
    }
  });

  test("pricing is the documented flat rate on every entry conversion input", () => {
    // USD per 1M; the flat rate is provider-wide (docs 2026-11-26).
    assert.deepEqual(USD_PER_1M, { input: 0.02, output: 0.02, cacheRead: 0.02, cacheWrite: 0 });
    // A cache hit never costs more than a miss (cacheRead <= input).
    assert.ok(USD_PER_1M.cacheRead <= USD_PER_1M.input);
  });

  test("every entry is a reasoner with a complete, measured-vocabulary effort map", () => {
    for (const e of CATALOG) {
      assert.equal(e.reasoning, true, e.id);
      assert.equal(e.thinking.kind, "effort", e.id);
      if (e.thinking.kind !== "effort") continue;
      const levels = e.thinking.levels;
      // Complete map: every pi level present, so nothing falls back to pi's
      // raw level name (an omitted entry passes the raw name through — T3).
      for (const level of PI_LEVELS) {
        assert.ok(level in levels, `${e.id}: ${level} missing from the map`);
      }
      // Every emitted token was measured accepted; null = hidden, not leaked.
      for (const [level, token] of Object.entries(levels)) {
        if (token === null) continue;
        assert.ok(
          ACCEPTED_EFFORT_TOKENS.has(token),
          `${e.id}.${level} emits unmeasured token ${String(token)}`,
        );
      }
      assert.ok(e.thinkingNote.length > 20, `${e.id} needs a provenance note`);
    }
  });

  test("only models with a measured off switch map `off` to a string", () => {
    const byId = new Map(CATALOG.map((e) => [e.id, e]));
    // DeepSeek: reasoning_effort "none" measured to zero the reasoning (both
    // surfaces, 2026-11-26/27). MiniMax and GLM have no measured off switch.
    assert.equal((byId.get("deepseek-ai/DeepSeek-V4-Flash-0731")!.thinking as any).levels.off, "none");
    assert.equal((byId.get("MiniMaxAI/MiniMax-M2.7")!.thinking as any).levels.off, null);
    assert.equal((byId.get("zai-org/GLM-5.3-Flash")!.thinking as any).levels.off, null);
    // GLM's floor is the measured zero-reasoning token `low`, reached via
    // minimal so the upward clamp of a hidden off lands there (T5).
    assert.equal((byId.get("zai-org/GLM-5.3-Flash")!.thinking as any).levels.minimal, "low");
  });

  test("every entry is text-only (vision is not offered, docs 2026-11-26)", () => {
    for (const e of CATALOG) {
      assert.deepEqual(e.input, ["text"], e.id);
    }
  });
});
