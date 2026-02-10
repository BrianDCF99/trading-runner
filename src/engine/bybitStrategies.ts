import {
  getKlines,
  getLongShortRatio,
  getOpenInterest,
  getOrderbook,
  type InstrumentInfo,
  type TickerData,
} from "../exchanges/bybitClient.js";

export type FundingPhase = "WATCHING" | "NORMALIZED" | "DELAY_COMPLETE" | "READY" | "SKIPPED";
export type ListingStrategy = "LS25_8h" | "RED_12h" | "GREEN_24h";
export type ListingPhase = "WATCHING" | "CHECKING" | "READY" | "MISSED" | "ENTERED";

export interface FundingSignal {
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

export interface ListingSignal {
  symbol: string;
  direction: "SHORT";
  strategy: ListingStrategy;
  phase: ListingPhase;
  launchTime: number;
  hoursSinceListing: number;
  entryHour: number;
  entryWindowEnd: number;
  holdHours: number;
  exitHoursFromListing: number;
  hoursUntilEntry: number;
  lsRatio: number | null;
  oiGrowthPct: number | null;
  firstHourReturn: number | null;
  priceChangeSinceListing: number | null;
  price: number;
  change24h: number;
  score: number;
  requirements: { label: string; met: boolean }[];
  leverage: number;
  margin: number;
  tpPct: number;
}

interface FundingTracker {
  phase: FundingPhase;
  peakRate: number;
  extremeDetectedAt: number;
  normalizedAt: number | null;
  normalizedPrice: number | null;
}

const fundingTrackers: Record<string, FundingTracker> = {};
const enteredListingTokens = new Set<string>();

const FUNDING_EXTREME_THRESHOLD = -0.005;
const DELAY_HOURS = 8;
const DELAY_MS = DELAY_HOURS * 60 * 60 * 1000;
const SHORT_HOLD_HOURS = 30;
const SHORT_LEVERAGE = 7;
const SHORT_NOTIONAL = 21000;
const SHORT_MARGIN = 3000;
const SHORT_TP_PCT = 25;

const LISTING_MARGIN = 2000;
const LISTING_TP_PCT = 45;

let lastRequestTime = 0;
const MIN_REQUEST_GAP_MS = 60;

async function rateLimitedFetch<T>(fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const wait = MIN_REQUEST_GAP_MS - (now - lastRequestTime);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestTime = Date.now();
  return fn();
}

export async function screenFundingShorts(tickers: TickerData[], instruments: InstrumentInfo[]): Promise<FundingSignal[]> {
  const now = Date.now();
  const intervalMap: Record<string, number> = {};
  for (const inst of instruments) intervalMap[inst.symbol] = inst.fundingInterval || 480;

  const signals: FundingSignal[] = [];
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

      if (tracker.phase === "NORMALIZED" && tracker.normalizedAt && now - tracker.normalizedAt >= DELAY_MS) {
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
      hoursUntilEntry = DELAY_HOURS + 1;
    } else if (tracker.phase === "NORMALIZED" && tracker.normalizedAt) {
      hoursUntilEntry = Math.max(0, (DELAY_MS - (now - tracker.normalizedAt)) / (60 * 60 * 1000));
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

    signals.push({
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
      delayEndTime: tracker.normalizedAt ? tracker.normalizedAt + DELAY_MS : null,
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

  signals.sort((a, b) => {
    const pa = phaseOrder[a.phase] ?? 99;
    const pb = phaseOrder[b.phase] ?? 99;
    if (pa !== pb) return pa - pb;
    return b.score - a.score;
  });

  return signals;
}

export async function screenNewListings(tickers: TickerData[], instruments: InstrumentInfo[]): Promise<ListingSignal[]> {
  const now = Date.now();
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;

  const tickerMap: Record<string, TickerData> = {};
  for (const t of tickers) tickerMap[t.symbol] = t;

  const newTokens = instruments.filter((inst) => {
    const launch = Number(inst.launchTime);
    return launch > sevenDaysAgo && inst.status === "Trading" && Boolean(tickerMap[inst.symbol]);
  });

  const signals: ListingSignal[] = [];

  for (const inst of newTokens) {
    if (enteredListingTokens.has(inst.symbol)) continue;

    const launch = Number(inst.launchTime);
    const hoursSince = (now - launch) / 3_600_000;
    const ticker = tickerMap[inst.symbol];
    const price = Number.parseFloat(ticker.lastPrice);
    const change24h = Number.parseFloat(ticker.price24hPcnt) * 100;

    let lsRatio: number | null = null;
    let oiGrowthPct: number | null = null;
    let firstHourReturn: number | null = null;
    let priceChangeSinceListing: number | null = null;

    try {
      const lsData = await rateLimitedFetch(() => getLongShortRatio(inst.symbol, "1h", 1));
      if (lsData.length > 0) {
        const buy = Number.parseFloat(lsData[0].buyRatio);
        const sell = Number.parseFloat(lsData[0].sellRatio);
        if (sell > 0) lsRatio = buy / sell;
      }
    } catch {
      // optional metric
    }

    try {
      const oiData = await rateLimitedFetch(() => getOpenInterest(inst.symbol, "1h", 50));
      if (oiData.length >= 2) {
        const latest = Number.parseFloat(oiData[0].openInterest);
        const first = Number.parseFloat(oiData[oiData.length - 1].openInterest);
        if (first > 0) oiGrowthPct = ((latest - first) / first) * 100;
      }
    } catch {
      // optional metric
    }

    try {
      const earlyKlines = await rateLimitedFetch(() => getKlines(inst.symbol, "1", 60, launch, launch + 3_600_000));
      if (earlyKlines.length >= 2) {
        const open = Number.parseFloat(earlyKlines[earlyKlines.length - 1].openPrice);
        const close = Number.parseFloat(earlyKlines[0].closePrice);
        if (open > 0) firstHourReturn = ((close - open) / open) * 100;
      }
    } catch {
      // optional metric
    }

    try {
      const listingKline = await rateLimitedFetch(() => getKlines(inst.symbol, "60", 1, launch, launch + 3_600_000));
      if (listingKline.length > 0) {
        const listingOpen = Number.parseFloat(listingKline[listingKline.length - 1].openPrice);
        if (listingOpen > 0) priceChangeSinceListing = ((price - listingOpen) / listingOpen) * 100;
      }
    } catch {
      // optional metric
    }

    // LS25 strategy
    if (hoursSince >= 7 && hoursSince <= 12) {
      const lsMet = lsRatio !== null && lsRatio > 2.5;
      const requirements = [
        { label: `Listed 8h+ (${hoursSince.toFixed(1)}h)`, met: hoursSince >= 8 },
        { label: `L/S > 2.5 (${lsRatio !== null ? lsRatio.toFixed(2) : "N/A"})`, met: lsMet },
        { label: "Status: Trading", met: true },
      ];
      const score = Math.round((requirements.filter((r) => r.met).length / requirements.length) * 100);
      signals.push({
        symbol: inst.symbol,
        direction: "SHORT",
        strategy: "LS25_8h",
        phase: lsMet && hoursSince >= 8 ? "READY" : "CHECKING",
        launchTime: launch,
        hoursSinceListing: hoursSince,
        entryHour: 8,
        entryWindowEnd: 12,
        holdHours: 160,
        exitHoursFromListing: 168,
        hoursUntilEntry: Math.max(0, 8 - hoursSince),
        lsRatio,
        oiGrowthPct,
        firstHourReturn,
        priceChangeSinceListing,
        price,
        change24h,
        score,
        requirements,
        leverage: 3,
        margin: LISTING_MARGIN,
        tpPct: LISTING_TP_PCT,
      });
    } else if (hoursSince < 7) {
      signals.push({
        symbol: inst.symbol,
        direction: "SHORT",
        strategy: "LS25_8h",
        phase: "WATCHING",
        launchTime: launch,
        hoursSinceListing: hoursSince,
        entryHour: 8,
        entryWindowEnd: 12,
        holdHours: 160,
        exitHoursFromListing: 168,
        hoursUntilEntry: 8 - hoursSince,
        lsRatio,
        oiGrowthPct,
        firstHourReturn,
        priceChangeSinceListing,
        price,
        change24h,
        score: 25,
        requirements: [
          { label: `Listed 8h+ (${hoursSince.toFixed(1)}h)`, met: false },
          { label: "L/S > 2.5 (pending)", met: false },
        ],
        leverage: 3,
        margin: LISTING_MARGIN,
        tpPct: LISTING_TP_PCT,
      });
    }

    // RED strategy
    if (hoursSince >= 11 && hoursSince <= 18) {
      const priceIsRed = priceChangeSinceListing !== null && priceChangeSinceListing < 0;
      const lsAbove15 = lsRatio !== null && lsRatio > 1.5;
      const oiAbove50 = oiGrowthPct !== null && oiGrowthPct > 50;
      const firstHourNeg = firstHourReturn !== null && firstHourReturn < 0;
      const secondCondMet = lsAbove15 || oiAbove50 || firstHourNeg;

      const requirements = [
        { label: `Listed 12h+ (${hoursSince.toFixed(1)}h)`, met: hoursSince >= 12 },
        {
          label: `Price RED (${priceChangeSinceListing !== null ? priceChangeSinceListing.toFixed(1) + "%" : "N/A"})`,
          met: priceIsRed,
        },
        { label: "Trapped longs condition", met: secondCondMet },
      ];

      const score = Math.round((requirements.filter((r) => r.met).length / requirements.length) * 100);
      signals.push({
        symbol: inst.symbol,
        direction: "SHORT",
        strategy: "RED_12h",
        phase: priceIsRed && secondCondMet && hoursSince >= 12 ? "READY" : "CHECKING",
        launchTime: launch,
        hoursSinceListing: hoursSince,
        entryHour: 12,
        entryWindowEnd: 18,
        holdHours: 156,
        exitHoursFromListing: 168,
        hoursUntilEntry: Math.max(0, 12 - hoursSince),
        lsRatio,
        oiGrowthPct,
        firstHourReturn,
        priceChangeSinceListing,
        price,
        change24h,
        score,
        requirements,
        leverage: 2,
        margin: LISTING_MARGIN,
        tpPct: LISTING_TP_PCT,
      });
    } else if (hoursSince >= 7 && hoursSince < 11) {
      signals.push({
        symbol: inst.symbol,
        direction: "SHORT",
        strategy: "RED_12h",
        phase: "WATCHING",
        launchTime: launch,
        hoursSinceListing: hoursSince,
        entryHour: 12,
        entryWindowEnd: 18,
        holdHours: 156,
        exitHoursFromListing: 168,
        hoursUntilEntry: 12 - hoursSince,
        lsRatio,
        oiGrowthPct,
        firstHourReturn,
        priceChangeSinceListing,
        price,
        change24h,
        score: 20,
        requirements: [
          { label: `Listed 12h+ (${hoursSince.toFixed(1)}h)`, met: false },
          { label: "Price RED (pending)", met: false },
          { label: "Trapped longs (pending)", met: false },
        ],
        leverage: 2,
        margin: LISTING_MARGIN,
        tpPct: LISTING_TP_PCT,
      });
    }

    // GREEN strategy
    if (hoursSince >= 22 && hoursSince <= 30) {
      const priceUp20 = priceChangeSinceListing !== null && priceChangeSinceListing > 20;
      const requirements = [
        { label: `Listed 24h+ (${hoursSince.toFixed(1)}h)`, met: hoursSince >= 24 },
        {
          label: `Price > +20% (${priceChangeSinceListing !== null ? "+" + priceChangeSinceListing.toFixed(1) + "%" : "N/A"})`,
          met: priceUp20,
        },
      ];
      const score = Math.round((requirements.filter((r) => r.met).length / requirements.length) * 100);
      signals.push({
        symbol: inst.symbol,
        direction: "SHORT",
        strategy: "GREEN_24h",
        phase: priceUp20 && hoursSince >= 24 ? "READY" : "CHECKING",
        launchTime: launch,
        hoursSinceListing: hoursSince,
        entryHour: 24,
        entryWindowEnd: 30,
        holdHours: 72,
        exitHoursFromListing: 96,
        hoursUntilEntry: Math.max(0, 24 - hoursSince),
        lsRatio,
        oiGrowthPct,
        firstHourReturn,
        priceChangeSinceListing,
        price,
        change24h,
        score,
        requirements,
        leverage: 3,
        margin: LISTING_MARGIN,
        tpPct: LISTING_TP_PCT,
      });
    } else if (hoursSince >= 12 && hoursSince < 22) {
      signals.push({
        symbol: inst.symbol,
        direction: "SHORT",
        strategy: "GREEN_24h",
        phase: "WATCHING",
        launchTime: launch,
        hoursSinceListing: hoursSince,
        entryHour: 24,
        entryWindowEnd: 30,
        holdHours: 72,
        exitHoursFromListing: 96,
        hoursUntilEntry: 24 - hoursSince,
        lsRatio,
        oiGrowthPct,
        firstHourReturn,
        priceChangeSinceListing,
        price,
        change24h,
        score: 15,
        requirements: [
          { label: `Listed 24h+ (${hoursSince.toFixed(1)}h)`, met: false },
          { label: "Price > +20% (pending)", met: false },
        ],
        leverage: 3,
        margin: LISTING_MARGIN,
        tpPct: LISTING_TP_PCT,
      });
    }
  }

  const phaseOrder: Record<ListingPhase, number> = {
    READY: 0,
    CHECKING: 1,
    WATCHING: 2,
    MISSED: 3,
    ENTERED: 4,
  };

  signals.sort((a, b) => {
    const pa = phaseOrder[a.phase] ?? 99;
    const pb = phaseOrder[b.phase] ?? 99;
    if (pa !== pb) return pa - pb;
    return a.hoursUntilEntry - b.hoursUntilEntry;
  });

  return signals;
}

export function markListingEntered(symbol: string): void {
  enteredListingTokens.add(symbol);
}

export function resetStrategyTrackers(): void {
  Object.keys(fundingTrackers).forEach((k) => delete fundingTrackers[k]);
  enteredListingTokens.clear();
}
