/**
 * Fake-pi entry test: import the real extension default export with a stubbed
 * `ExtensionAPI`, assert the wiring (provider + exactly the two error hooks,
 * and NO payload hook), then drive the hooks in pi's order — message_end's
 * replacement is applied in place before turn_end sees it (pitfalls P51), so
 * `runTurn` mutates the stored object exactly like pi's
 * `_replaceMessageInPlace`.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import dahlExtension from "../index.ts";
import {
  CHAT_401_MISSING,
  CHAT_404_MODEL_NOT_FOUND,
  CHAT_429_MODEL_CONCURRENCY,
  CHAT_MINIMAX_INLINE_CONTENT,
  DOCUMENTED_402_EXHAUSTED,
} from "./fixtures.ts";
import { clarifyDahlError } from "../errors.ts";

type Handler = (event: any, context?: any) => any;

function fakePi(): {
  pi: ExtensionAPI;
  handlers: Map<string, Handler[]>;
  providers: any[];
  notices: string[];
} {
  const handlers = new Map<string, Handler[]>();
  const providers: any[] = [];
  const notices: string[] = [];
  const pi = {
    on: (event: string, handler: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerProvider: (provider: any) => {
      providers.push(provider);
    },
    registerCommand: () => {},
  } as unknown as ExtensionAPI;
  return { pi, handlers, providers, notices };
}

function run(handlers: Map<string, Handler[]>, event: string, payload: any, context?: any): any {
  const list = handlers.get(event) ?? [];
  let result: any;
  for (const handler of list) result = handler(payload, context) ?? result;
  return result;
}

/** pi's `_replaceMessageInPlace`: mutate the stored object, keep its identity. */
function replaceInPlace(target: Record<string, unknown>, replacement: Record<string, unknown>): void {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, replacement);
}

/** message_end → in-place replacement → turn_end, exactly as pi sequences them. */
function runTurn(
  pi: ReturnType<typeof fakePi>,
  rawMessage: Record<string, unknown>,
  { hasUI = true, entries = [] as unknown[] } = {},
): { message: Record<string, unknown>; turnResult: any } {
  const message = { ...rawMessage };
  const endResult = run(pi.handlers, "message_end", { message });
  if (endResult?.message) replaceInPlace(message, endResult.message as Record<string, unknown>);
  const turnResult = run(
    pi.handlers,
    "turn_end",
    { outcome: "error", message, entries },
    { hasUI },
  );
  return { message, turnResult };
}

function errorStop(errorMessage: string, provider = "dahl"): Record<string, unknown> {
  return {
    role: "assistant",
    stopReason: "error",
    provider,
    errorMessage,
    content: [],
  };
}

/** pi's exact composition for a bodied error: `<status>: <unwrapped error object>`.
 *  (Verified against the real adapter in errors.test.ts; the unwrap is what the
 *  SDK does with an OpenAI `error` envelope.) */
function composed(status: number, rawBody: string): string {
  const parsed = JSON.parse(rawBody) as { error?: unknown };
  return `${status}: ${JSON.stringify(parsed.error ?? rawBody)}`;
}

function authRaw(): string {
  return composed(401, CHAT_401_MISSING);
}

describe("extension wiring", () => {
  test("registers the dahl provider and exactly the two error hooks — no payload hook", () => {
    const { pi, handlers, providers } = fakePi();
    dahlExtension(pi);
    assert.equal(providers.length, 1);
    assert.equal(providers[0].id, "dahl");
    assert.equal(providers[0].name, "Dahl Inference");
    // No before_provider_request: every pi-built shape was probed accepted
    // (2026-11-27). Adding one must flip this assertion deliberately.
    assert.deepEqual([...handlers.keys()].sort(), ["message_end", "turn_end"]);
  });

  test("default surface is responses; DAHL_SURFACE=chat registers the chat adapter", () => {
    const before = process.env.DAHL_SURFACE;
    try {
      delete process.env.DAHL_SURFACE;
      const a = fakePi();
      dahlExtension(a.pi);
      assert.equal(a.providers[0].getModels()[0].api, "openai-responses");

      process.env.DAHL_SURFACE = "chat";
      const b = fakePi();
      dahlExtension(b.pi);
      assert.equal(b.providers[0].getModels()[0].api, "openai-completions");
      for (const m of b.providers[0].getModels()) {
        assert.equal(m.api, "openai-completions");
      }
    } finally {
      if (before === undefined) delete process.env.DAHL_SURFACE;
      else process.env.DAHL_SURFACE = before;
    }
  });

  test("an unrecognized DAHL_SURFACE still registers the default and warns at session_start (P52)", () => {
    const before = process.env.DAHL_SURFACE;
    try {
      process.env.DAHL_SURFACE = "completio";
      const { pi, handlers, providers } = fakePi();
      dahlExtension(pi);
      assert.equal(providers[0].getModels()[0].api, "openai-responses", "fallback, not a crash");
      assert.ok(handlers.has("session_start"), "the typo must surface somewhere");
      // The warning is TUI-gated: print/json mode stays clean.
      const notices: string[] = [];
      run(
        handlers,
        "session_start",
        {},
        { hasUI: true, ui: { notify: (msg: string) => notices.push(msg) } },
      );
      assert.equal(notices.length, 1);
      assert.match(notices[0], /DAHL_SURFACE=completio/);
      const quiet: string[] = [];
      run(
        handlers,
        "session_start",
        {},
        { hasUI: false, ui: { notify: (msg: string) => quiet.push(msg) } },
      );
      assert.equal(quiet.length, 0);
    } finally {
      if (before === undefined) delete process.env.DAHL_SURFACE;
      else process.env.DAHL_SURFACE = before;
    }
  });
});

