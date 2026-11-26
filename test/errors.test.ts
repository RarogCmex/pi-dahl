/**
 * Error layer: composition by pi's real adapter, classification before and
 * after our rewrites (negative safety against pi's REAL classifiers), and the
 * inline-`think` extraction.
 *
 * The strings are never remembered: each recorded body is driven through
 * pi-ai's actual adapter and the `errorMessage` it composes is what the
 * assertions see (canon: "print what pi composes").
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  getOverflowPatterns,
  isContextOverflow,
  isRetryableAssistantError,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import {
  CHAT_400_BAD_EFFORT,
  CHAT_400_MESSAGES_REQUIRED,
  CHAT_401_FAKE,
  CHAT_401_MISSING,
  CHAT_404_MODEL_NOT_FOUND,
  CHAT_429_MODEL_CONCURRENCY,
  CHAT_MINIMAX_INLINE_CONTENT,
  DOCUMENTED_402_COVERAGE,
  DOCUMENTED_402_EXHAUSTED,
  RESPONSES_400_MODEL_REQUIRED,
  RESPONSES_401_MISSING,
  RESPONSES_404_MODEL_NOT_FOUND,
} from "./fixtures.ts";
import {
  assistantError,
  composeError,
  context,
  model,
} from "./helpers.ts";
import {
  classifyDahlError,
  clarifyDahlError,
  extractInlineThinking,
  needsPersistentHelp,
  rewriteDahlMessage,
  splitInlineThinking,
} from "../errors.ts";

const chatApi = openAICompletionsApi();
const responsesApi = openAIResponsesApi();

interface Composed {
  chat: string;
  responses?: string;
}

/** Compose every recorded body through the real adapters (chat always, responses where probed). */
async function composeAll(): Promise<Record<string, Composed>> {
  const chatModel = model("deepseek-ai/DeepSeek-V4-Flash-0731", "openai-completions");
  const respModel = model("deepseek-ai/DeepSeek-V4-Flash-0731", "openai-responses");
  const cases: Record<string, { status: number; body: string; responses?: boolean }> = {
    "401 missing": { status: 401, body: CHAT_401_MISSING, responses: true },
    "401 fake": { status: 401, body: CHAT_401_FAKE },
    "404 model_not_found": { status: 404, body: CHAT_404_MODEL_NOT_FOUND, responses: true },
    "429 model_concurrency": { status: 429, body: CHAT_429_MODEL_CONCURRENCY },
    "400 bad effort": { status: 400, body: CHAT_400_BAD_EFFORT },
    "400 messages required": { status: 400, body: CHAT_400_MESSAGES_REQUIRED },
    "400 responses model required": { status: 400, body: RESPONSES_400_MODEL_REQUIRED, responses: true },
    "402 documented exhausted": { status: 402, body: DOCUMENTED_402_EXHAUSTED },
    "402 documented coverage": { status: 402, body: DOCUMENTED_402_COVERAGE },
  };
  const out: Record<string, Composed> = {};
  for (const [label, spec] of Object.entries(cases)) {
    const chat = await composeError(chatApi, chatModel, spec.status, spec.body);
    assert.equal(chat.stopReason, "error", label);
    const composed: Composed = { chat: chat.errorMessage ?? "" };
    assert.ok(composed.chat.length > 0, `${label}: adapter composed no message`);
    if (spec.responses) {
      const resp = await composeError(responsesApi, respModel, spec.status, spec.body);
      assert.equal(resp.stopReason, "error", `${label} (responses)`);
      composed.responses = resp.errorMessage ?? "";
      assert.ok(composed.responses.length > 0, `${label}: responses composed no message`);
    }
    out[label] = composed;
  }
  // RESPONSES_401_MISSING is a separate fixture with the same shape.
  const r401 = await composeError(responsesApi, respModel, 401, RESPONSES_401_MISSING);
  out["responses 401"] = { chat: r401.errorMessage ?? "", responses: r401.errorMessage ?? "" };
  const r404 = await composeError(responsesApi, respModel, 404, RESPONSES_404_MODEL_NOT_FOUND);
  out["responses 404"] = { chat: r404.errorMessage ?? "", responses: r404.errorMessage ?? "" };
  return out;
}

const composed = await composeAll();

