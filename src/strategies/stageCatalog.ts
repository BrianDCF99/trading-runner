import type { ExchangeId } from "../domain/types.js";
import { STRATEGY_IDS } from "./ids.js";

export interface StrategyStageDefinition {
  phase: string;
  status: "watching" | "ready" | "holding" | "closed" | "skipped";
  summary: string;
}

export interface StrategyStageCatalog {
  key: string;
  exchange: ExchangeId;
  name: string;
  aliases: string[];
  strategyIds: string[];
  watchingSections: Array<{
    phase: string;
    title: string;
  }>;
  stages: StrategyStageDefinition[];
}

const newListingStageCatalog: StrategyStageCatalog = {
  key: "bybit-new-listing-short-vfinal",
  exchange: "bybit",
  name: "Bybit New Listing Short (FINAL)",
  aliases: ["new-listing", "listing", "bybit-listing", "vfinal"],
  strategyIds: [
    STRATEGY_IDS.bybit.newListing.red4hHiVol,
    STRATEGY_IDS.bybit.newListing.s7PumpDump,
  ],
  watchingSections: [
    { phase: "WATCHING", title: "WATCHING" },
    { phase: "READY_LEG1", title: "LEG1" },
    { phase: "READY_LEG2", title: "LEG2" },
    { phase: "READY_S7", title: "S7" },
    { phase: "CLOSED", title: "CLOSED" },
  ],
  stages: [
    { phase: "WATCHING", status: "watching", summary: "Tracking listing and waiting for 4h/8h checkpoints." },
    { phase: "READY_LEG1", status: "ready", summary: "4h setup is ready for first short entry." },
    { phase: "HOLDING_LEG1", status: "holding", summary: "Leg 1 is considered open and being held." },
    { phase: "READY_LEG2", status: "ready", summary: "8h scale-in setup is ready for second short entry." },
    { phase: "HOLDING_LEG1_LEG2", status: "holding", summary: "Both legs are considered open and being held." },
    { phase: "READY_S7", status: "ready", summary: "8h S7 setup is ready for single short entry." },
    { phase: "HOLDING_S7", status: "holding", summary: "S7 position is considered open and being held." },
    { phase: "READY_CLOSE", status: "ready", summary: "Max hold reached; position should be closed now." },
    { phase: "CLOSED", status: "closed", summary: "Setup completed and position closed." },
    { phase: "SKIPPED", status: "skipped", summary: "Setup disqualified and no trade should be taken." },
  ],
};

const fundingRuleIStageCatalog: StrategyStageCatalog = {
  key: "bybit-funding-rule-i-v7",
  exchange: "bybit",
  name: "Bybit Funding Rule I v7",
  aliases: ["funding", "funding-v7", "rule-i"],
  strategyIds: [STRATEGY_IDS.bybit.funding.ruleI],
  watchingSections: [
    { phase: "WATCHING", title: "WATCHING" },
    { phase: "READY", title: "READY" },
    { phase: "HOLDING", title: "HOLDING" },
    { phase: "READY_CLOSE", title: "CLOSE" },
    { phase: "CLOSED", title: "CLOSED" },
  ],
  stages: [
    { phase: "WATCHING", status: "watching", summary: "Extreme funding episode detected; waiting for normalization." },
    { phase: "READY", status: "ready", summary: "Rule I matched and short entry is ready now." },
    { phase: "HOLDING", status: "holding", summary: "Entry assumed filled; fixed 8h hold is active." },
    { phase: "READY_CLOSE", status: "ready", summary: "8h hold finished; close short now." },
    { phase: "CLOSED", status: "closed", summary: "Funding trade lifecycle completed." },
    { phase: "SKIPPED", status: "skipped", summary: "Normalization observed but Rule I conditions failed." },
  ],
};

const catalogs: StrategyStageCatalog[] = [newListingStageCatalog, fundingRuleIStageCatalog];

function normalizeStrategyToken(token: string): string {
  return token.trim().toLowerCase();
}

export function listAvailableStrategyStageCatalogs(exchange?: ExchangeId): StrategyStageCatalog[] {
  if (!exchange) return catalogs;
  return catalogs.filter((catalog) => catalog.exchange === exchange);
}

export function resolveStrategyStageCatalog(
  exchange: ExchangeId,
  token?: string
): StrategyStageCatalog | null {
  const exchangeCatalogs = listAvailableStrategyStageCatalogs(exchange);
  if (!token) {
    return exchangeCatalogs[0] ?? null;
  }

  const normalized = normalizeStrategyToken(token);
  for (const catalog of exchangeCatalogs) {
    if (normalizeStrategyToken(catalog.key) === normalized) return catalog;
    if (normalizeStrategyToken(catalog.name) === normalized) return catalog;
    if (catalog.aliases.some((alias) => normalizeStrategyToken(alias) === normalized)) return catalog;
    if (catalog.strategyIds.some((id) => normalizeStrategyToken(id) === normalized)) return catalog;
  }
  return null;
}

export function formatStageStatusBadge(status: StrategyStageDefinition["status"]): string {
  if (status === "watching") return "🟡";
  if (status === "ready") return "🟢";
  if (status === "holding") return "🔵";
  if (status === "closed") return "⚪";
  return "⚫";
}
