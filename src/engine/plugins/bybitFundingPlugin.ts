import type { NormalizedSetup } from "../../domain/types.js";
import {
  getFundingRuleITrackerSnapshot,
  hydrateFundingRuleITrackers,
  screenFundingRuleIBybit,
} from "../../strategies/funding/bybitFundingRuleI.js";
import { STRATEGY_IDS } from "../../strategies/ids.js";
import type { StrategyContext, StrategyPlugin } from "../types.js";

export class BybitFundingPlugin implements StrategyPlugin {
  id = STRATEGY_IDS.bybit.funding.suite;
  exchange = "bybit" as const;
  description = "Funding Rule I v7 short strategy";
  strategyIds = [STRATEGY_IDS.bybit.funding.suite, STRATEGY_IDS.bybit.funding.ruleI];
  trackerStateKey = "bybit:funding:rule-i:v7:trackers";

  hydrateTrackerState(snapshot: unknown): void {
    hydrateFundingRuleITrackers(snapshot);
  }

  getTrackerStateSnapshot(): Record<string, unknown> {
    return getFundingRuleITrackerSnapshot();
  }

  async run(ctx: StrategyContext): Promise<NormalizedSetup[]> {
    const raw = await screenFundingRuleIBybit(ctx.tickers, ctx.instruments, ctx.now);

    return raw.map<NormalizedSetup>((setup) => ({
      key: `bybit:funding:rule-i:${setup.symbol}`,
      exchange: "bybit",
      strategyId: STRATEGY_IDS.bybit.funding.ruleI,
      strategyName: "Funding Rule I v7",
      symbol: setup.symbol,
      direction: setup.direction,
      phase: setup.phase,
      score: setup.score,
      isReady: setup.phase === "READY",
      payload: {
        ...setup,
        generatedAt: new Date(ctx.now).toISOString(),
      },
    }));
  }
}
