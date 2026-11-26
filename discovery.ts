/**
 * Live model discovery — the dynamic half of a semi-dynamic catalog.
 *
 * `GET /v1/models` is PUBLIC on this gateway (no Authorization header, measured
 * 2026-11-26) and returns exactly the three catalog ids with synthetic
 * metadata (`created: 1677610602`, `owned_by: "gonka"` on every row) — no
 * context window, no pricing, no supported_parameters. The overlay is
 * therefore deliberately **additive** and **unknowns-only**: known ids keep
 * their curated windows, and a failed or empty listing leaves the baseline
 * untouched instead of emptying the picker.
 */

import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID, EXCLUDED_ID_RE, EXCLUDED_MODELS } from "./catalog.ts";
import { unknownModelToModel, type DahlModel, type GatewayApi } from "./models.ts";

/** One `GET /v1/models` row (live shape, 2026-11-26: id/object/created/owned_by only). */
export interface DiscoveredModel {
  id: string;
}

interface ModelsResponse {
  data?: unknown[];
}

/** Pull the ids out of a `/v1/models` body. Pure, testable offline. */
export function parseListing(payload: unknown): DiscoveredModel[] {
  if (typeof payload !== "object" || payload === null) return [];
  const data = (payload as ModelsResponse).data;
  if (!Array.isArray(data)) return [];
  const out: DiscoveredModel[] = [];
  for (const raw of data) {
    if (typeof raw !== "object" || raw === null) continue;
    const id = (raw as Record<string, unknown>).id;
    if (typeof id !== "string" || !id.trim()) continue;
    out.push({ id: id.trim() });
  }
  return out;
}

/**
 * "Known" means decided: registered OR deliberately excluded. Alias-normalised
 * by lowercase trim so a refresh cannot re-add an excluded id under a spelling
 * variant (pitfalls C28).
 */
export function isKnownId(id: string): boolean {
  const normalised = id.trim().toLowerCase();
  if (CATALOG_BY_ID.has(id) || Object.hasOwn(EXCLUDED_MODELS, id)) return true;
  for (const known of CATALOG_BY_ID.keys()) {
    if (known.toLowerCase() === normalised) return true;
  }
  for (const known of Object.keys(EXCLUDED_MODELS)) {
    if (known.toLowerCase() === normalised) return true;
  }
  return false;
}

/** Keep only ids that can serve a coding agent: undecided and not a non-chat family. */
export function selectOverlayIds(rows: readonly DiscoveredModel[]): DiscoveredModel[] {
  return rows.filter((row) => !isKnownId(row.id) && !EXCLUDED_ID_RE.test(row.id));
}

export function buildOverlay(
  rows: readonly DiscoveredModel[],
  api: GatewayApi,
  baseUrl: string,
): DahlModel[] {
  return selectOverlayIds(rows).map((row) => unknownModelToModel(row.id, api, baseUrl));
}

/**
 * `fetchModels` implementation. Never throws: returning `[]` leaves the curated
 * baseline (and any previously persisted overlay) untouched, so an offline or
 * throttled start degrades to "static catalog" instead of "broken provider".
 * The listing is public — no credential is needed, only `allowNetwork`.
 */
export async function fetchDahlModels(
  api: GatewayApi,
  baseUrl: string,
  context: RefreshModelsContext,
  timeoutMs = 8_000,
): Promise<DahlModel[]> {
  if (!context.allowNetwork || context.signal.aborted) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  context.signal.addEventListener("abort", onAbort, { once: true });

  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/models`;
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return [];
    return buildOverlay(parseListing(await response.json()), api, baseUrl);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener("abort", onAbort);
  }
}