describe("what pi already gets right (measured composition, no rewrite needed)", () => {
  test("the status token and vendor code survive flattening on both surfaces", () => {
    assert.match(composed["401 missing"].chat, /^401:?\s/);
    assert.match(composed["401 missing"].chat, /invalid_api_key/);
    assert.match(composed["401 missing"].chat, /Missing API token/);
    assert.match(composed["404 model_not_found"].chat, /model_not_found/);
    assert.match(composed["404 model_not_found"].chat, /Available models/);
    assert.match(composed["429 model_concurrency"].chat, /429/);
    assert.match(composed["429 model_concurrency"].chat, /model_concurrency/);
    // responses composes the same dialect (measured 2026-11-27)
    assert.match(composed["responses 401"].responses!, /invalid_api_key/);
    assert.match(composed["responses 404"].responses!, /model_not_found/);
    assert.match(composed["400 responses model required"].responses!, /model is required/);
  });

  test("retry classification: 429 stays retryable, 401/402/404/400 do not", () => {
    const retry = (msg: string) => isRetryableAssistantError(assistantError(msg));
    assert.equal(retry(composed["429 model_concurrency"].chat), true, "capacity throttle must retry");
    for (const label of [
      "401 missing",
      "401 fake",
      "404 model_not_found",
      "400 bad effort",
      "400 messages required",
      "402 documented exhausted",
      "402 documented coverage",
    ]) {
      assert.equal(retry(composed[label].chat), false, `${label} must not retry`);
    }
  });

  test("none of the recorded bodies is an overflow trigger (no compaction risk)", () => {
    for (const [label, { chat, responses }] of Object.entries(composed)) {
      assert.equal(isContextOverflow(assistantError(chat)), false, label);
      for (const pattern of getOverflowPatterns()) {
        assert.equal(pattern.test(chat), false, `${label}: ${pattern}`);
      }
      if (responses) {
        assert.equal(isContextOverflow(assistantError(responses)), false, `${label} (responses)`);
      }
    }
  });
});

describe("readability rewrites preserve pi's classification (S33, both directions)", () => {
  test("429 is deliberately NOT rewritten and stays retryable", () => {
    const raw = composed["429 model_concurrency"].chat;
    assert.equal(clarifyDahlError(raw), undefined, "no rewrite ships for the throttle family");
    assert.equal(isRetryableAssistantError(assistantError(raw)), true);
  });

  test("auth/billing/model rewrites stay non-retryable and non-overflow", () => {
    for (const [label, kind] of [
      ["401 missing", "auth"],
      ["401 fake", "auth"],
      ["404 model_not_found", "model-not-found"],
      ["402 documented exhausted", "billing"],
      ["402 documented coverage", "billing"],
    ] as const) {
      const raw = composed[label].chat;
      const rewritten = clarifyDahlError(raw);
      assert.ok(rewritten, `${label} should be rewritten`);
      assert.equal(classifyDahlError(rewritten!), kind);
      assert.ok(rewritten!.includes(raw), `${label}: rewrite must keep the original text`);
      assert.equal(isRetryableAssistantError(assistantError(rewritten!)), false, label);
      assert.equal(isContextOverflow(assistantError(rewritten!)), false, label);
      for (const pattern of getOverflowPatterns()) {
        assert.equal(pattern.test(rewritten!), false, `${label}: ${pattern}`);
      }
      // idempotent
      assert.equal(clarifyDahlError(rewritten!), undefined, `${label} re-rewrite`);
    }
  });

  test("400 bodies are left exactly as pi composed them", () => {
    for (const label of ["400 bad effort", "400 messages required"]) {
      assert.equal(clarifyDahlError(composed[label].chat), undefined, label);
    }
  });

  test("the rewritten texts carry the marker turn_end reads (P51)", () => {
    assert.match(clarifyDahlError(composed["401 missing"].chat)!, /^dahl: authentication failed \(HTTP 401\)/);
    assert.match(clarifyDahlError(composed["402 documented exhausted"].chat)!, /^dahl: insufficient token balance \(HTTP 402\)/);
    assert.match(clarifyDahlError(composed["404 model_not_found"].chat)!, /^dahl: model not offered \(HTTP 404\)/);
    // Every branch quotes the original, so a re-classifier still finds the vendor code.
    assert.ok(clarifyDahlError(composed["401 fake"].chat)!.includes("invalid_api_key"));
    assert.ok(clarifyDahlError(composed["404 model_not_found"].chat)!.includes("model_not_found"));
  });
});

describe("persistent-help gating", () => {
  test("only auth/billing errors on dahl assistant messages ask for the TUI entry", () => {
    const auth = assistantError(clarifyDahlError(composed["401 missing"].chat)!);
    const billing = assistantError(clarifyDahlError(composed["402 documented exhausted"].chat)!);
    const model404 = assistantError(clarifyDahlError(composed["404 model_not_found"].chat)!);
    const throttle = assistantError(composed["429 model_concurrency"].chat);
    assert.equal(needsPersistentHelp(auth), true);
    assert.equal(needsPersistentHelp(billing), true);
    assert.equal(needsPersistentHelp(model404), false, "the 404 text already names /model");
    assert.equal(needsPersistentHelp(throttle), false, "a throttle needs no user action");
    // foreign provider / non-error never asks
    assert.equal(needsPersistentHelp({ ...auth, provider: "openai" }), false);
    assert.equal(needsPersistentHelp({ ...auth, stopReason: "stop" }), false);
  });
});

