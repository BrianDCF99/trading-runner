import {
  getKlines,
  getLongShortRatio,
  getOpenInterest,
  getOrderbook,
  type InstrumentInfo,
  type KlineRecord,
  type TickerData,
} from "../exchanges/bybitClient.js";

export type FundingPhase = "WATCHING" | "NORMALIZED" | "DELAY_COMPLETE" | "READY" | "SKIPPED";
export type ListingStrategy = "RED4H_HIVOL" | "S7_PUMPDUMP";
export type ListingPhase =
  | "WATCHING"
  | "READY_LEG1"
  | "HOLDING_LEG1"
  | "READY_LEG2"
  | "HOLDING_LEG1_LEG2"
  | "READY_S7"
  | "READY_CLOSE"
  | "HOLDING_S7"
  | "SKIPPED";

export interface FundingSetup {
  symbol: string;
  direction: "SHORT";
  phase: FundingPhase;
  fundingRate: number;
  fundingRatePct: string;
  fundingInterval: number;
  peakFundingRate: number;
  extremeDetectedAt: number;
  normalizedAt: number | null;
  normalizedPrice: number | null;
  delayEndTime: number | null;
  hoursUntilEntry: number;
  price: number;
  priceConfirmed: boolean;
  change24h: number;
  oiChange: number;
  volumeSpike: number;
  spread: number;
  score: number;
  requirements: { label: string; met: boolean }[];
  leverage: number;
  notional: number;
  margin: number;
  holdHours: number;
  tpPct: number;
}

export interface ListingSetup {
  symbol: string;
  direction: "SHORT";
  strategy: ListingStrategy;
  phase: ListingPhase;
  disqualificationReason: string | null;
  launchTime: number;
  hoursSinceListing: number;
  entryHour: number;
  entryWindowEnd: number;
  holdHours: number;
  exitHoursFromListing: number;
  hoursUntilEntry: number;
  listingPrice: number;
  currentPrice: number;
  turnover1h: number;
  ret4h: number | null;
  ret8h: number | null;
  maxPump4h: number | null;
  maxPump8h: number | null;
  ls4h: number | null;
  score: number;
  requirements: { label: string; met: boolean }[];
  leverage: number;
  notional: number;
  margin: number;
  addNotional: number | null;
  addMargin: number | null;
}

interface FundingTracker {
  phase: FundingPhase;
  peakRate: number;
  extremeDetectedAt: number;
  normalizedAt: number | null;
  normalizedPrice: number | null;
}

type ListingPositionMode = "NONE" | "SIGNAL1_LEG1_OPEN" | "SIGNAL1_LEG2_OPEN" | "SIGNAL2_OPEN" | "CLOSED";

interface ListingPositionState {
  mode: ListingPositionMode;
  leg1EnteredAt: number | null;
  leg2EnteredAt: number | null;
  signal2EnteredAt: number | null;
  closedAt: number | null;
  ls4h?: number | null;
}

interface HourlyCandle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
}

const fundingTrackers: Record<string, FundingTracker> = {};
const listingPositions: Record<string, ListingPositionState> = {};

const FUNDING_EXTREME_THRESHOLD = -0.005;
const FUNDING_DELAY_HOURS = 8;
const FUNDING_DELAY_MS = FUNDING_DELAY_HOURS * 60 * 60 * 1000;
const SHORT_HOLD_HOURS = 30;
const SHORT_LEVERAGE = 7;
const SHORT_NOTIONAL = 21000;
const SHORT_MARGIN = 3000;
const SHORT_TP_PCT = 25;

const NEW_LISTING_WATCH_WINDOW_MS = 21 * 24 * 60 * 60 * 1000;
const NEW_LISTING_MAX_HOLD_HOURS = 14 * 24;
const NEW_LISTING_MAX_HOLD_MS = NEW_LISTING_MAX_HOLD_HOURS * 60 * 60 * 1000;
const NEW_LISTING_TURNOVER_MIN = 1_000_000;
const NEW_LISTING_SIGNAL2_PUMP_THRESHOLD = 0.15;
const NEW_LISTING_AVOID_RET4H_THRESHOLD = 0.10;
const NEW_LISTING_AVOID_MAX_PUMP_THRESHOLD = 0.50;
const NEW_LISTING_SIGNAL1_NOTIONAL = 5000;
const NEW_LISTING_SIGNAL1_MARGIN = 2500;
const NEW_LISTING_SIGNAL1_ADD_NOTIONAL = 7000;
const NEW_LISTING_SIGNAL1_ADD_MARGIN = 3500;
const NEW_LISTING_SIGNAL2_NOTIONAL = 12000;
const NEW_LISTING_SIGNAL2_MARGIN = 6000;
const NEW_LISTING_LEVERAGE = 2;
const NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES = 10;

let lastRequestTime = 0;
const MIN_REQUEST_GAP_MS = 60;

function parseNumber(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseEpochMs(value: string | number | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? 0), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return parsed < 1_000_000_000_000 ? parsed * 1000 : parsed;
}

function pct(base: number, current: number): number | null {
  if (base <= 0) return null;
  return (current - base) / base;
}

function toHourlyKlinesAscending(rows: KlineRecord[]): HourlyCandle[] {
  return rows
    .map((k) => ({
      ts: parseEpochMs(k.startTime),
      open: parseNumber(k.openPrice),
      high: parseNumber(k.highPrice),
      low: parseNumber(k.lowPrice),
      close: parseNumber(k.closePrice),
      volume: parseNumber(k.volume),
      turnover: parseNumber(k.turnover),
    }))
    .filter((row) => row.ts > 0)
    .sort((a, b) => a.ts - b.ts);
}

