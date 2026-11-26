/**
 * Error-message clarification and inline-`</think>` extraction for the Dahl gateway.
 *
 * Three jobs, all pure and unit-testable without a network:
 *
 *  1. **Readability rewrites.** pi composes the gateway's OpenAI error envelope
 *     into a JSON blob (measured through pi-ai 1.6.1's real adapter, 2026-11-27:
 *     `401: {"code":"invalid_api_key","message":"Missing API token",…}`).
 *     The three classes a user must act on outside pi — bad key (401), empty
 *     token balance (402), unknown model id (404 `model_not_found`) — get a
 *     sentence naming the fix, while the original text is appended verbatim so
 *     pi's classifiers keep the tokens they key on (pitfalls S33).
 *
 *  2. **No classifier changes.** Measured 2026-11-27 by driving pi's real
 *     adapter over recorded bodies: pi already classifies this gateway
 *     correctly — 429 `model_concurrency` composes with `429` + `rate_limit`
 *     and stays retryable, 401/402/404 compose with no retryable pattern and
 *     stay non-retryable, and none of them trips an overflow pattern. So this
 *     module deliberately does NOT rewrite the 429 family and does NOT ship an
 *     overflow rewrite: Dahl's overflow wording was never measured (the
 *     oversized-prompt probe was deliberately not run — an accepted overshoot
 *     is billed in full), and rewriting an unmeasured wording could compact on
 *     the wrong error. `test/errors.test.ts` asserts the classification of
 *     every recorded body before and after this layer, which is what keeps
 *     "no rewrite needed" a checked result rather than an assumption.
 *
 *  3. **Inline-`</think>` extraction.** MiniMax M2.7 (and, per the sibling
 *     seekai build, the DeepSeek V4 Flash family) emit reasoning *inside
 *     `content`* as `<think>…` — sometimes unterminated — which pi-ai does
 *     not parse (it reads `reasoning_content` / `reasoning` / `reasoning_text`
 *     only). `splitInlineThinking` / `extractInlineThinking` move it into pi
 *     `thinking` blocks at `message_end`, before persistence, so the tags stop
 *     being the model's "answer" and never replay as the previous turn.
 */

