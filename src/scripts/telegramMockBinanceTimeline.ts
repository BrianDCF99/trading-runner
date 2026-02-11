import { createReadStream } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { config, hasTelegramConfig } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { formatPacificDateTime } from "../lib/time.js";
import { TelegramBot } from "../notifications/telegramBot.js";
import { formatWatchingFlowMessage } from "../notifications/watchingFlowMessage.js";
import { resolveWatchingCheckpointLabel } from "../strategies/nextAlert.js";
import type { ActiveTrackedSetup } from "../storage/supabaseStore.js";

interface ListingEntry {
  symbol: string;
  listingTimeMs: number;
}

interface Candle1m {
  openTimeMs: number;
  open: number;
  high: number;
  close: number;
  quoteVolume: number;
}

interface SymbolFeatures {
  symbol: string;
  listingTimeMs: number;
  listingPrice: number;
  turnover1h: number;
  close4h: number | null;
  close8h: number | null;
  close14d: number | null;
  ret4h: number | null;
  ret8h: number | null;
  maxPump4h: number | null;
  maxPump8h: number | null;
  maxHigh4hTo14d: number | null;
  maxHigh8hTo14d: number | null;
}

interface Candle1hTester {
  openTime: number;
  open: number;
  high: number;
  close: number;
  quoteVolume: number;
}

interface CandleCsv1m {
  timestamp: number;
  open: number;
  high: number;
  close: number;
  turnover: number;
}

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;
const HOLD_HOURS = 14 * 24;
const TURNOVER_MIN = 1_000_000;
const LIQUIDATION_MULTIPLIER_2X_SHORT = 1.475;

type OutcomePath = "NONE" | "LEG1_ONLY" | "LEG2" | "S7";
type DiedStage = "WATCHING" | "LEG1" | "LEG2" | "S7";

interface SymbolOutcome {
  path: OutcomePath;
  closedWinner: boolean;
  diedStage: DiedStage | null;
}

interface SymbolReplayContext {
  feature: SymbolFeatures;
  outcome: SymbolOutcome;
}