function closeByHour(candles: HourlyCandle[], launchMs: number, hour: number): number | null {
  const boundary = launchMs + hour * 60 * 60 * 1000;
  const eligible = candles.filter((c) => c.ts < boundary);
  if (eligible.length === 0) return null;
  return eligible[eligible.length - 1].close;
}

function maxHighByHour(candles: HourlyCandle[], launchMs: number, hour: number): number | null {
  const boundary = launchMs + hour * 60 * 60 * 1000;
  let value: number | null = null;
  for (const c of candles) {
    if (c.ts >= boundary) continue;
    value = value === null ? c.high : Math.max(value, c.high);
  }
  return value;
}

function getOrCreateListingPosition(symbol: string): ListingPositionState {
  if (!listingPositions[symbol]) {
    listingPositions[symbol] = {
      mode: "NONE",
      leg1EnteredAt: null,
      leg2EnteredAt: null,
      signal2EnteredAt: null,
      closedAt: null,
      ls4h: null,
    };
  }
  return listingPositions[symbol];
}

function isShortsHeavyAndPriceRising(ls4h: number | null, ret4h: number | null): boolean {
  if (ls4h === null || ret4h === null) return false;
  return ls4h < 0.8 && ret4h > 0;
}

function getEntryTime(position: ListingPositionState): number | null {
  if (position.mode === "SIGNAL1_LEG1_OPEN" || position.mode === "SIGNAL1_LEG2_OPEN") {
    return position.leg1EnteredAt;
  }
  if (position.mode === "SIGNAL2_OPEN") {
    return position.signal2EnteredAt;
  }
  return null;
}

function isWithinCheckpointWindow(hoursSince: number, checkpointHour: number): boolean {
  const toleranceHours = NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES / 60;
  return hoursSince >= checkpointHour - toleranceHours && hoursSince <= checkpointHour + toleranceHours;
}

function formatPercent(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return `${(value * 100).toFixed(digits)}%`;
}

