import type { InstrumentInfo, TickerData } from "../exchanges/bybitClient.js";
import type { ExchangeId, NormalizedSetup } from "../domain/types.js";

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
  trackerStateKey?: string;
  hydrateTrackerState?(snapshot: unknown): void;
  getTrackerStateSnapshot?(): Record<string, unknown>;
  run(ctx: StrategyContext): Promise<NormalizedSetup[]>;
}