function parseArgs(): {
  dryRun: boolean;
  symbolsLimit: number;
  cycles: number;
  dataRoot: string;
  sendDelayMs: number;
} {
  const args = process.argv.slice(2);
  const readNumber = (flag: string, fallback: number): number => {
    const idx = args.indexOf(flag);
    if (idx === -1) return fallback;
    const raw = args[idx + 1];
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  const readString = (flag: string, fallback: string): string => {
    const idx = args.indexOf(flag);
    if (idx === -1) return fallback;
    return args[idx + 1] ?? fallback;
  };

  return {
    dryRun: args.includes("--dry-run"),
    symbolsLimit: readNumber("--symbols", 80),
    cycles: readNumber("--cycles", 8),
    sendDelayMs: readNumber("--send-delay-ms", 500),
    dataRoot: readString(
      "--data-root",
      path.resolve(process.cwd(), "../trading-data/data/binance")
    ),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseFloatSafe(value: unknown): number {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : 0;
}

function pct(base: number, current: number): number | null {
  if (base <= 0 || !Number.isFinite(base) || !Number.isFinite(current)) return null;
  return (current - base) / base;
}

function computeFeatures(listingTimeMs: number, candles: Candle1m[]): SymbolFeatures | null {
  if (candles.length === 0) return null;
  const listingPrice = candles[0].open;
  if (!Number.isFinite(listingPrice) || listingPrice <= 0) return null;

  const firstHour = candles.filter((c) => c.openTimeMs < listingTimeMs + ONE_HOUR_MS);
  const upto4h = candles.filter((c) => c.openTimeMs < listingTimeMs + 4 * ONE_HOUR_MS);
  const upto8h = candles.filter((c) => c.openTimeMs < listingTimeMs + 8 * ONE_HOUR_MS);
  const upto14d = candles.filter((c) => c.openTimeMs < listingTimeMs + 14 * ONE_DAY_MS);
  if (upto4h.length === 0 || upto8h.length === 0 || upto14d.length === 0) return null;

  const from4hTo14d = candles.filter(
    (c) => c.openTimeMs >= listingTimeMs + 4 * ONE_HOUR_MS && c.openTimeMs < listingTimeMs + 14 * ONE_DAY_MS
  );
  const from8hTo14d = candles.filter(
    (c) => c.openTimeMs >= listingTimeMs + 8 * ONE_HOUR_MS && c.openTimeMs < listingTimeMs + 14 * ONE_DAY_MS
  );

  const close4h = upto4h[upto4h.length - 1].close;
  const close8h = upto8h[upto8h.length - 1].close;
  const close14d = upto14d[upto14d.length - 1].close;
  const maxHigh4h = Math.max(...upto4h.map((c) => c.high));
  const maxHigh8h = Math.max(...upto8h.map((c) => c.high));
  const turnover1h = firstHour.reduce((sum, c) => sum + c.quoteVolume, 0);
  const maxHigh4hTo14d = from4hTo14d.length > 0 ? Math.max(...from4hTo14d.map((c) => c.high)) : null;
  const maxHigh8hTo14d = from8hTo14d.length > 0 ? Math.max(...from8hTo14d.map((c) => c.high)) : null;

  return {
    symbol: "",
    listingTimeMs,
    listingPrice,
    turnover1h,
    close4h,
    close8h,
    close14d,
    ret4h: pct(listingPrice, close4h),
    ret8h: pct(listingPrice, close8h),
    maxPump4h: pct(listingPrice, maxHigh4h),
    maxPump8h: pct(listingPrice, maxHigh8h),
    maxHigh4hTo14d,
    maxHigh8hTo14d,
  };
}

async function readFirstCandles(candlesPath: string, maxRows = 600): Promise<Candle1m[]> {
  const rows: Candle1m[] = [];
  const stream = createReadStream(candlesPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      rows.push({
        openTimeMs: Number(parsed.openTimeMs),
        open: parseFloatSafe(parsed.open),
        high: parseFloatSafe(parsed.high),
        close: parseFloatSafe(parsed.close),
        quoteVolume: parseFloatSafe(parsed.quoteVolume),
      });
      if (rows.length >= maxRows) break;
    } catch {
      // ignore malformed rows
    }
  }

  rl.close();
  stream.close();
  return rows;
}

async function loadListings(listingsPath: string): Promise<ListingEntry[]> {
  const raw = await readFile(listingsPath, "utf8");
  const parsed = JSON.parse(raw) as { symbols?: Array<{ symbol: string; listingTimeMs: number }> };
  const symbols = parsed.symbols ?? [];
  return symbols
    .filter((row) => row?.symbol && Number.isFinite(row?.listingTimeMs))
    .map((row) => ({ symbol: row.symbol, listingTimeMs: Number(row.listingTimeMs) }));
}

async function loadListingsCsv(listingsCsvPath: string): Promise<ListingEntry[]> {
  const raw = await readFile(listingsCsvPath, "utf8");
  const lines = raw.split(/\r?\n/).filter(Boolean);
  if (lines.length <= 1) return [];
  const entries: ListingEntry[] = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(",");
    if (parts.length < 2) continue;
    const symbol = parts[0]?.trim();
    const listingTimeMs = Number(parts[1]);
    if (!symbol || !Number.isFinite(listingTimeMs) || listingTimeMs <= 0) continue;
    entries.push({ symbol, listingTimeMs });
  }
  return entries;
}

async function pathExists(input: string): Promise<boolean> {
  try {
    await access(input);
    return true;
  } catch {
    return false;
  }
}

function computeFeaturesFromTesterHourly(
  symbol: string,
  onboardTime: number,
  candles1h: Candle1hTester[]
): SymbolFeatures | null {
  if (!Number.isFinite(onboardTime) || onboardTime <= 0) return null;
  if (candles1h.length === 0) return null;
  const listingPrice = candles1h[0].open;
  if (!Number.isFinite(listingPrice) || listingPrice <= 0) return null;

  const upto4h = candles1h.filter((c) => c.openTime < onboardTime + 4 * ONE_HOUR_MS);
  const upto8h = candles1h.filter((c) => c.openTime < onboardTime + 8 * ONE_HOUR_MS);
  const upto14d = candles1h.filter((c) => c.openTime < onboardTime + 14 * ONE_DAY_MS);
  if (upto4h.length === 0 || upto8h.length === 0 || upto14d.length === 0) return null;

  const from4hTo14d = candles1h.filter(
    (c) => c.openTime >= onboardTime + 4 * ONE_HOUR_MS && c.openTime < onboardTime + 14 * ONE_DAY_MS
  );
  const from8hTo14d = candles1h.filter(
    (c) => c.openTime >= onboardTime + 8 * ONE_HOUR_MS && c.openTime < onboardTime + 14 * ONE_DAY_MS
  );

  const close4h = upto4h[upto4h.length - 1].close;
  const close8h = upto8h[upto8h.length - 1].close;
  const close14d = upto14d[upto14d.length - 1].close;
  const maxHigh4h = Math.max(...upto4h.map((c) => c.high));
  const maxHigh8h = Math.max(...upto8h.map((c) => c.high));
  const turnover1h = candles1h[0].quoteVolume;
  const maxHigh4hTo14d = from4hTo14d.length > 0 ? Math.max(...from4hTo14d.map((c) => c.high)) : null;
  const maxHigh8hTo14d = from8hTo14d.length > 0 ? Math.max(...from8hTo14d.map((c) => c.high)) : null;

  return {
    symbol,
    listingTimeMs: onboardTime,
    listingPrice,
    turnover1h,
    close4h,
    close8h,
    close14d,
    ret4h: pct(listingPrice, close4h),
    ret8h: pct(listingPrice, close8h),
    maxPump4h: pct(listingPrice, maxHigh4h),
    maxPump8h: pct(listingPrice, maxHigh8h),
    maxHigh4hTo14d,
    maxHigh8hTo14d,
  };
}

async function readCsv1mRows(csvPath: string, maxRows = 25_000): Promise<CandleCsv1m[]> {
  const rows: CandleCsv1m[] = [];
  const stream = createReadStream(csvPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let isFirstLine = true;

  for await (const line of rl) {
    if (!line.trim()) continue;
    if (isFirstLine) {
      isFirstLine = false;
      continue;
    }
    const parts = line.split(",");
    if (parts.length < 7) continue;
    rows.push({
      timestamp: Number(parts[0]),
      open: parseFloatSafe(parts[1]),
      high: parseFloatSafe(parts[2]),
      close: parseFloatSafe(parts[4]),
      turnover: parseFloatSafe(parts[6]),
    });
    if (rows.length >= maxRows) break;
  }

  rl.close();
  stream.close();
  return rows;
}

function computeFeaturesFromKlines1mCsv(
  symbol: string,
  listingTimeMs: number,
  candles: CandleCsv1m[]
): SymbolFeatures | null {
  if (!Number.isFinite(listingTimeMs) || listingTimeMs <= 0) return null;
  if (candles.length === 0) return null;
  const listingPrice = candles[0].open;
  if (!Number.isFinite(listingPrice) || listingPrice <= 0) return null;

  const firstHour = candles.filter((c) => c.timestamp < listingTimeMs + ONE_HOUR_MS);
  const upto4h = candles.filter((c) => c.timestamp < listingTimeMs + 4 * ONE_HOUR_MS);
  const upto8h = candles.filter((c) => c.timestamp < listingTimeMs + 8 * ONE_HOUR_MS);
  const upto14d = candles.filter((c) => c.timestamp < listingTimeMs + 14 * ONE_DAY_MS);
  if (upto4h.length === 0 || upto8h.length === 0 || upto14d.length === 0) return null;

  const from4hTo14d = candles.filter(
    (c) => c.timestamp >= listingTimeMs + 4 * ONE_HOUR_MS && c.timestamp < listingTimeMs + 14 * ONE_DAY_MS
  );
  const from8hTo14d = candles.filter(
    (c) => c.timestamp >= listingTimeMs + 8 * ONE_HOUR_MS && c.timestamp < listingTimeMs + 14 * ONE_DAY_MS
  );

  const close4h = upto4h[upto4h.length - 1].close;
  const close8h = upto8h[upto8h.length - 1].close;
  const close14d = upto14d[upto14d.length - 1].close;
  const maxHigh4h = Math.max(...upto4h.map((c) => c.high));
  const maxHigh8h = Math.max(...upto8h.map((c) => c.high));
  const turnover1h = firstHour.reduce((sum, c) => sum + c.turnover, 0);
  const maxHigh4hTo14d = from4hTo14d.length > 0 ? Math.max(...from4hTo14d.map((c) => c.high)) : null;
  const maxHigh8hTo14d = from8hTo14d.length > 0 ? Math.max(...from8hTo14d.map((c) => c.high)) : null;

  return {
    symbol,
    listingTimeMs,
    listingPrice,
    turnover1h,
    close4h,
    close8h,
    close14d,
    ret4h: pct(listingPrice, close4h),
    ret8h: pct(listingPrice, close8h),
    maxPump4h: pct(listingPrice, maxHigh4h),
    maxPump8h: pct(listingPrice, maxHigh8h),
    maxHigh4hTo14d,
    maxHigh8hTo14d,
  };
}

function classifyOutcome(feature: SymbolFeatures): SymbolOutcome {
  const turnoverMet = feature.turnover1h > TURNOVER_MIN;
  const legsEligible =
    turnoverMet &&
    feature.ret4h !== null &&
    feature.ret4h < 0 &&
    feature.maxPump4h !== null &&
    feature.maxPump4h <= 0.5;
  const leg2Eligible = legsEligible && feature.ret8h !== null && feature.ret8h < -0.1;
  const s7Eligible =
    !legsEligible &&
    feature.maxPump4h !== null &&
    feature.maxPump4h > 0.15 &&
    feature.ret8h !== null &&
    feature.ret8h < 0 &&
    feature.maxPump8h !== null &&
    feature.maxPump8h <= 0.5;

  const close14d = feature.close14d;
  const liqLeg1 =
    feature.close4h !== null &&
    feature.maxHigh4hTo14d !== null &&
    feature.maxHigh4hTo14d >= feature.close4h * LIQUIDATION_MULTIPLIER_2X_SHORT;
  const liqLeg2 =
    feature.close8h !== null &&
    feature.maxHigh8hTo14d !== null &&
    feature.maxHigh8hTo14d >= feature.close8h * LIQUIDATION_MULTIPLIER_2X_SHORT;
  const liqS7 = liqLeg2;

  if (leg2Eligible) {
    if (liqLeg1 || liqLeg2) return { path: "LEG2", closedWinner: false, diedStage: "LEG2" };
    if (close14d !== null && feature.close4h !== null && feature.close8h !== null) {
      const leg1Return = (feature.close4h - close14d) / feature.close4h;
      const leg2Return = (feature.close8h - close14d) / feature.close8h;
      const weighted = (5 * leg1Return + 7 * leg2Return) / 12;
      return weighted > 0
        ? { path: "LEG2", closedWinner: true, diedStage: null }
        : { path: "LEG2", closedWinner: false, diedStage: "LEG2" };
    }
    return { path: "LEG2", closedWinner: false, diedStage: "LEG2" };
  }

  if (legsEligible) {
    if (liqLeg1) return { path: "LEG1_ONLY", closedWinner: false, diedStage: "LEG1" };
    if (close14d !== null && feature.close4h !== null) {
      return close14d < feature.close4h
        ? { path: "LEG1_ONLY", closedWinner: true, diedStage: null }
        : { path: "LEG1_ONLY", closedWinner: false, diedStage: "LEG1" };
    }
    return { path: "LEG1_ONLY", closedWinner: false, diedStage: "LEG1" };
  }

  if (s7Eligible) {
    if (liqS7) return { path: "S7", closedWinner: false, diedStage: "S7" };
    if (close14d !== null && feature.close8h !== null) {
      return close14d < feature.close8h
        ? { path: "S7", closedWinner: true, diedStage: null }
        : { path: "S7", closedWinner: false, diedStage: "S7" };
    }
    return { path: "S7", closedWinner: false, diedStage: "S7" };
  }

  return { path: "NONE", closedWinner: false, diedStage: "WATCHING" };
}

function toTrackingState(context: SymbolReplayContext, timelineMs: number): ActiveTrackedSetup | null {
  const { feature, outcome } = context;
  if (timelineMs < feature.listingTimeMs) return null;
  const ageMs = timelineMs - feature.listingTimeMs;
  const ageHours = ageMs / ONE_HOUR_MS;
  const closeTimeMs = feature.listingTimeMs + HOLD_HOURS * ONE_HOUR_MS;

  let phase = "WATCHING";
  let strategyId = "bybit:new-listing:red4h-hivol:v2";
  let entryHour = 4;

  if (timelineMs >= closeTimeMs) {
    if (outcome.closedWinner) {
      phase = "CLOSED";
      if (outcome.path === "S7") {
        strategyId = "bybit:new-listing:s7-pumpdump:v2";
        entryHour = 8;
      } else if (outcome.path === "LEG2") {
        strategyId = "bybit:new-listing:red4h-hivol:v2";
        entryHour = 8;
      }
    } else {
      return null;
    }
  } else if (ageHours >= 8) {
    if (outcome.path === "LEG2") {
      phase = "READY_LEG2";
      strategyId = "bybit:new-listing:red4h-hivol:v2";
      entryHour = 8;
    } else if (outcome.path === "LEG1_ONLY") {
      phase = "READY_LEG1";
      strategyId = "bybit:new-listing:red4h-hivol:v2";
      entryHour = 4;
    } else if (outcome.path === "S7") {
      phase = "READY_S7";
      strategyId = "bybit:new-listing:s7-pumpdump:v2";
      entryHour = 8;
    } else {
      return null;
    }
  } else if (ageHours >= 4) {
    if (outcome.path === "LEG1_ONLY" || outcome.path === "LEG2") {
      phase = "READY_LEG1";
      strategyId = "bybit:new-listing:red4h-hivol:v2";
      entryHour = 4;
    } else {
      phase = "WATCHING";
      strategyId = "bybit:new-listing:s7-pumpdump:v2";
      entryHour = 8;
    }
  }

  return {
    key: `mock:timeline:${feature.symbol}`,
    exchange: "bybit",
    strategyId,
    strategyName:
      strategyId === "bybit:new-listing:s7-pumpdump:v2"
        ? "New Listing S7 PumpDump"
        : "New Listing Red4h+HiVol",
    symbol: feature.symbol,
    direction: "SHORT",
    phase,
    score: phase.startsWith("READY") ? 100 : phase === "WATCHING" ? 30 : 90,
    isReady: phase === "READY_LEG1" || phase === "READY_LEG2" || phase === "READY_S7",
    payload: {
      launchTime: feature.listingTimeMs,
      listingPrice: feature.listingPrice,
      turnover1h: feature.turnover1h,
      ret4h: feature.ret4h,
      ret8h: feature.ret8h,
      maxPump4h: feature.maxPump4h,
      maxPump8h: feature.maxPump8h,
      entryHour,
      exitHoursFromListing: HOLD_HOURS + entryHour,
      timelineTimeMs: timelineMs,
    },
    updatedAt: new Date(timelineMs).toISOString(),
  };
}

function buildTrackingStats(contexts: SymbolReplayContext[]): {
  passedWatching: number;
  passedLeg1: number;
  passedLeg2: number;
  passedS7: number;
  closedWinners: number;
  diedWatching: number;
  diedLeg1: number;
  diedLeg2: number;
  diedS7: number;
} {
  const stats = {
    passedWatching: contexts.length,
    passedLeg1: 0,
    passedLeg2: 0,
    passedS7: 0,
    closedWinners: 0,
    diedWatching: 0,
    diedLeg1: 0,
    diedLeg2: 0,
    diedS7: 0,
  };

  for (const context of contexts) {
    const { outcome } = context;
    if (outcome.path === "LEG1_ONLY" || outcome.path === "LEG2") stats.passedLeg1 += 1;
    if (outcome.path === "LEG2") stats.passedLeg2 += 1;
    if (outcome.path === "S7") stats.passedS7 += 1;
    if (outcome.closedWinner) stats.closedWinners += 1;
    if (outcome.diedStage === "WATCHING") stats.diedWatching += 1;
    if (outcome.diedStage === "LEG1") stats.diedLeg1 += 1;
    if (outcome.diedStage === "LEG2") stats.diedLeg2 += 1;
    if (outcome.diedStage === "S7") stats.diedS7 += 1;
  }

  return stats;
}

async function main(): Promise<void> {
  const { dryRun, symbolsLimit, cycles, dataRoot, sendDelayMs } = parseArgs();
  const bot = new TelegramBot({
    token: config.telegramBotToken,
    chatId: config.telegramChatId,
  });
  if (!dryRun && !hasTelegramConfig()) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID");
  }

  const features: SymbolFeatures[] = [];
  const tradingDataListingsPath = path.join(dataRoot, "listings.json");
  const tradingDataSymbolsRoot = path.join(dataRoot, "symbols");
  const testerManifestPath = path.join(dataRoot, "manifest.json");
  const testerSymbolsRoot = path.join(dataRoot, "symbols");
  const klines1mListingsCsvPath = path.join(path.resolve(dataRoot, ".."), "listings.csv");

  if (await pathExists(tradingDataListingsPath)) {
    const listings = await loadListings(tradingDataListingsPath);
    const selected = listings
      .sort((a, b) => b.listingTimeMs - a.listingTimeMs)
      .slice(0, symbolsLimit)
      .sort((a, b) => a.listingTimeMs - b.listingTimeMs);

    for (const listing of selected) {
      const candlesPath = path.join(tradingDataSymbolsRoot, listing.symbol, "candles.jsonl");
      try {
        await access(candlesPath);
        const candles = await readFirstCandles(candlesPath);
        const computed = computeFeatures(listing.listingTimeMs, candles);
        if (!computed) continue;
        computed.symbol = listing.symbol;
        features.push(computed);
      } catch {
        // missing or unreadable candles; skip
      }
    }
  } else if (await pathExists(testerManifestPath)) {
    const symbolFiles = (await readdir(testerSymbolsRoot))
      .filter((name) => name.endsWith(".json"))
      .sort();
    const selected = symbolFiles.slice(0, symbolsLimit);

    for (const fileName of selected) {
      const filePath = path.join(testerSymbolsRoot, fileName);
      try {
        const raw = await readFile(filePath, "utf8");
        const parsed = JSON.parse(raw) as {
          symbol?: string;
          onboardTime?: number;
          candles1h?: Array<{
            openTime: number;
            open: number;
            high: number;
            close: number;
            quoteVolume: number;
          }>;
        };
        const symbol = parsed.symbol ?? fileName.replace(/\.json$/, "");
        const onboardTime = Number(parsed.onboardTime ?? 0);
        const candles1h = (parsed.candles1h ?? []).map((row) => ({
          openTime: Number(row.openTime),
          open: parseFloatSafe(row.open),
          high: parseFloatSafe(row.high),
          close: parseFloatSafe(row.close),
          quoteVolume: parseFloatSafe(row.quoteVolume),
        }));
        const computed = computeFeaturesFromTesterHourly(symbol, onboardTime, candles1h);
        if (computed) features.push(computed);
      } catch {
        // unreadable tester file; skip
      }
    }
  } else if (await pathExists(klines1mListingsCsvPath)) {
    const listings = await loadListingsCsv(klines1mListingsCsvPath);
    const selected = listings
      .sort((a, b) => b.listingTimeMs - a.listingTimeMs)
      .slice(0, symbolsLimit)
      .sort((a, b) => a.listingTimeMs - b.listingTimeMs);

    for (const listing of selected) {
      const csvPath = path.join(dataRoot, `${listing.symbol}.csv`);
      try {
        await access(csvPath);
        const candles = await readCsv1mRows(csvPath);
        const computed = computeFeaturesFromKlines1mCsv(listing.symbol, listing.listingTimeMs, candles);
        if (computed) features.push(computed);
      } catch {
        // missing or unreadable klines_1m csv; skip
      }
    }
  } else {
    throw new Error(
      `Unsupported data root: expected trading-data format (listings.json), trading-tester format (manifest.json), or outputs klines_1m format at ${dataRoot}`
    );
  }

  if (features.length === 0) {
    throw new Error("No symbols with readable Binance candle data were found.");
  }
  const contexts: SymbolReplayContext[] = features.map((feature) => ({
    feature,
    outcome: classifyOutcome(feature),
  }));
  const stats = buildTrackingStats(contexts);

  const startMs = Math.min(...features.map((item) => item.listingTimeMs));
  const endMs = Math.max(...features.map((item) => item.listingTimeMs + 14 * ONE_DAY_MS));
  const step = cycles <= 1 ? 0 : Math.floor((endMs - startMs) / (cycles - 1));

  let messagesSent = 0;
  const sendWithThrottle = async (text: string): Promise<void> => {
    const id = await bot.sendMessage(text);
    if (id !== null) messagesSent += 1;
    if (sendDelayMs > 0) await sleep(sendDelayMs);
  };
  if (!dryRun) {
    await sendWithThrottle(
      [
        "🧪 <b>Binance Timeline Mock Started</b>",
        `Symbols: <b>${features.length}</b>`,
        `Cycles: <b>${cycles}</b>`,
        `Send delay: <b>${sendDelayMs}ms</b>`,
        `Data root: <code>${dataRoot}</code>`,
        "",
        "📊 <b>Tracker Summary</b>",
        `Passed WATCHING: <b>${stats.passedWatching}</b>`,
        `Passed LEG1: <b>${stats.passedLeg1}</b>`,
        `Passed LEG2: <b>${stats.passedLeg2}</b>`,
        `Passed S7: <b>${stats.passedS7}</b>`,
        `Closed winners: <b>${stats.closedWinners}</b>`,
        `Died at WATCHING: <b>${stats.diedWatching}</b>`,
        `Died at LEG1: <b>${stats.diedLeg1}</b>`,
        `Died at LEG2: <b>${stats.diedLeg2}</b>`,
        `Died at S7: <b>${stats.diedS7}</b>`,
      ].join("\n")
    );
  }

  for (let i = 0; i < cycles; i += 1) {
    const timelineMs = startMs + step * i;
    const states = contexts
      .map((context) => toTrackingState(context, timelineMs))
      .filter((row): row is ActiveTrackedSetup => row !== null);

    const message = [
      `⏱️ <b>Timeline ${i + 1}/${cycles}</b>`,
      `Time (PT): ${formatPacificDateTime(timelineMs)}`,
      "",
      formatWatchingFlowMessage(
        states.map((state) => ({
          symbol: state.symbol,
          phase: state.phase,
          nextAlert: resolveWatchingCheckpointLabel(state, timelineMs),
        }))
      ),
    ].join("\n");

    if (!dryRun) {
      await sendWithThrottle(message);
    }
  }

  logger.info("Binance timeline mock completed", {
    dryRun,
    symbolsUsed: features.length,
    cycles,
    messagesSent,
    stats,
  });

  if (!dryRun) {
    await sendWithThrottle(
      `✅ <b>Binance Timeline Mock Completed</b>\nSymbols: <b>${features.length}</b>\nCycles: <b>${cycles}</b>`
    );
  }
}

void main().catch((error) => {
  logger.error("Binance timeline mock failed", error);
  process.exitCode = 1;
});