describe("inline think extraction (MiniMax forced thinker, T26)", () => {
  test("a terminated block splits into thinking + answer", () => {
    assert.deepEqual(splitInlineThinking("<think>pondering</think>\n\nok"), {
      text: "ok",
      thinking: "pondering",
    });
  });

  test("an unterminated mid-thought block (the 8-token cut) consumes the rest as reasoning", () => {
    const cut = CHAT_MINIMAX_INLINE_CONTENT;
    assert.ok(cut.startsWith("<think>"));
    const { text, thinking } = splitInlineThinking(cut);
    assert.equal(text, "");
    assert.ok(thinking.includes("The user simply says"));
  });

  test("an unterminated block with a paragraph break keeps the ANSWER (real-pi tool run, 2026-11-27)", () => {
    // MiniMax completed a tool turn with reasoning + a blank line + the answer,
    // tag never closed. The answer must survive extraction as visible text.
    const completed =
      "<think>The user asked for only the value of the version field, so I should respond with just that.\n\n0.1.0";
    assert.deepEqual(splitInlineThinking(completed), {
      text: "0.1.0",
      thinking: "The user asked for only the value of the version field, so I should respond with just that.",
    });
    // An identifier-shaped final line is kept as the answer too (same shape,
    // reply on its own paragraph without a break distinction).
    const twoParagraphs =
      "<think>reasoning here\n\n@rarogcmex/pi-dahl";
    assert.deepEqual(splitInlineThinking(twoParagraphs), {
      text: "@rarogcmex/pi-dahl",
      thinking: "reasoning here",
    });
    // No paragraph break at all: everything is still reasoning (the cut case).
    assert.deepEqual(splitInlineThinking("<think>only thought"), {
      text: "",
      thinking: "only thought",
    });
  });

  test("multiple blocks join, plain answers are untouched", () => {
    assert.deepEqual(splitInlineThinking("<think>a</think>ok"), { text: "ok", thinking: "a" });
    assert.deepEqual(splitInlineThinking("just an answer"), {
      text: "just an answer",
      thinking: "",
    });
  });

  test("extract moves tags into thinking blocks and leaves other blocks alone", () => {
    const content = [
      { type: "text", text: "<think>hmm</think>ok" },
      { type: "toolCall", id: "c1", name: "get_weather", arguments: { city: "Paris" } },
    ] as const;
    const out = extractInlineThinking(content as any);
    assert.ok(out);
    assert.deepEqual(out!.map((b) => b.type), ["thinking", "text", "toolCall"]);
    assert.equal((out![0] as any).thinking, "hmm");
    assert.equal((out![1] as any).text, "ok");
    // no tags -> no replacement (undefined), so the message object is not churned
    assert.equal(extractInlineThinking([{ type: "text", text: "plain" }] as any), undefined);
    // an unterminated thinking-only block becomes a thinking block with no answer
    const only = extractInlineThinking([{ type: "text", text: "<think>only thought" }] as any);
    assert.deepEqual(only!.map((b) => b.type), ["thinking"]);
  });
});

describe("rewriteDahlMessage (one pass over a finalized message)", () => {
  test("clarifies an error and extracts inline tags from the same message", () => {
    const message = {
      ...assistantError(composed["401 missing"].chat),
      content: [{ type: "text", text: "<think>thought</think>\n\nanswer" }],
    } as any;
    const out = rewriteDahlMessage(message);
    assert.ok(out);
    assert.match(out!.errorMessage!, /^dahl: authentication failed/);
    assert.deepEqual(out!.content.map((b: any) => b.type), ["thinking", "text"]);
  });

  test("a clean success message returns undefined (no needless replacement)", () => {
    const message = {
      ...assistantError(composed["429 model_concurrency"].chat),
      stopReason: "stop",
      errorMessage: undefined,
      content: [{ type: "text", text: "plain answer" }],
    } as any;
    message.stopReason = "stop";
    assert.equal(rewriteDahlMessage(message), undefined);
  });

  test("an untouched error (400) returns undefined", () => {
    const message = { ...assistantError(composed["400 bad effort"].chat), content: [] } as any;
    assert.equal(rewriteDahlMessage(message), undefined);
  });
});