function formatUsd(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  })}`;
}

function describeCheckpointWindow(checkpointHour: number): string {
  const toleranceHours = NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES / 60;
  const start = checkpointHour - toleranceHours;
  const end = checkpointHour + toleranceHours;
  return `around ${checkpointHour}h (${start.toFixed(2)}h-${end.toFixed(2)}h, +/- ${NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES}m)`;
}

async function rateLimitedFetch<T>(fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const wait = MIN_REQUEST_GAP_MS - (now - lastRequestTime);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestTime = Date.now();
  return fn();
}

async function getLongShortRatioAt4h(symbol: string, launchMs: number): Promise<number | null> {
  try {
    const rows = await rateLimitedFetch(() => getLongShortRatio(symbol, "1h", 50));
    if (rows.length === 0) return null;

    const target = launchMs + 4 * 60 * 60 * 1000;
    let bestTs = 0;
    let bestRatio: number | null = null;

    for (const row of rows) {
      const ts = parseEpochMs(row.timestamp);
      if (ts <= 0 || ts > target) continue;

      const buy = parseNumber(row.buyRatio);
      const sell = parseNumber(row.sellRatio);
      if (sell <= 0) continue;

      if (ts >= bestTs) {
        bestTs = ts;
        bestRatio = buy / sell;
      }
    }

    return bestRatio;
  } catch {
    return null;
  }
}

export async function screenFundingShorts(tickers: TickerData[], instruments: InstrumentInfo[]): Promise<FundingSetup[]> {
  const now = Date.now();
  const intervalMap: Record<string, number> = {};
  for (const inst of instruments) intervalMap[inst.symbol] = inst.fundingInterval || 480;

  const setups: FundingSetup[] = [];
  const candidates = tickers.filter((t) => Number.parseFloat(t.fundingRate) <= -0.001);

  for (const t of candidates) {
    const rate = Number.parseFloat(t.fundingRate);
    const fundingInterval = intervalMap[t.symbol] || 480;
    const price = Number.parseFloat(t.lastPrice);
    const change24h = Number.parseFloat(t.price24hPcnt) * 100;

    let tracker = fundingTrackers[t.symbol];
    if (!tracker) {
      tracker = {
        phase: "WATCHING",
        peakRate: 0,
        extremeDetectedAt: 0,
        normalizedAt: null,
        normalizedPrice: null,
      };
      fundingTrackers[t.symbol] = tracker;
    }

    if (rate <= FUNDING_EXTREME_THRESHOLD) {
      if (tracker.phase === "WATCHING" || tracker.extremeDetectedAt === 0) {
        tracker.extremeDetectedAt = now;
      }
      tracker.phase = "WATCHING";
      tracker.peakRate = Math.min(tracker.peakRate, rate);
      tracker.normalizedAt = null;
      tracker.normalizedPrice = null;
    } else if (tracker.peakRate <= FUNDING_EXTREME_THRESHOLD && tracker.extremeDetectedAt > 0) {
      if (tracker.phase === "WATCHING") {
        tracker.phase = "NORMALIZED";
        tracker.normalizedAt = now;
        tracker.normalizedPrice = price;
      }

      if (tracker.phase === "NORMALIZED" && tracker.normalizedAt && now - tracker.normalizedAt >= FUNDING_DELAY_MS) {
        tracker.phase = "DELAY_COMPLETE";
      }

      if (tracker.phase === "DELAY_COMPLETE" && tracker.normalizedPrice !== null && price < tracker.normalizedPrice) {
        tracker.phase = "READY";
      }
    } else {
      if (tracker.extremeDetectedAt > 0 && now - tracker.extremeDetectedAt > 72 * 60 * 60 * 1000) {
        fundingTrackers[t.symbol] = {
          phase: "WATCHING",
          peakRate: 0,
          extremeDetectedAt: 0,
          normalizedAt: null,
          normalizedPrice: null,
        };
      }
      continue;
    }

    let hoursUntilEntry = 0;
    if (tracker.phase === "WATCHING") {
      hoursUntilEntry = FUNDING_DELAY_HOURS + 1;
    } else if (tracker.phase === "NORMALIZED" && tracker.normalizedAt) {
      hoursUntilEntry = Math.max(0, (FUNDING_DELAY_MS - (now - tracker.normalizedAt)) / (60 * 60 * 1000));
    }

    let oiChange = 0;
    let volumeSpike = 1;
    let spread = 0;

    if (tracker.phase !== "WATCHING") {
      try {
        const oiData = await rateLimitedFetch(() => getOpenInterest(t.symbol, "1h", 25));
        if (oiData.length >= 2) {
          const latest = Number.parseFloat(oiData[0].openInterest);
          const oldest = Number.parseFloat(oiData[oiData.length - 1].openInterest);
          if (oldest > 0) oiChange = ((latest - oldest) / oldest) * 100;
        }
      } catch {
        // optional metric
      }

      try {
        const klines = await rateLimitedFetch(() => getKlines(t.symbol, "60", 25));
        if (klines.length >= 2) {
          const currentVolume = Number.parseFloat(klines[0].volume);
          const avgVolume =
            klines.slice(1).reduce((sum, k) => sum + Number.parseFloat(k.volume), 0) /
            (klines.length - 1);
          if (avgVolume > 0) volumeSpike = currentVolume / avgVolume;
        }
      } catch {
        // optional metric
      }

      try {
        const book = await rateLimitedFetch(() => getOrderbook(t.symbol, 1));
        if (book.b.length > 0 && book.a.length > 0) {
          const bid = Number.parseFloat(book.b[0][0]);
          const ask = Number.parseFloat(book.a[0][0]);
          if (ask > 0) spread = ((ask - bid) / ask) * 100;
        }
      } catch {
        // optional metric
      }
    }

    const priceConfirmed = tracker.normalizedPrice !== null ? price < tracker.normalizedPrice : false;

    const requirements = [
      {
        label: `Funding hit <= -0.5% (peak ${(tracker.peakRate * 100).toFixed(2)}%)`,
        met: tracker.peakRate <= FUNDING_EXTREME_THRESHOLD,
      },
      {
        label: `Funding normalized (${(rate * 100).toFixed(2)}%)`,
        met: tracker.phase !== "WATCHING",
      },
      {
        label: `8h delay${tracker.normalizedAt ? ` (${((now - tracker.normalizedAt) / 3600000).toFixed(1)}h)` : ""}`,
        met: tracker.phase === "DELAY_COMPLETE" || tracker.phase === "READY",
      },
      {
        label: `Price below normalized${tracker.normalizedPrice ? ` ($${tracker.normalizedPrice.toFixed(4)})` : ""}`,
        met: priceConfirmed,
      },
    ];

    const score = Math.round((requirements.filter((r) => r.met).length / requirements.length) * 100);

    setups.push({
      symbol: t.symbol,
      direction: "SHORT",
      phase: tracker.phase,
      fundingRate: rate,
      fundingRatePct: `${(rate * 100).toFixed(2)}%`,
      fundingInterval,
      peakFundingRate: tracker.peakRate,
      extremeDetectedAt: tracker.extremeDetectedAt,
      normalizedAt: tracker.normalizedAt,
      normalizedPrice: tracker.normalizedPrice,
      delayEndTime: tracker.normalizedAt ? tracker.normalizedAt + FUNDING_DELAY_MS : null,
      hoursUntilEntry,
      price,
      priceConfirmed,
      change24h,
      oiChange,
      volumeSpike,
      spread,
      score,
      requirements,
      leverage: SHORT_LEVERAGE,
      notional: SHORT_NOTIONAL,
      margin: SHORT_MARGIN,
      holdHours: SHORT_HOLD_HOURS,
      tpPct: SHORT_TP_PCT,
    });
  }

  const phaseOrder: Record<FundingPhase, number> = {
    READY: 0,
    DELAY_COMPLETE: 1,
    NORMALIZED: 2,
    WATCHING: 3,
    SKIPPED: 4,
  };

  setups.sort((a, b) => {
    const pa = phaseOrder[a.phase] ?? 99;
    const pb = phaseOrder[b.phase] ?? 99;
    if (pa !== pb) return pa - pb;
    return b.score - a.score;
  });

  return setups;
}

function buildListingSetup(input: {
  symbol: string;
  strategy: ListingStrategy;
  phase: ListingPhase;
  disqualificationReason?: string | null;
  launchTime: number;
  hoursSinceListing: number;
  entryHour: number;
  entryWindowEnd: number;
  holdHours: number;
  hoursUntilEntry: number;
  listingPrice: number;
  currentPrice: number;
  turnover1h: number;
  ret4h: number | null;
  ret8h: number | null;
  maxPump4h: number | null;
  maxPump8h: number | null;
  ls4h: number | null;
  score: number;
  requirements: { label: string; met: boolean }[];
  notional: number;
  margin: number;
  addNotional: number | null;
  addMargin: number | null;
}): ListingSetup {
  return {
    symbol: input.symbol,
    direction: "SHORT",
    strategy: input.strategy,
    phase: input.phase,
    disqualificationReason: input.disqualificationReason ?? null,
    launchTime: input.launchTime,
    hoursSinceListing: input.hoursSinceListing,
    entryHour: input.entryHour,
    entryWindowEnd: input.entryWindowEnd,
    holdHours: input.holdHours,
    exitHoursFromListing: input.entryHour + input.holdHours,
    hoursUntilEntry: input.hoursUntilEntry,
    listingPrice: input.listingPrice,
    currentPrice: input.currentPrice,
    turnover1h: input.turnover1h,
    ret4h: input.ret4h,
    ret8h: input.ret8h,
    maxPump4h: input.maxPump4h,
    maxPump8h: input.maxPump8h,
    ls4h: input.ls4h,
    score: input.score,
    requirements: input.requirements,
    leverage: NEW_LISTING_LEVERAGE,
    notional: input.notional,
    margin: input.margin,
    addNotional: input.addNotional,
    addMargin: input.addMargin,
  };
}

export async function screenNewListings(tickers: TickerData[], instruments: InstrumentInfo[]): Promise<ListingSetup[]> {
  const now = Date.now();
  const tickerMap: Record<string, TickerData> = {};
  for (const t of tickers) tickerMap[t.symbol] = t;

  const candidates = instruments.filter((inst) => {
    const launch = Number(inst.launchTime);
    if (!Number.isFinite(launch) || launch <= 0) return false;
    if (inst.status !== "Trading") return false;
    if (!tickerMap[inst.symbol]) return false;
    return now - launch <= NEW_LISTING_WATCH_WINDOW_MS;
  });

  const setups: ListingSetup[] = [];

  for (const inst of candidates) {
    const symbol = inst.symbol;
    const launch = Number(inst.launchTime);
    const ticker = tickerMap[symbol];
    const currentPrice = parseNumber(ticker.lastPrice);
    const hoursSince = (now - launch) / 3_600_000;
    const defaultStrategy: ListingStrategy = hoursSince < 8 ? "RED4H_HIVOL" : "S7_PUMPDUMP";
    const defaultEntryHour = defaultStrategy === "RED4H_HIVOL" ? 4 : 8;
    const defaultEntryWindowEnd = defaultStrategy === "RED4H_HIVOL" ? 8 : 12;
    const hadPersistedPosition = Boolean(listingPositions[symbol]);
    const position: ListingPositionState = hadPersistedPosition
      ? listingPositions[symbol]
      : {
          mode: "NONE",
          leg1EnteredAt: null,
          leg2EnteredAt: null,
          signal2EnteredAt: null,
          closedAt: null,
          ls4h: null,
        };

    const first8hRaw = await rateLimitedFetch(() => getKlines(symbol, "60", 12, launch, launch + 8 * 60 * 60 * 1000));
    const first8h = toHourlyKlinesAscending(first8hRaw);
    if (first8h.length === 0) {
      if (hoursSince < 12) {
        setups.push(
          buildListingSetup({
            symbol,
            strategy: defaultStrategy,
            phase: "SKIPPED",
            disqualificationReason:
              "Missing initial listing candles: Bybit returned no 1h candles for the first 8h listing window yet.",
            launchTime: launch,
            hoursSinceListing: hoursSince,
            entryHour: defaultEntryHour,
            entryWindowEnd: defaultEntryWindowEnd,
            holdHours: NEW_LISTING_MAX_HOLD_HOURS,
            hoursUntilEntry: 0,
            listingPrice: currentPrice,
            currentPrice,
            turnover1h: 0,
            ret4h: null,
            ret8h: null,
            maxPump4h: null,
            maxPump8h: null,
            ls4h: null,
            score: 0,
            requirements: [
              { label: "Initial 1h/8h listing candles available", met: false },
            ],
            notional: defaultStrategy === "RED4H_HIVOL" ? NEW_LISTING_SIGNAL1_NOTIONAL : NEW_LISTING_SIGNAL2_NOTIONAL,
            margin: defaultStrategy === "RED4H_HIVOL" ? NEW_LISTING_SIGNAL1_MARGIN : NEW_LISTING_SIGNAL2_MARGIN,
            addNotional: defaultStrategy === "RED4H_HIVOL" ? NEW_LISTING_SIGNAL1_ADD_NOTIONAL : null,
            addMargin: defaultStrategy === "RED4H_HIVOL" ? NEW_LISTING_SIGNAL1_ADD_MARGIN : null,
          })
        );
      }
      continue;
    }

    const listingPrice = first8h[0].open;
    const turnover1h = first8h[0].turnover;
    const close4h = closeByHour(first8h, launch, 4);
    const close8h = closeByHour(first8h, launch, 8);
    const ret4h = close4h !== null ? pct(listingPrice, close4h) : null;
    const ret8h = close8h !== null ? pct(listingPrice, close8h) : null;
    const maxHigh4h = maxHighByHour(first8h, launch, 4);
    const maxHigh8h = maxHighByHour(first8h, launch, 8);
    const maxPump4h = maxHigh4h !== null ? pct(listingPrice, maxHigh4h) : null;
    const maxPump8h = maxHigh8h !== null ? pct(listingPrice, maxHigh8h) : null;
    const checkpointPrice4h = close4h ?? currentPrice;
    const checkpointPrice8h = close8h ?? currentPrice;
    const turnoverMet = turnover1h >= NEW_LISTING_TURNOVER_MIN;

    const entryTime = getEntryTime(position);
    if (entryTime !== null && now - entryTime >= NEW_LISTING_MAX_HOLD_MS) {
      const closingStrategy: ListingStrategy = position.mode === "SIGNAL2_OPEN" ? "S7_PUMPDUMP" : "RED4H_HIVOL";
      const entryHour = closingStrategy === "S7_PUMPDUMP" ? 8 : 4;
      const entryWindowEnd = closingStrategy === "S7_PUMPDUMP" ? 12 : 8;
      const closeNotional =
        position.mode === "SIGNAL1_LEG2_OPEN"
          ? NEW_LISTING_SIGNAL1_NOTIONAL + NEW_LISTING_SIGNAL1_ADD_NOTIONAL
          : position.mode === "SIGNAL2_OPEN"
            ? NEW_LISTING_SIGNAL2_NOTIONAL
            : NEW_LISTING_SIGNAL1_NOTIONAL;
      const closeMargin =
        position.mode === "SIGNAL1_LEG2_OPEN"
          ? NEW_LISTING_SIGNAL1_MARGIN + NEW_LISTING_SIGNAL1_ADD_MARGIN
          : position.mode === "SIGNAL2_OPEN"
            ? NEW_LISTING_SIGNAL2_MARGIN
            : NEW_LISTING_SIGNAL1_MARGIN;

      setups.push(
        buildListingSetup({
          symbol,
          strategy: closingStrategy,
          phase: "READY_CLOSE",
          launchTime: launch,
          hoursSinceListing: hoursSince,
          entryHour,
          entryWindowEnd,
          holdHours: NEW_LISTING_MAX_HOLD_HOURS,
          hoursUntilEntry: 0,
          listingPrice,
          currentPrice,
          turnover1h,
          ret4h,
          ret8h,
          maxPump4h,
          maxPump8h,
          ls4h: position.ls4h ?? null,
          score: 100,
          requirements: [
            { label: "Position is open", met: true },
            { label: "14-day max hold reached", met: true },
          ],
          notional: closeNotional,
          margin: closeMargin,
          addNotional: null,
          addMargin: null,
        })
      );
      position.mode = "CLOSED";
      position.closedAt = now;
      listingPositions[symbol] = position;
      continue;
    }

    if (position.mode === "CLOSED") {
      continue;
    }

    if (position.mode === "SIGNAL1_LEG1_OPEN") {
      const inLeg2CheckpointWindow = isWithinCheckpointWindow(hoursSince, 8);
      const shouldAddLeg2 = inLeg2CheckpointWindow && ret8h !== null && ret8h < -0.10;

      if (shouldAddLeg2) {
        position.mode = "SIGNAL1_LEG2_OPEN";
        position.leg2EnteredAt = now;
        listingPositions[symbol] = position;
        setups.push(
          buildListingSetup({
            symbol,
            strategy: "RED4H_HIVOL",
            phase: "READY_LEG2",
            launchTime: launch,
            hoursSinceListing: hoursSince,
            entryHour: 8,
            entryWindowEnd: 12,
            holdHours: NEW_LISTING_MAX_HOLD_HOURS,
            hoursUntilEntry: 0,
            listingPrice,
            currentPrice: checkpointPrice8h,
            turnover1h,
            ret4h,
            ret8h,
            maxPump4h,
            maxPump8h,
            ls4h: position.ls4h ?? null,
            score: 100,
            requirements: [
              { label: "Signal 1 leg 1 already open", met: true },
              { label: `In 8h checkpoint (+/- ${NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES}m)`, met: true },
              { label: "ret_8h < -10%", met: true },
            ],
            notional: NEW_LISTING_SIGNAL1_ADD_NOTIONAL,
            margin: NEW_LISTING_SIGNAL1_ADD_MARGIN,
            addNotional: null,
            addMargin: null,
          })
        );
      } else {
        setups.push(
          buildListingSetup({
            symbol,
            strategy: "RED4H_HIVOL",
            phase: "HOLDING_LEG1",
            launchTime: launch,
            hoursSinceListing: hoursSince,
            entryHour: 4,
            entryWindowEnd: 8,
            holdHours: NEW_LISTING_MAX_HOLD_HOURS,
            hoursUntilEntry: 0,
            listingPrice,
            currentPrice,
            turnover1h,
            ret4h,
            ret8h,
            maxPump4h,
            maxPump8h,
            ls4h: position.ls4h ?? null,
            score: 78,
            requirements: [
              { label: "Signal 1 leg 1 open", met: true },
              { label: `In 8h checkpoint (+/- ${NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES}m)`, met: inLeg2CheckpointWindow },
              { label: "ret_8h < -10% add condition", met: Boolean(ret8h !== null && ret8h < -0.10) },
            ],
            notional: NEW_LISTING_SIGNAL1_NOTIONAL,
            margin: NEW_LISTING_SIGNAL1_MARGIN,
            addNotional: NEW_LISTING_SIGNAL1_ADD_NOTIONAL,
            addMargin: NEW_LISTING_SIGNAL1_ADD_MARGIN,
          })
        );
      }
      continue;
    }

    if (position.mode === "SIGNAL1_LEG2_OPEN") {
      setups.push(
        buildListingSetup({
          symbol,
          strategy: "RED4H_HIVOL",
          phase: "HOLDING_LEG1_LEG2",
          launchTime: launch,
          hoursSinceListing: hoursSince,
          entryHour: 4,
          entryWindowEnd: 8,
          holdHours: NEW_LISTING_MAX_HOLD_HOURS,
          hoursUntilEntry: 0,
          listingPrice,
          currentPrice,
          turnover1h,
          ret4h,
          ret8h,
          maxPump4h,
          maxPump8h,
          ls4h: position.ls4h ?? null,
          score: 82,
          requirements: [
            { label: "Signal 1 leg 1 open", met: true },
            { label: "Signal 1 leg 2 open", met: true },
          ],
          notional: NEW_LISTING_SIGNAL1_NOTIONAL + NEW_LISTING_SIGNAL1_ADD_NOTIONAL,
          margin: NEW_LISTING_SIGNAL1_MARGIN + NEW_LISTING_SIGNAL1_ADD_MARGIN,
          addNotional: null,
          addMargin: null,
        })
      );
      continue;
    }

    if (position.mode === "SIGNAL2_OPEN") {
      setups.push(
        buildListingSetup({
          symbol,
          strategy: "S7_PUMPDUMP",
          phase: "HOLDING_S7",
          launchTime: launch,
          hoursSinceListing: hoursSince,
          entryHour: 8,
          entryWindowEnd: 12,
          holdHours: NEW_LISTING_MAX_HOLD_HOURS,
          hoursUntilEntry: 0,
          listingPrice,
          currentPrice,
          turnover1h,
          ret4h,
          ret8h,
          maxPump4h,
          maxPump8h,
          ls4h: position.ls4h ?? null,
          score: 80,
          requirements: [
            { label: "Signal 2 position open", met: true },
          ],
          notional: NEW_LISTING_SIGNAL2_NOTIONAL,
          margin: NEW_LISTING_SIGNAL2_MARGIN,
          addNotional: null,
          addMargin: null,
        })
      );
      continue;
    }

    if (hoursSince < 4) {
      setups.push(
        buildListingSetup({
          symbol,
          strategy: "RED4H_HIVOL",
          phase: "WATCHING",
          launchTime: launch,
          hoursSinceListing: hoursSince,
          entryHour: 4,
          entryWindowEnd: 8,
          holdHours: NEW_LISTING_MAX_HOLD_HOURS,
          hoursUntilEntry: Math.max(0, 4 - hoursSince),
          listingPrice,
          currentPrice,
          turnover1h,
          ret4h,
          ret8h,
          maxPump4h,
          maxPump8h,
          ls4h: null,
          score: 25,
          requirements: [
            { label: "First 1h turnover recorded", met: turnover1h > 0 },
            { label: "Turnover_1h > $1M (LEGS only)", met: turnoverMet },
            { label: "Reached 4h checkpoint", met: false },
          ],
          notional: NEW_LISTING_SIGNAL1_NOTIONAL,
          margin: NEW_LISTING_SIGNAL1_MARGIN,
          addNotional: NEW_LISTING_SIGNAL1_ADD_NOTIONAL,
          addMargin: NEW_LISTING_SIGNAL1_ADD_MARGIN,
        })
      );
      continue;
    }

    if (hoursSince >= 4 && hoursSince < 8) {
      let ls4h = position.ls4h ?? null;
      if (ret4h !== null && ret4h > 0 && position.ls4h === null) {
        ls4h = await getLongShortRatioAt4h(symbol, launch);
        position.ls4h = ls4h;
        listingPositions[symbol] = position;
      }

      const avoidRet4h = ret4h !== null && ret4h > NEW_LISTING_AVOID_RET4H_THRESHOLD;
      const avoidPump = maxPump4h !== null && maxPump4h > NEW_LISTING_AVOID_MAX_PUMP_THRESHOLD;
      const avoidCrowded = isShortsHeavyAndPriceRising(ls4h, ret4h);
      const avoid = avoidRet4h || avoidPump || avoidCrowded;
      const inLeg1CheckpointWindow = isWithinCheckpointWindow(hoursSince, 4);

      const signal1 = ret4h !== null && ret4h < 0 && turnoverMet && !avoid && inLeg1CheckpointWindow;
      if (signal1) {
        position.mode = "SIGNAL1_LEG1_OPEN";
        position.leg1EnteredAt = now;
        position.closedAt = null;
        listingPositions[symbol] = position;
        setups.push(
          buildListingSetup({
            symbol,
            strategy: "RED4H_HIVOL",
            phase: "READY_LEG1",
            launchTime: launch,
            hoursSinceListing: hoursSince,
            entryHour: 4,
            entryWindowEnd: 8,
            holdHours: NEW_LISTING_MAX_HOLD_HOURS,
            hoursUntilEntry: 0,
            listingPrice,
            currentPrice: checkpointPrice4h,
            turnover1h,
            ret4h,
            ret8h,
            maxPump4h,
            maxPump8h,
            ls4h,
            score: 100,
            requirements: [
              { label: `In 4h checkpoint (+/- ${NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES}m)`, met: true },
              { label: "ret_4h < 0", met: true },
              { label: "turnover_1h > $1M", met: turnoverMet },
              { label: "avoidance filters clear", met: true },
            ],
            notional: NEW_LISTING_SIGNAL1_NOTIONAL,
            margin: NEW_LISTING_SIGNAL1_MARGIN,
            addNotional: NEW_LISTING_SIGNAL1_ADD_NOTIONAL,
            addMargin: NEW_LISTING_SIGNAL1_ADD_MARGIN,
          })
        );
      } else {
        let disqualificationReason = `Signal 1 rejected: unmet conditions (ret_4h=${formatPercent(ret4h)}, max_pump_4h=${formatPercent(maxPump4h)}, ls4h=${ls4h === null ? "n/a" : ls4h.toFixed(3)}, turnover_1h=${formatUsd(turnover1h)}).`;
        if (!inLeg1CheckpointWindow) {
          disqualificationReason = `Signal 1 rejected: outside 4h checkpoint window. Current age ${hoursSince.toFixed(2)}h, required ${describeCheckpointWindow(4)}.`;
        } else if (!turnoverMet) {
          disqualificationReason = `Signal 1 rejected: turnover_1h ${formatUsd(turnover1h)} is below minimum ${formatUsd(NEW_LISTING_TURNOVER_MIN)}.`;
        } else if (ret4h === null || ret4h >= 0) {
          disqualificationReason = `Signal 1 rejected: ret_4h must be negative, current ret_4h=${formatPercent(ret4h)}.`;
        } else if (avoidRet4h) {
          disqualificationReason = `Signal 1 rejected by avoidance filter: ret_4h ${formatPercent(ret4h)} is above avoidance threshold ${formatPercent(NEW_LISTING_AVOID_RET4H_THRESHOLD)}.`;
        } else if (avoidPump) {
          disqualificationReason = `Signal 1 rejected by avoidance filter: max_pump_4h ${formatPercent(maxPump4h)} exceeds limit ${formatPercent(NEW_LISTING_AVOID_MAX_PUMP_THRESHOLD)}.`;
        } else if (avoidCrowded) {
          disqualificationReason = `Signal 1 rejected by crowded-shorts filter: ls4h=${ls4h === null ? "n/a" : ls4h.toFixed(3)} and ret_4h=${formatPercent(ret4h)} indicate squeeze risk.`;
        }

        setups.push(
          buildListingSetup({
            symbol,
            strategy: "S7_PUMPDUMP",
            phase: "WATCHING",
            disqualificationReason,
            launchTime: launch,
            hoursSinceListing: hoursSince,
            entryHour: 8,
            entryWindowEnd: 12,
            holdHours: NEW_LISTING_MAX_HOLD_HOURS,
            hoursUntilEntry: Math.max(0, 8 - hoursSince),
            listingPrice,
            currentPrice,
            turnover1h,
            ret4h,
            ret8h,
            maxPump4h,
            maxPump8h,
            ls4h,
            score: 30,
            requirements: [
              { label: "LEGS branch not active", met: false },
              { label: "Waiting for 8h S7 checkpoint", met: true },
              { label: "max_pump_4h > 15% (S7)", met: Boolean(maxPump4h !== null && maxPump4h > NEW_LISTING_SIGNAL2_PUMP_THRESHOLD) },
            ],
            notional: NEW_LISTING_SIGNAL2_NOTIONAL,
            margin: NEW_LISTING_SIGNAL2_MARGIN,
            addNotional: null,
            addMargin: null,
          })
        );
      }
      continue;
    }

    if (hoursSince >= 8 && hoursSince < 12) {
      let ls4h = position.ls4h ?? null;
      if (ret4h !== null && ret4h > 0 && position.ls4h === null) {
        ls4h = await getLongShortRatioAt4h(symbol, launch);
        position.ls4h = ls4h;
        listingPositions[symbol] = position;
      }

      const avoidRet4h = ret4h !== null && ret4h > NEW_LISTING_AVOID_RET4H_THRESHOLD;
      const avoidPump = maxPump8h !== null && maxPump8h > NEW_LISTING_AVOID_MAX_PUMP_THRESHOLD;
      const avoidCrowded = isShortsHeavyAndPriceRising(ls4h, ret4h);
      const avoid = avoidRet4h || avoidPump || avoidCrowded;
      const inS7CheckpointWindow = isWithinCheckpointWindow(hoursSince, 8);

      const s7 =
        inS7CheckpointWindow &&
        maxPump4h !== null &&
        maxPump4h > NEW_LISTING_SIGNAL2_PUMP_THRESHOLD &&
        ret8h !== null &&
        ret8h < 0 &&
        !avoid;
      if (s7) {
        position.mode = "SIGNAL2_OPEN";
        position.signal2EnteredAt = now;
        position.closedAt = null;
        listingPositions[symbol] = position;
        setups.push(
          buildListingSetup({
            symbol,
            strategy: "S7_PUMPDUMP",
            phase: "READY_S7",
            launchTime: launch,
            hoursSinceListing: hoursSince,
            entryHour: 8,
            entryWindowEnd: 12,
            holdHours: NEW_LISTING_MAX_HOLD_HOURS,
            hoursUntilEntry: 0,
            listingPrice,
            currentPrice: checkpointPrice8h,
            turnover1h,
            ret4h,
            ret8h,
            maxPump4h,
            maxPump8h,
            ls4h,
            score: 100,
            requirements: [
              { label: `In 8h checkpoint (+/- ${NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES}m)`, met: true },
              { label: "max_pump_4h > 15%", met: true },
              { label: "ret_8h < 0", met: true },
              { label: "avoidance filters clear", met: true },
            ],
            notional: NEW_LISTING_SIGNAL2_NOTIONAL,
            margin: NEW_LISTING_SIGNAL2_MARGIN,
            addNotional: null,
            addMargin: null,
          })
        );
      } else {
        let disqualificationReason = `Signal 2 rejected: unmet conditions (max_pump_4h=${formatPercent(maxPump4h)}, ret_8h=${formatPercent(ret8h)}, max_pump_8h=${formatPercent(maxPump8h)}, ls4h=${ls4h === null ? "n/a" : ls4h.toFixed(3)}, turnover_1h=${formatUsd(turnover1h)}).`;
        if (!inS7CheckpointWindow) {
          disqualificationReason = `Signal 2 rejected: outside 8h checkpoint window. Current age ${hoursSince.toFixed(2)}h, required ${describeCheckpointWindow(8)}.`;
        } else if (!(maxPump4h !== null && maxPump4h > NEW_LISTING_SIGNAL2_PUMP_THRESHOLD)) {
          disqualificationReason = `Signal 2 rejected: max_pump_4h ${formatPercent(maxPump4h)} is not above required threshold ${formatPercent(NEW_LISTING_SIGNAL2_PUMP_THRESHOLD)}.`;
        } else if (ret8h === null || ret8h >= 0) {
          disqualificationReason = `Signal 2 rejected: ret_8h must be negative, current ret_8h=${formatPercent(ret8h)}.`;
        } else if (avoidRet4h) {
          disqualificationReason = `Signal 2 rejected by avoidance filter: ret_4h ${formatPercent(ret4h)} is above avoidance threshold ${formatPercent(NEW_LISTING_AVOID_RET4H_THRESHOLD)}.`;
        } else if (avoidPump) {
          disqualificationReason = `Signal 2 rejected by avoidance filter: max_pump_8h ${formatPercent(maxPump8h)} exceeds limit ${formatPercent(NEW_LISTING_AVOID_MAX_PUMP_THRESHOLD)}.`;
        } else if (avoidCrowded) {
          disqualificationReason = `Signal 2 rejected by crowded-shorts filter: ls4h=${ls4h === null ? "n/a" : ls4h.toFixed(3)} and ret_4h=${formatPercent(ret4h)} indicate squeeze risk.`;
        }

        setups.push(
          buildListingSetup({
            symbol,
            strategy: "S7_PUMPDUMP",
            phase: "SKIPPED",
            disqualificationReason,
            launchTime: launch,
            hoursSinceListing: hoursSince,
            entryHour: 8,
            entryWindowEnd: 12,
            holdHours: NEW_LISTING_MAX_HOLD_HOURS,
            hoursUntilEntry: 0,
            listingPrice,
            currentPrice,
            turnover1h,
            ret4h,
            ret8h,
            maxPump4h,
            maxPump8h,
            ls4h,
            score: 40,
            requirements: [
              { label: `In 8h checkpoint (+/- ${NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES}m)`, met: inS7CheckpointWindow },
              { label: "max_pump_4h > 15%", met: Boolean(maxPump4h !== null && maxPump4h > NEW_LISTING_SIGNAL2_PUMP_THRESHOLD) },
              { label: "ret_8h < 0", met: Boolean(ret8h !== null && ret8h < 0) },
              { label: "max_pump_8h <= 50%", met: !avoidPump },
            ],
            notional: NEW_LISTING_SIGNAL2_NOTIONAL,
            margin: NEW_LISTING_SIGNAL2_MARGIN,
            addNotional: null,
            addMargin: null,
          })
        );
      }
    }
  }

  const phaseOrder: Record<ListingPhase, number> = {
    READY_CLOSE: 0,
    READY_LEG2: 1,
    READY_LEG1: 2,
    READY_S7: 3,
    HOLDING_LEG1_LEG2: 4,
    HOLDING_LEG1: 5,
    HOLDING_S7: 6,
    WATCHING: 7,
    SKIPPED: 8,
  };

  setups.sort((a, b) => {
    const pa = phaseOrder[a.phase] ?? 99;
    const pb = phaseOrder[b.phase] ?? 99;
    if (pa !== pb) return pa - pb;
    return b.score - a.score;
  });

  return setups;
}

export function markListingLeg1Filled(symbol: string, filledAt = Date.now()): void {
  const position = getOrCreateListingPosition(symbol);
  position.mode = "SIGNAL1_LEG1_OPEN";
  position.leg1EnteredAt = filledAt;
  position.closedAt = null;
}

export function markListingLeg2Filled(symbol: string, filledAt = Date.now()): void {
  const position = getOrCreateListingPosition(symbol);
  if (position.mode !== "SIGNAL1_LEG1_OPEN") return;
  position.mode = "SIGNAL1_LEG2_OPEN";
  position.leg2EnteredAt = filledAt;
}

export function markListingS7Filled(symbol: string, filledAt = Date.now()): void {
  const position = getOrCreateListingPosition(symbol);
  position.mode = "SIGNAL2_OPEN";
  position.signal2EnteredAt = filledAt;
  position.closedAt = null;
}

export function markListingEntered(symbol: string): void {
  markListingS7Filled(symbol);
}

export function resetStrategyTrackers(): void {
  Object.keys(fundingTrackers).forEach((key) => delete fundingTrackers[key]);
  Object.keys(listingPositions).forEach((key) => delete listingPositions[key]);
}

export function hydrateStrategyTrackers(snapshot: unknown): void {
  resetStrategyTrackers();
  if (!snapshot || typeof snapshot !== "object") return;

  const input = snapshot as {
    fundingTrackers?: Record<string, FundingTracker>;
    listingPositions?: Record<string, ListingPositionState>;
  };

  if (input.fundingTrackers && typeof input.fundingTrackers === "object") {
    for (const [symbol, state] of Object.entries(input.fundingTrackers)) {
      if (!state || typeof state !== "object") continue;
      fundingTrackers[symbol] = {
        phase: (state.phase as FundingPhase) ?? "WATCHING",
        peakRate: parseNumber(state.peakRate),
        extremeDetectedAt: parseNumber(state.extremeDetectedAt),
        normalizedAt: state.normalizedAt === null ? null : parseNumber(state.normalizedAt),
        normalizedPrice: state.normalizedPrice === null ? null : parseNumber(state.normalizedPrice),
      };
    }
  }

  if (input.listingPositions && typeof input.listingPositions === "object") {
    for (const [symbol, state] of Object.entries(input.listingPositions)) {
      if (!state || typeof state !== "object") continue;
      const mode = state.mode;
      if (
        mode !== "NONE" &&
        mode !== "SIGNAL1_LEG1_OPEN" &&
        mode !== "SIGNAL1_LEG2_OPEN" &&
        mode !== "SIGNAL2_OPEN" &&
        mode !== "CLOSED"
      ) {
        continue;
      }

      listingPositions[symbol] = {
        mode,
        leg1EnteredAt: state.leg1EnteredAt === null ? null : parseNumber(state.leg1EnteredAt),
        leg2EnteredAt: state.leg2EnteredAt === null ? null : parseNumber(state.leg2EnteredAt),
        signal2EnteredAt: state.signal2EnteredAt === null ? null : parseNumber(state.signal2EnteredAt),
        closedAt: state.closedAt === null ? null : parseNumber(state.closedAt),
        ls4h: state.ls4h === undefined || state.ls4h === null ? null : parseNumber(state.ls4h),
      };
    }
  }
}

export function getStrategyTrackerSnapshot(): Record<string, unknown> {
  const pruneBefore = Date.now() - NEW_LISTING_WATCH_WINDOW_MS;
  for (const [symbol, state] of Object.entries(listingPositions)) {
    if (state.mode === "NONE") {
      delete listingPositions[symbol];
      continue;
    }
    if (state.mode === "CLOSED" && state.closedAt !== null && state.closedAt < pruneBefore) {
      delete listingPositions[symbol];
    }
  }

  return {
    fundingTrackers,
    listingPositions,
  };
}
