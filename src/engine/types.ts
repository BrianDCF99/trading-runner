import type { InstrumentInfo, TickerData } from "../exchanges/bybitClient.js";
import type { ExchangeId, NormalizedSignal } from "../domain/types.js";

export interface StrategyContext {
  exchange: ExchangeId;
  tickers: TickerData[];
  instruments: InstrumentInfo[];
  now: number;
}

export interface StrategyPlugin {
  id: string;
  exchange: ExchangeId;
  description: string;
  strategyIds?: string[];
  run(ctx: StrategyContext): Promise<NormalizedSignal[]>;
}
