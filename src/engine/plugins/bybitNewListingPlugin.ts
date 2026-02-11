import type { NormalizedSetup } from "../../domain/types.js";
import { screenNewListings } from "../bybitStrategies.js";
import type { StrategyContext, StrategyPlugin } from "../types.js";

const LISTING_STRATEGY_IDS = {
  suite: "bybit:new-listing-suite:v2",
  red4hHiVol: "bybit:new-listing:red4h-hivol:v2",
  s7PumpDump: "bybit:new-listing:s7-pumpdump:v2",
} as const;

function strategyName(strategy: string): string {
  if (strategy === "RED4H_HIVOL") return "New Listing Red4h+HiVol";
  return "New Listing S7 PumpDump";
}

function strategyId(strategy: string): string {
  if (strategy === "RED4H_HIVOL") return LISTING_STRATEGY_IDS.red4hHiVol;
  return LISTING_STRATEGY_IDS.s7PumpDump;
}

export class BybitNewListingPlugin implements StrategyPlugin {
  id = LISTING_STRATEGY_IDS.suite;
  exchange = "bybit" as const;
  description = "Bybit new listing Portfolio B v2 (Red4h+HiVol + S7 PumpDump, SI-C)";
  strategyIds = [
    LISTING_STRATEGY_IDS.suite,
    LISTING_STRATEGY_IDS.red4hHiVol,
    LISTING_STRATEGY_IDS.s7PumpDump,
  ];

  async run(ctx: StrategyContext): Promise<NormalizedSetup[]> {
    const raw = await screenNewListings(ctx.tickers, ctx.instruments);

    return raw.map<NormalizedSetup>((setup) => ({
      key: `bybit:new-listing:${setup.strategy}:${setup.symbol}`,
      exchange: "bybit",
      strategyId: strategyId(setup.strategy),
      strategyName: strategyName(setup.strategy),
      symbol: setup.symbol,
      direction: setup.direction,
      phase: setup.phase,
      score: setup.score,
      isReady: setup.phase === "READY_LEG1" || setup.phase === "READY_LEG2" || setup.phase === "READY_S7",
      payload: {
        ...setup,
        generatedAt: new Date(ctx.now).toISOString(),
      },
    }));
  }
}
