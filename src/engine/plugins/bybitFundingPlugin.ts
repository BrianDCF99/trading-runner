import type { NormalizedSignal } from "../../domain/types.js";
import { screenFundingShorts } from "../bybitStrategies.js";
import type { StrategyContext, StrategyPlugin } from "../types.js";

export class BybitFundingPlugin implements StrategyPlugin {
  id = "bybit:funding-short:v1";
  exchange = "bybit" as const;
  description = "Funding rate normalization short strategy";
  strategyIds = [this.id];

  async run(ctx: StrategyContext): Promise<NormalizedSignal[]> {
    const raw = await screenFundingShorts(ctx.tickers, ctx.instruments);

    return raw.map<NormalizedSignal>((signal) => ({
      key: `bybit:funding-short:${signal.symbol}`,
      exchange: "bybit",
      strategyId: this.id,
      strategyName: "Funding Short",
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
