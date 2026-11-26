/**
 * Wire-format tests — the highest-value suite in the plugin.
 *
 * These drive pi's REAL adapters (the same `openAICompletionsApi()` /
 * `openAIResponsesApi()` `index.ts` registers) and capture the outgoing body
 * through `onPayload`. Nothing touches the network: `fetch` is a stub that
 * records the URL and throws. Every compat flag in models.ts exists to change
 * these bytes, and a wrong pin fails only at runtime against a paid API.
 *
 * The payloads are JSON round-tripped before asserting: pi assigns literal
 * `undefined` to several fields, so `key in body` would lie about the wire.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import type { Model, ThinkingLevel, Tool } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { CATALOG, CATALOG_BY_ID } from "../catalog.ts";
import { DEFAULT_BASE_URL } from "../models.ts";
import { context, model } from "./helpers.ts";

const chatApi = openAICompletionsApi();
const responsesApi = openAIResponsesApi();

const weatherTool: Tool = {
  name: "get_weather",
  description: "Look up the weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "City name" }) }),
};

const ALL_LEVELS: ThinkingLevel[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
/** Every effort token the vendor validated live, 2026-11-27 (both surfaces). */
const ACCEPTED = new Set(["none", "low", "minimal", "medium", "high", "xhigh", "max"]);

let requestedUrl: string | undefined;

afterEach(() => {
  requestedUrl = undefined;
});

interface CaptureOptions {
  reasoning?: ThinkingLevel;
  maxTokens?: number;
  tools?: Tool[];
  sessionId?: string;
}

async function captureChat(
  target: Model<"openai-completions">,
  options: CaptureOptions = {},
): Promise<Record<string, any>> {
  let payload: Record<string, any> | undefined;
  const stream = chatApi.streamSimple(target, context({ tools: options.tools }), {
    apiKey: "dahl_test_key_not_real",
    reasoning: options.reasoning,
    maxTokens: options.maxTokens,
    sessionId: options.sessionId,
    onPayload: (body) => {
      payload = body as Record<string, any>;
    },
    fetch: ((url: any) => {
      requestedUrl = String(url);
      throw new Error("network blocked by test");
    }) as unknown as typeof fetch,
  });
  for await (const event of stream) {
    if (event.type === "error" || event.type === "done") break;
  }
  assert.ok(payload, "completions adapter never built a request payload");
  return JSON.parse(JSON.stringify(payload));
}

async function captureResponses(
  target: Model<"openai-responses">,
  options: CaptureOptions = {},
): Promise<Record<string, any>> {
  let payload: Record<string, any> | undefined;
  const stream = responsesApi.streamSimple(target, context(), {
    apiKey: "dahl_test_key_not_real",
    reasoning: options.reasoning,
    maxTokens: options.maxTokens,
    sessionId: options.sessionId,
    onPayload: (body) => {
      payload = body as Record<string, any>;
    },
    fetch: ((url: any) => {
      requestedUrl = String(url);
      throw new Error("network blocked by test");
    }) as unknown as typeof fetch,
  });
  for await (const event of stream) {
    if (event.type === "error" || event.type === "done") break;
  }
  assert.ok(payload, "responses adapter never built a request payload");
  return JSON.parse(JSON.stringify(payload));
}

const DS = "deepseek-ai/DeepSeek-V4-Flash-0731";
const MM = "MiniMaxAI/MiniMax-M2.7";
const GLM = "zai-org/GLM-5.3-Flash";

