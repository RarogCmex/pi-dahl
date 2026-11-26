/**
 * Dahl Inference provider for pi (https://inference.dahl.global/v1).
 *
 * Registers `dahl` as a first-class pi-ai provider: the curated three-id
 * catalog (flat $0.02/1M prepaid pricing), one wire surface per process
 * (`DAHL_SURFACE`, default `responses` — house priority, measured uniform
 * support matrix), `/login` with a zero-inference impossible-id oracle, an
 * additive live `GET /v1/models` overlay (public listing), and an error layer
 * for the gateway's 401/402/404 dialects plus MiniMax's inline-`think`
 * extraction. There is deliberately NO `before_provider_request` hook: every
 * request shape pi builds was probed accepted on this gateway (2026-11-26/27,
 * README § "Payload hook") and `test/entry.test.ts` asserts the absence.
 *
 * pi boundaries, verified against installed pi 1.6.1 / pi-ai 1.6.1: the
 * transient rewrites run through `message_end` (applied in place before
 * persistence), the persistent help through `turn_end` (gated on `ctx.hasUI`,
 * because appending after the errored assistant message makes `pi -p` print
 * nothing), and the unrecognized-surface warning through `session_start` —
 * there is no notify at registration time (pitfalls P52).
 */

// NOTE on this import: pi's extension loader aliases the bare
// "@earendil-works/pi-ai" specifier to pi-ai's compat entrypoint, a strict
// superset of the core one that re-exports `openAICompletionsApi` and
// `openAIResponsesApi`. Subpaths other than /compat, /oauth and /providers/all
// are NOT aliased. tsconfig.json mirrors the loader's alias so `npm run
// typecheck` sees what pi sees. This is the only pi-runtime-only import in the
// package; everything else lives in modules plain Node can load, which is what
// makes them testable.
import { openAICompletionsApi, openAIResponsesApi } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { needsPersistentHelp, rewriteDahlMessage } from "./errors.ts";
import { PROVIDER_ID, resolveSurface } from "./models.ts";
import { buildDahlProvider } from "./provider.ts";

const AUTH_HELP_TYPE = "dahl-auth-help";
const BILLING_HELP_TYPE = "dahl-billing-help";

export default function (pi: ExtensionAPI) {
  // One rewrite per finalized assistant message, guarded on the message's own
  // provider (never `ctx.model` — it can be stale or foreign): the readable
  // error sentence (auth/billing/model) and the inline-`think` extraction.
  // Both return a *replacement* message, which pi applies in place before
  // persisting, so the cleaned content reaches the transcript and the model's
  // next turn — not just the display.
  pi.on("message_end", (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    if (message.provider !== PROVIDER_ID) return;
    const rewritten = rewriteDahlMessage(message);
    return rewritten ? { message: rewritten } : undefined;
  });

  // Persistent TUI help for the two failures a human must act on outside pi
  // (bad key, empty balance). `ctx.hasUI` is load-bearing: an entry appended
  // after the errored assistant message makes `pi -p` print nothing at all, so
  // print/json mode keeps only the rewritten error bubble. Deduped on
  // customType so a re-emitted turn cannot stack entries; the guard reads OUR
  // rewritten marker, because pi applies `message_end` in place and `turn_end`
  // therefore never sees the raw gateway body (pitfalls P51).
  pi.on("turn_end", (event, ctx) => {
    if (!ctx.hasUI) return;
    if (event.outcome !== "error") return;
    const message = event.message as unknown as {
      role: string;
      stopReason?: string;
      provider?: string;
      errorMessage?: string;
    };
    if (!needsPersistentHelp(message)) return;
    const billing = (message.errorMessage ?? "").startsWith("dahl: insufficient token balance");
    const customType = billing ? BILLING_HELP_TYPE : AUTH_HELP_TYPE;
    if (event.entries.some((entry) => (entry as { customType?: string }).customType === customType)) {
      return;
    }
    const content = billing
      ? "Dahl: the key has no usable token balance (HTTP 402). A fresh key starts at 0 " +
        "until pool tokens are allocated to it. Top up / allocate at " +
        "https://inference.dahl.global/account, then check " +
        "`GET https://inference.dahl.global/tokens/current` (service root, not /v1)."
      : "Dahl: the API key was rejected (HTTP 401). Run `/login dahl` or update " +
        "`DAHL_API_KEY`; keys are managed at https://inference.dahl.global/account " +
        "(sign-in is browser-only).";
    return {
      entries: [
        ...event.entries,
        { type: "custom_message", customType, content, display: true },
      ],
    };
  });

  // One surface per registration (see models.ts § Surface policy). An
  // unrecognized `DAHL_SURFACE` value still registers the default — a bad env
  // var must not make pi unstartable — but it must not pass silently either:
  // there is no notify at registration time, so the warning rides the first
  // session start and only where a notice cannot corrupt output (P52).
  const { api, requested, recognized } = resolveSurface();
  const streams = api === "openai-responses" ? openAIResponsesApi() : openAICompletionsApi();
  pi.registerProvider(buildDahlProvider(api, streams));

  if (requested !== undefined && !recognized) {
    pi.on("session_start", (_event, ctx) => {
      if (!ctx.hasUI) return;
      ctx.ui.notify(
        `DAHL_SURFACE=${requested} is not a known surface (use "responses" or "chat"); ` +
          `registered ${api} instead.`,
        "warning",
      );
    });
  }
}