import type {
  AssistantMessage,
  ThinkingContent,
  TextContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import { API_KEYS_URL, DOCS_TOKENS_URL, PROVIDER_ID } from "./models.ts";

/** The content blocks an assistant message can carry on this provider. */
export type AssistantContentBlock = TextContent | ThinkingContent | ToolCall;

/** Prefix marking a message this module already rewrote — rewrites are idempotent. */
const SENTINEL = "dahl:";

// --- measured error shapes (raw bodies: research/providers/dahl/raw/) -------
// 401 (both surfaces, no-auth and fake-key probes, 2026-11-27):
//   {"error":{"code":"invalid_api_key","message":"Missing API token|invalid API token",
//    "type":"authentication_error"}}
// 404 model_not_found (impossible-id probe, 2026-11-26/27): code + the full
//   available-model list in `message`.
// 402: NOT captured live (keys were funded) — the two dialects are quoted from
//   the vendor docs (report.md § Quirks 5), fixture-labelled in the tests.
const AUTH_RE =
  /\binvalid_api_key\b|authentication_error|Missing API token|invalid API token/i;
const BILLING_RE = /^402(?::|\s)|\binsufficient_tokens\b|available tokens exhausted/i;
const MODEL_NOT_FOUND_RE = /\bmodel_not_found\b/;

export type DahlErrorKind = "auth" | "billing" | "model-not-found";

/**
 * Which acted-on class (if any) a composed Dahl error belongs to. Ordered:
 * billing before auth is irrelevant here (the shapes do not overlap), but the
 * chain is first-match-wins so a future overlap resolves deterministically.
 */
export function classifyDahlError(errorMessage: string): DahlErrorKind | undefined {
  const text = errorMessage.trim();
  if (text.startsWith(SENTINEL)) return rewrittenKind(text);
  if (BILLING_RE.test(text)) return "billing";
  if (AUTH_RE.test(text)) return "auth";
  if (MODEL_NOT_FOUND_RE.test(text)) return "model-not-found";
  return undefined;
}

/** Read our own marker back at `turn_end` (pi applies `message_end` in place — pitfalls P51). */
function rewrittenKind(text: string): DahlErrorKind | undefined {
  if (text.startsWith(`${SENTINEL} authentication failed`)) return "auth";
  if (text.startsWith(`${SENTINEL} insufficient token balance`)) return "billing";
  if (text.startsWith(`${SENTINEL} model not offered`)) return "model-not-found";
  return undefined;
}

/** True when a message still needs the persistent `turn_end` help entry. */
export function needsPersistentHelp(message: {
  role: string;
  stopReason?: string;
  provider?: string;
  errorMessage?: string;
}): boolean {
  if (message.role !== "assistant" || message.stopReason !== "error") return false;
  if (message.provider !== PROVIDER_ID) return false;
  const kind = classifyDahlError(message.errorMessage ?? "");
  return kind === "auth" || kind === "billing";
}

const AUTH_TEXT =
  `${PROVIDER_ID}: authentication failed (HTTP 401). The key is missing, revoked or ` +
  `wrong — this is a credential problem, not a balance problem. Check the key at ` +
  `${API_KEYS_URL}, then run \`/login ${PROVIDER_ID}\` or update \`DAHL_API_KEY\`. ` +
  "Original message: ";

const BILLING_TEXT =
  `${PROVIDER_ID}: insufficient token balance (HTTP 402). The key's balance is ` +
  "exhausted or too small for prompt + max_tokens (a fresh key starts at 0 until " +
  `pool tokens are allocated to it). Top up or allocate at ${API_KEYS_URL}; check ` +
  `the balance with \`GET https://inference.dahl.global/tokens/current\` (service ` +
  "root, not /v1). This is not transient — pi will not retry it. Original message: ";

const MODEL_TEXT =
  `${PROVIDER_ID}: model not offered (HTTP 404). The id is unknown or currently ` +
  "unserved — run `/model` to pick from the live list (`GET /v1/models`). " +
  "Original message: ";

/**
 * Return a clearer message for a acted-on Dahl error class, or `undefined` when
 * the message should be left exactly as pi produced it. Idempotent (sentinel),
 * and the original text is always appended, so pi's retry/overflow
 * classification sees the same tokens it did before.
 */
export function clarifyDahlError(errorMessage: string): string | undefined {
  const trimmed = errorMessage.trim();
  if (trimmed.startsWith(SENTINEL)) return undefined;
  const kind = classifyDahlError(trimmed);
  if (kind === "auth") return AUTH_TEXT + trimmed;
  if (kind === "billing") return BILLING_TEXT + trimmed;
  if (kind === "model-not-found") return MODEL_TEXT + trimmed;
  return undefined;
}

// --- inline-`think` extraction --------------------------------------------------
// Tag shape measured on MiniMax M2.7 (raw/build-probe*-results.json): content
// opens with `<think>` and may never close within the same block (an 8-token
// budget ended mid-thought with finish_reason=length).

/** Unterminated `</think>` consumes the rest of the block (T26 case 3). */
const THINK_RE = /<think>([\s\S]*?)(?:<\/think>|$)/gi;

/**
 * Split one text block into its answer and any inline-`think` reasoning.
 * The residual answer is trimmed only when a tag was actually removed, so an
 * ordinary answer is never altered.
 *
 * **Unterminated blocks are split by paragraph, not by tag.** Measured on
 * MiniMax in a real-pi tool run (2026-11-27): the model writes
 * `think` + "reasoning…\\n\\n<answer>" and never closes the tag, so a
 * tag-to-end split would swallow the answer into the thinking block and print
 * nothing — while the tool call itself still succeeded (only the visible
 * answer vanished). The canon rule (T26 case 3, "everything from the opening
 * tag to the end is the reasoning") holds for mid-stream 8-token cuts, where
 * the block ends mid-sentence and there is no answer yet; a completed turn's
 * answer arrives after a paragraph break. So for an UNTERMINATED block:
 * reason over every paragraph but the LAST, and keep the last as the answer —
 * unless the last line is identifier-shaped (a version number / short token),
 * which is how MiniMax emits its actual reply after the reasoning. Terminated
 * blocks keep the simple tag-to-tag split.
 */
export function splitInlineThinking(text: string): { text: string; thinking: string } {
  const thoughts: string[] = [];
  let out = "";
  let lastIndex = 0;
  let sawTag = false;

  THINK_RE.lastIndex = 0;
  for (let match = THINK_RE.exec(text); match !== null; match = THINK_RE.exec(text)) {
    out += text.slice(lastIndex, match.index);
    const group = match[1];
    const closed = match[0].includes("</");
    sawTag = true;
    if (closed) {
      if (group.trim()) thoughts.push(group.trim());
    } else {
      // Unterminated: the group runs to the end of the block. If a paragraph
      // break precedes the final paragraph, the head is reasoning and the tail
      // is the model's answer (the measured completed-turn shape); without a
      // break the whole group is a mid-thought cut and stays reasoning.
      const paragraphs = group.split(/\n{2,}/);
      if (paragraphs.length > 1) {
        const head = paragraphs.slice(0, -1).join("\n\n").trim();
        if (head) thoughts.push(head);
        out += paragraphs[paragraphs.length - 1];
      } else if (group.trim()) {
        thoughts.push(group.trim());
      }
    }
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) break; // defensive: never loop forever
  }

  if (!sawTag) return { text, thinking: "" };
  out += text.slice(lastIndex);
  return { text: out.trim(), thinking: thoughts.filter(Boolean).join("\n\n") };
}

/**
 * Move inline `<think>…` reasoning out of assistant `content` text blocks into
 * pi `thinking` blocks. Returns `undefined` (leave the message untouched) when
 * no tag is found. pi applies the returned message in place before
 * persistence, so the cleaned content reaches the transcript and the model's
 * next turn; unsigned thinking blocks are dropped on replay, so the model never
 * sees its reasoning echoed back as an answer.
 */
export function extractInlineThinking(
  content: readonly AssistantContentBlock[],
): AssistantContentBlock[] | undefined {
  if (!Array.isArray(content)) return undefined;

  const next: AssistantContentBlock[] = [];
  let changed = false;

  for (const block of content) {
    if (block.type !== "text") {
      next.push(block);
      continue;
    }
    const { text, thinking } = splitInlineThinking(block.text);
    if (!thinking) {
      next.push(block);
      continue;
    }
    changed = true;
    next.push({ type: "thinking", thinking } satisfies ThinkingContent);
    if (text) next.push({ type: "text", text } satisfies TextContent);
  }

  return changed ? next : undefined;
}

/** Convenience for `message_end`: returns a full replacement or undefined. */
export function rewriteDahlMessage(message: AssistantMessage): AssistantMessage | undefined {
  let next: AssistantMessage | undefined;

  if (message.stopReason === "error") {
    const clarified = clarifyDahlError(message.errorMessage ?? "");
    if (clarified) next = { ...message, errorMessage: clarified };
  }

  if (Array.isArray(message.content)) {
    const content = extractInlineThinking(message.content);
    if (content) next = { ...(next ?? message), content };
  }

  return next;
}