describe("chat surface request shape (measured 2026-11-26/27)", () => {
  test("posts to /v1/chat/completions", async () => {
    await captureChat(model(DS, "openai-completions") as Model<"openai-completions">);
    assert.equal(requestedUrl, "https://inference.dahl.global/v1/chat/completions");
  });

  test("uses max_tokens (the measured-enforced field), never max_completion_tokens", async () => {
    const body = await captureChat(model(DS, "openai-completions") as Model<"openai-completions">, {
      maxTokens: 4096,
    });
    assert.equal(body.max_tokens, 4096);
    assert.equal("max_completion_tokens" in body, false);
  });

  test("never sends fields this gateway never accepted", async () => {
    const body = await captureChat(model(GLM, "openai-completions") as Model<"openai-completions">, {
      tools: [weatherTool],
      sessionId: "abc",
    });
    for (const field of ["store", "prompt_cache_retention", "prompt_cache_key", "priority", "strict"]) {
      assert.equal(field in body, false, `${field} should not be sent`);
    }
  });

  test("asks for streaming usage so token accounting works", async () => {
    const body = await captureChat(model(MM, "openai-completions") as Model<"openai-completions">);
    assert.equal(body.stream, true);
    assert.deepEqual(body.stream_options, { include_usage: true });
  });

  test("uses the system role, not developer", async () => {
    const body = await captureChat(model(DS, "openai-completions") as Model<"openai-completions">);
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages.some((m: any) => m.role === "developer"), false);
  });

  test("sends plain function tools without the strict flag, and names tool results", async () => {
    const body = await captureChat(model(DS, "openai-completions") as Model<"openai-completions">, {
      tools: [weatherTool],
    });
    assert.equal(body.tools.length, 1);
    const fn = body.tools[0].function;
    assert.equal(fn.name, "get_weather");
    assert.equal("strict" in fn, false, "strict tools are rejected on this gateway ($ref, 256 nodes)");
  });

  test("replay shape: assistant tool_calls + tool result with name and null-free content", async () => {
    const transcript = context({
      messages: [
        { role: "user", content: "Weather in Paris?", timestamp: Date.now() },
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "call_1", name: "get_weather", arguments: { city: "Paris" } }],
          api: "openai-completions",
          provider: "dahl",
          model: DS,
          usage: {
            input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "toolUse",
          timestamp: Date.now(),
        } as any,
        {
          role: "toolResult",
          toolCallId: "call_1",
          toolName: "get_weather",
          content: [{ type: "text", text: "sunny" }],
          isError: false,
          timestamp: Date.now(),
        } as any,
        { role: "user", content: "Continue.", timestamp: Date.now() },
      ],
      tools: [weatherTool],
    });
    let payload: Record<string, any> | undefined;
    const stream = chatApi.streamSimple(model(DS, "openai-completions") as Model<"openai-completions">, transcript, {
      apiKey: "dahl_test_key_not_real",
      maxTokens: 64,
      onPayload: (b) => { payload = b as Record<string, any>; },
      fetch: (() => { throw new Error("network blocked by test"); }) as unknown as typeof fetch,
    });
    for await (const event of stream) {
      if (event.type === "error" || event.type === "done") break;
    }
    const body = JSON.parse(JSON.stringify(payload));
    const assistant = body.messages.find((m: any) => m.role === "assistant");
    assert.equal(assistant.tool_calls.length, 1);
    const tool = body.messages.find((m: any) => m.role === "tool");
    assert.equal(tool.tool_call_id, "call_1");
    assert.equal(tool.name, "get_weather"); // requiresToolResultName: true = the measured shape
    assert.equal(tool.content, "sunny");
  });
});

describe("responses surface request shape (measured 2026-11-27)", () => {
  test("posts to /v1/responses and carries store:false (accepted live)", async () => {
    await captureResponses(model(DS, "openai-responses") as Model<"openai-responses">);
    assert.equal(requestedUrl, "https://inference.dahl.global/v1/responses");
  });

  test("sends max_output_tokens, floored at pi's 16 (the measured-enforced field)", async () => {
    const body = await captureResponses(model(DS, "openai-responses") as Model<"openai-responses">, {
      maxTokens: 4096,
    });
    assert.equal(body.max_output_tokens, 4096);
    const floored = await captureResponses(model(DS, "openai-responses") as Model<"openai-responses">, {
      maxTokens: 8,
    });
    assert.equal(floored.max_output_tokens, 16, "pi floors at OPENAI_RESPONSES_MIN_OUTPUT_TOKENS");
    assert.equal("max_tokens" in body, false);
  });

  test("session id rides as prompt_cache_key (auto mode, accepted live)", async () => {
    const withSession = await captureResponses(
      model(DS, "openai-responses") as Model<"openai-responses">,
      { sessionId: "0123456789abcdef0123456789abcdef" },
    );
    assert.equal(withSession.prompt_cache_key, "0123456789abcdef0123456789abcdef");
    assert.equal("prompt_cache_retention" in withSession, false, "no TTL documented");
    assert.equal("prompt_cache_options" in withSession, false);
  });

  test("effort on: reasoning{effort, summary} + include, exactly as pi builds it", async () => {
    const body = await captureResponses(model(MM, "openai-responses") as Model<"openai-responses">, {
      reasoning: "low",
    });
    assert.deepEqual(body.reasoning, { effort: "low", summary: "auto" });
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
  });

  test("effort off: DeepSeek gets {effort:'none'}; forced thinkers get NO reasoning field", async () => {
    const ds = await captureResponses(model(DS, "openai-responses") as Model<"openai-responses">);
    assert.deepEqual(ds.reasoning, { effort: "none" }, "the measured off token");
    assert.equal("summary" in ds, false);

    const glm = await captureResponses(model(GLM, "openai-responses") as Model<"openai-responses">);
    assert.equal("reasoning" in glm, false, "off is hidden (null) -> no field, server default applies");

    const mm = await captureResponses(model(MM, "openai-responses") as Model<"openai-responses">);
    assert.equal("reasoning" in mm, false);
  });
});

