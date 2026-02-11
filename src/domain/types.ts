export type ExchangeId = "bybit" | "binance" | "okx";

export interface NormalizedSetup {
  key: string;
  exchange: ExchangeId;
  strategyId: string;
  strategyName: string;
  symbol: string;
  direction: "SHORT" | "LONG";
  phase: string;
  score: number;
  isReady: boolean;
  payload: Record<string, unknown>;
}

export interface MarketStateRow {
  exchange: ExchangeId;
  symbol: string;
  price: number;
  change24h: number;
  fundingRate: number;
  nextFundingTime: number;
  openInterest: number;
  volume24h: number;
  updatedAt: string;
}

export interface ScanRunInput {
  exchange: ExchangeId;
  runnerName: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "ok" | "error";
  error?: string;
  setupCount: number;
  readySetupCount: number;
  meta?: Record<string, unknown>;
}

export interface ExistingSetupState {
  signal_key: string;
  phase: string;
  is_ready: boolean;
}

export interface RunnerStatusSnapshot {
  exchange: ExchangeId;
  runnerName: string;
  lastHeartbeat: string | null;
  status: string | null;
  lastError: string | null;
  lastRunAt: string | null;
  lastRunDurationMs: number | null;
  readySetupCount: number;
  setupCount: number;
}