describe("message_end rewrite", () => {
  test("rewrites a dahl auth failure and leaves other providers alone", () => {
    const { pi, handlers } = fakePi();
    dahlExtension(pi);

    const mine = run(handlers, "message_end", { message: errorStop(authRaw()) });
    assert.match(mine.message.errorMessage, /^dahl: authentication failed \(HTTP 401\)/);
    assert.ok(mine.message.errorMessage.includes("invalid_api_key"), "keeps the vendor code");

    const foreign = run(handlers, "message_end", {
      message: errorStop(authRaw(), "openai"),
    });
    assert.equal(foreign, undefined);

    const nonError = run(handlers, "message_end", {
      message: { ...errorStop(authRaw()), stopReason: "stop" },
    });
    assert.equal(nonError, undefined);
  });

  test("moves MiniMax inline <think> out of content into a thinking block", () => {
    const { pi, handlers } = fakePi();
    dahlExtension(pi);
    const result = run(handlers, "message_end", {
      message: {
        role: "assistant",
        stopReason: "length",
        provider: "dahl",
        content: [{ type: "text", text: CHAT_MINIMAX_INLINE_CONTENT }],
      },
    });
    assert.ok(result, "an inline block must produce a replacement");
    assert.deepEqual(result.message.content.map((b: any) => b.type), ["thinking"]);
    assert.ok(result.message.content[0].thinking.includes("The user simply says"));
  });

  test("a clean dahl message is not replaced at all", () => {
    const { pi, handlers } = fakePi();
    dahlExtension(pi);
    const result = run(handlers, "message_end", {
      message: {
        role: "assistant",
        stopReason: "stop",
        provider: "dahl",
        content: [{ type: "text", text: "plain answer" }],
      },
    });
    assert.equal(result, undefined);
  });
});

describe("turn_end persistent help (P51: it sees the REWRITTEN message)", () => {
  test("auth: reachable after the in-place rewrite, deduped, TUI-only", () => {
    const { pi, handlers } = fakePi();
    dahlExtension(pi);

    const { message, turnResult } = runTurn({ pi, handlers } as any, errorStop(authRaw()));
    assert.match(String(message.errorMessage), /^dahl: authentication failed/);
    assert.ok(turnResult, "the auth entry must be reachable after in-place rewrite");
    assert.equal(turnResult.entries.length, 1);
    assert.equal(turnResult.entries[0].customType, "dahl-auth-help");
    assert.equal(turnResult.entries[0].display, true);
    assert.match(turnResult.entries[0].content, /\/login dahl/);

    // re-emit of the same turn adds no second entry
    const again = run(
      handlers,
      "turn_end",
      { outcome: "error", message, entries: turnResult.entries },
      { hasUI: true },
    );
    assert.equal(again, undefined);

    // print mode: no entry (the rewritten bubble is what `pi -p` prints)
    const printTurn = runTurn({ pi, handlers } as any, errorStop(authRaw()), { hasUI: false });
    assert.equal(printTurn.turnResult, undefined);
  });

  test("billing: its own entry naming the allocation gotcha and the balance oracle", () => {
    const { pi, handlers } = fakePi();
    dahlExtension(pi);
    const raw = composed(402, DOCUMENTED_402_EXHAUSTED);
    const { message, turnResult } = runTurn({ pi, handlers } as any, errorStop(raw));
    assert.match(String(message.errorMessage), /^dahl: insufficient token balance/);
    assert.equal(turnResult.entries[0].customType, "dahl-billing-help");
    assert.match(turnResult.entries[0].content, /tokens\/current/);
    assert.match(turnResult.entries[0].content, /allocate/);
  });

  test("throttles, 404s and foreign providers produce no entry", () => {
    const { pi, handlers } = fakePi();
    dahlExtension(pi);
    for (const raw of [
      composed(429, CHAT_429_MODEL_CONCURRENCY),
      composed(404, CHAT_404_MODEL_NOT_FOUND),
    ]) {
      const { turnResult } = runTurn({ pi, handlers } as any, errorStop(raw));
      assert.equal(turnResult, undefined, raw.slice(0, 20));
    }
    const foreign = runTurn({ pi, handlers } as any, errorStop(authRaw(), "openai"));
    assert.equal(foreign.turnResult, undefined);
    // non-error outcome never asks
    const ok = run(handlers, "turn_end", { outcome: "success", message: errorStop(authRaw()), entries: [] }, { hasUI: true });
    assert.equal(ok, undefined);
  });

  test("the auth entry is reachable even when a turn_end handler re-classifies the raw body (control)", () => {
    // Guards against a future rewrite that stops quoting the original text:
    // classifyDahlError must still recognise our own marker.
    const rewritten = clarifyDahlError(authRaw())!;
    const { turnResult } = runTurn(fakePiAndExt(), errorStop(rewritten));
    assert.ok(turnResult, "marker-based classification must reach the entry");
  });
});

function fakePiAndExt(): ReturnType<typeof fakePi> {
  const p = fakePi();
  dahlExtension(p.pi);
  return p;
}
