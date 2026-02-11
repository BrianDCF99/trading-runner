import type { NormalizedSetup } from "../../domain/types.js";
import {
  getStrategyTrackerSnapshot,
  hydrateStrategyTrackers,
  screenNewListings,
} from "../bybitStrategies.js";
import { STRATEGY_IDS } from "../../strategies/ids.js";
import type { StrategyContext, StrategyPlugin } from "../types.js";

function strategyName(strategy: string): string {
  if (strategy === "RED4H_HIVOL") return "New Listing Red4h+HiVol";
  return "New Listing S7 PumpDump";
}

function strategyId(strategy: string): string {
  if (strategy === "RED4H_HIVOL") return STRATEGY_IDS.bybit.newListing.red4hHiVol;
  return STRATEGY_IDS.bybit.newListing.s7PumpDump;
}

export class BybitNewListingPlugin implements StrategyPlugin {
  id = STRATEGY_IDS.bybit.newListing.suite;
  exchange = "bybit" as const;
  description = "Bybit new listing Portfolio B v2 (Red4h+HiVol + S7 PumpDump, SI-C)";
  trackerStateKey = "bybit:new-listing:v2:trackers";
  strategyIds = [
    STRATEGY_IDS.bybit.newListing.suite,
    STRATEGY_IDS.bybit.newListing.red4hHiVol,
    STRATEGY_IDS.bybit.newListing.s7PumpDump,
  ];

  hydrateTrackerState(snapshot: unknown): void {
    hydrateStrategyTrackers(snapshot);
  }

  getTrackerStateSnapshot(): Record<string, unknown> {
    return getStrategyTrackerSnapshot();
  }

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
