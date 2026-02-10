import type { NormalizedSignal } from "../../domain/types.js";
import { screenNewListings } from "../bybitStrategies.js";
import type { StrategyContext, StrategyPlugin } from "../types.js";

const LISTING_STRATEGY_IDS = {
  suite: "bybit:new-listing-suite:v1",
  ls25: "bybit:new-listing:ls25_8h:v1",
  red: "bybit:new-listing:red_12h:v1",
  green: "bybit:new-listing:green_24h:v1",
} as const;

function strategyName(strategy: string): string {
  if (strategy === "LS25_8h") return "New Listing LS25";
  if (strategy === "RED_12h") return "New Listing RED";
  return "New Listing GREEN";
}

function strategyId(strategy: string): string {
  if (strategy === "LS25_8h") return LISTING_STRATEGY_IDS.ls25;
  if (strategy === "RED_12h") return LISTING_STRATEGY_IDS.red;
  return LISTING_STRATEGY_IDS.green;
}

export class BybitNewListingPlugin implements StrategyPlugin {
  id = LISTING_STRATEGY_IDS.suite;
  exchange = "bybit" as const;
  description = "Bybit new listing multi-window short suite";
  strategyIds = [
    LISTING_STRATEGY_IDS.suite,
    LISTING_STRATEGY_IDS.ls25,
    LISTING_STRATEGY_IDS.red,
    LISTING_STRATEGY_IDS.green,
  ];

  async run(ctx: StrategyContext): Promise<NormalizedSignal[]> {
    const raw = await screenNewListings(ctx.tickers, ctx.instruments);

    return raw.map<NormalizedSignal>((signal) => ({
      key: `bybit:new-listing:${signal.strategy}:${signal.symbol}`,
      exchange: "bybit",
      strategyId: strategyId(signal.strategy),
      strategyName: strategyName(signal.strategy),
      symbol: signal.symbol,
      direction: signal.direction,
      phase: signal.phase,
      score: signal.score,
      isReady: signal.phase === "READY",
      payload: {
        ...signal,
        generatedAt: new Date(ctx.now).toISOString(),
      },
    }));
  }
}
