import { config } from "../config/env.js";

const BASE = config.bybitApiBase;

async function apiGet(path: string, params: Record<string, string | number> = {}): Promise<any> {
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");

  const url = `${BASE}${path}${qs ? `?${qs}` : ""}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Bybit API HTTP ${res.status}`);

  const json = await res.json();
  if (json.retCode !== 0) {
    throw new Error(json.retMsg ?? `Bybit API retCode ${json.retCode}`);
  }

  return json.result;
}

export interface TickerData {
  symbol: string;
  lastPrice: string;
  indexPrice: string;
  markPrice: string;
  prevPrice24h: string;
  price24hPcnt: string;
  highPrice24h: string;
  lowPrice24h: string;
  turnover24h: string;
  volume24h: string;
  fundingRate: string;
  nextFundingTime: string;
  bid1Price: string;
  bid1Size: string;
  ask1Price: string;
  ask1Size: string;
  openInterest: string;
  openInterestValue: string;
}

export interface InstrumentInfo {
  symbol: string;
  baseCoin: string;
  quoteCoin: string;
  status: string;
  launchTime: string;
  fundingInterval: number;
  settleCoin: string;
  contractType: string;
}

export interface OIRecord {
  openInterest: string;
  timestamp: string;
}

export interface LSRatioRecord {
  symbol: string;
  buyRatio: string;
  sellRatio: string;
  timestamp: string;
}

export interface KlineRecord {
  startTime: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  closePrice: string;
  volume: string;
  turnover: string;
}

export interface OrderbookData {
  s: string;
  b: string[][];
  a: string[][];
  ts: number;
  u: number;
}

export async function getTickers(): Promise<TickerData[]> {
  const result = await apiGet("/v5/market/tickers", { category: "linear" });
  return result.list ?? [];
}

export async function getInstrumentInfo(cursor?: string): Promise<{ list: InstrumentInfo[]; nextPageCursor: string }> {
  const params: Record<string, string | number> = { category: "linear", limit: 1000 };
  if (cursor) params.cursor = cursor;

  const result = await apiGet("/v5/market/instruments-info", params);

  return {
    list: (result.list ?? []).map((inst: any) => ({
      symbol: inst.symbol,
      baseCoin: inst.baseCoin,
      quoteCoin: inst.quoteCoin,
      status: inst.status,
      launchTime: inst.launchTime,
      fundingInterval: inst.fundingInterval ? Number(inst.fundingInterval) : 480,
      settleCoin: inst.settleCoin ?? "USDT",
      contractType: inst.contractType ?? "LinearPerpetual",
    })),
    nextPageCursor: result.nextPageCursor ?? "",
  };
}

export async function getAllInstruments(): Promise<InstrumentInfo[]> {
  const all: InstrumentInfo[] = [];
  let cursor = "";

  do {
    const page = await getInstrumentInfo(cursor);
    all.push(...page.list);
    cursor = page.nextPageCursor;
  } while (cursor);

  return all;
}

export async function getOpenInterest(
  symbol: string,
  intervalTime: "5min" | "15min" | "30min" | "1h" | "4h" | "1d",
  limit = 50,
  startTime?: number,
  endTime?: number
): Promise<OIRecord[]> {
  const params: Record<string, string | number> = {
    category: "linear",
    symbol,
    intervalTime,
    limit,
  };
  if (startTime) params.startTime = startTime;
  if (endTime) params.endTime = endTime;

  const result = await apiGet("/v5/market/open-interest", params);
  return result.list ?? [];
}

export async function getLongShortRatio(
  symbol: string,
  period: "5min" | "15min" | "30min" | "1h" | "4h" | "1d" = "1h",
  limit = 50
): Promise<LSRatioRecord[]> {
  const result = await apiGet("/v5/market/account-ratio", {
    category: "linear",
    symbol,
    period,
    limit,
  });
  return result.list ?? [];
}

export async function getKlines(
  symbol: string,
  interval: string,
  limit = 200,
  startTime?: number,
  endTime?: number
): Promise<KlineRecord[]> {
  const params: Record<string, string | number> = {
    category: "linear",
    symbol,
    interval,
    limit,
  };
  if (startTime) params.start = startTime;
  if (endTime) params.end = endTime;

  const result = await apiGet("/v5/market/kline", params);
  return (result.list ?? []).map((k: string[]) => ({
    startTime: k[0],
    openPrice: k[1],
    highPrice: k[2],
    lowPrice: k[3],
    closePrice: k[4],
    volume: k[5],
    turnover: k[6],
  }));
}

export async function getOrderbook(symbol: string, limit = 25): Promise<OrderbookData> {
  const result = await apiGet("/v5/market/orderbook", {
    category: "linear",
    symbol,
    limit,
  });
  return result;
}
