import type { NormalizedSetup } from "../../domain/types.js";
import { screenFundingShorts } from "../bybitStrategies.js";
import type { StrategyContext, StrategyPlugin } from "../types.js";

export class BybitFundingPlugin implements StrategyPlugin {
  id = "bybit:funding-short:v1";
  exchange = "bybit" as const;
  description = "Funding rate normalization short strategy";
  strategyIds = [this.id];

  async run(ctx: StrategyContext): Promise<NormalizedSetup[]> {
    const raw = await screenFundingShorts(ctx.tickers, ctx.instruments);

    return raw.map<NormalizedSetup>((setup) => ({
      key: `bybit:funding-short:${setup.symbol}`,
      exchange: "bybit",
      strategyId: this.id,
      strategyName: "Funding Short",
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