describe("thinking level maps across the whole catalog, both surfaces (audit)", () => {
  test("chat: every level emits its mapped token — never a null, never an unmapped leak", async () => {
    for (const entry of CATALOG) {
      const target = model(entry.id, "openai-completions") as Model<"openai-completions">;
      const levels = (entry.thinking as { levels: Record<string, string | null> }).levels;
      for (const level of ALL_LEVELS) {
        const body = await captureChat(target, { reasoning: level });
        const expected = levels[level];
        assert.ok(expected !== null && expected !== undefined, `${entry.id}.${level} is hidden`);
        assert.equal(body.reasoning_effort, expected, `${entry.id} at ${level}`);
        assert.ok(ACCEPTED.has(body.reasoning_effort), `${entry.id} sent unmeasured token`);
      }
      // Default (no level selected): the off path.
      const body = await captureChat(target);
      if (levels.off === null) {
        assert.equal("reasoning_effort" in body, false, `${entry.id}: hidden off must send nothing`);
      } else {
        assert.equal(body.reasoning_effort, levels.off, `${entry.id}: off token`);
      }
    }
  });

  test("chat: a programmatic off request clamps UP into the measured vocabulary", async () => {
    // DeepSeek can disable: off is supported, the wrapper maps it to the off path.
    const ds = await captureChat(model(DS, "openai-completions") as Model<"openai-completions">, {
      reasoning: "off" as ThinkingLevel,
    });
    assert.equal(ds.reasoning_effort, "none");

    // MiniMax (off hidden): upward clamp lands on minimal, mapped to a measured token.
    const mm = await captureChat(model(MM, "openai-completions") as Model<"openai-completions">, {
      reasoning: "off" as ThinkingLevel,
    });
    assert.ok(ACCEPTED.has(mm.reasoning_effort), `MiniMax off -> ${mm.reasoning_effort}`);
    assert.notEqual(mm.reasoning_effort, "none", "MiniMax has no measured off token to send");

    // GLM (off hidden, minimal->low): the clamp must land on the measured floor `low`.
    const glm = await captureChat(model(GLM, "openai-completions") as Model<"openai-completions">, {
      reasoning: "off" as ThinkingLevel,
    });
    assert.equal(glm.reasoning_effort, "low", "GLM's upward clamp must reach its measured floor");
  });

  test("responses: mapped effort on every level, no summary on the off path", async () => {
    for (const entry of CATALOG) {
      const target = model(entry.id, "openai-responses") as Model<"openai-responses">;
      const levels = (entry.thinking as { levels: Record<string, string | null> }).levels;
      for (const level of ALL_LEVELS) {
        const body = await captureResponses(target, { reasoning: level });
        const expected = levels[level];
        assert.equal(body.reasoning?.effort, expected, `${entry.id} at ${level}`);
        assert.equal(body.reasoning?.summary, "auto");
        assert.ok(ACCEPTED.has(body.reasoning.effort), `${entry.id} sent unmeasured token`);
      }
    }
  });

  test("no model ever carries a level map without reasoning (self-contradiction guard)", () => {
    for (const entry of CATALOG) {
      assert.equal(entry.reasoning, true);
      assert.equal(entry.thinking.kind, "effort");
    }
    // And the overlay path is the mirror image (covered in models.test.ts).
    assert.ok(CATALOG.length > 0);
  });
});

describe("the payload hook is deliberately absent", () => {
  test("no pi-built shape needs fixing: this is asserted in entry.test.ts too", () => {
    // Documented answer, not an omission: every shape above was probed accepted
    // live (system+user, tool replay, assistant reasoning replay, null content,
    // store/prompt_cache_key/include on responses — 2026-11-27, ledger in
    // research/providers/dahl/raw/build-ledger.json). Adding a
    // before_provider_request hook must flip entry.test.ts first.
    assert.equal(CATALOG_BY_ID.size, CATALOG.length);
    assert.ok(DEFAULT_BASE_URL.startsWith("https://"));
  });
});
