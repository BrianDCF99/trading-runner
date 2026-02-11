import type { InstrumentInfo, TickerData } from "../../exchanges/bybitClient.js";

export type FundingRuleIPhase = "WATCHING" | "READY" | "HOLDING" | "READY_CLOSE" | "CLOSED" | "SKIPPED";

export interface FundingRuleISetup {
  symbol: string;
  direction: "SHORT";
  phase: FundingRuleIPhase;
  score: number;
  fundingRate: number;
  fundingRatePct: string;
  peakExtremeRate: number | null;
  extremeDetectedAt: number | null;
  normalizationAt: number | null;
  pumpBeforeExtreme: number | null;
  prevSignalGapHours: number | null;
  disqualificationReason: string | null;
  entryAt: number | null;
  closeDueAt: number | null;
  hoursUntilClose: number | null;
  holdHours: number;
  leverage: number;
  notional: number;
  margin: number;
  requirements: Array<{ label: string; met: boolean }>;
}

interface FundingExtremeEpisode {
  startedAt: number;
  startPrice: number;
  maxPrice: number;
  minRate: number;
  lastExtremeAt: number;
}

interface FundingRuleOutcome {
  normalizationAt: number;
  peakExtremeRate: number;
  pumpBeforeExtreme: number;
  prevSignalGapHours: number | null;
  pumpConditionMet: boolean;
  gapConditionMet: boolean;
  matched: boolean;
}

interface FundingSymbolTracker {
  phase: FundingRuleIPhase;
  currentEpisode: FundingExtremeEpisode | null;
  lastFundingRate: number | null;
  lastPrice: number | null;
  lastSeenAt: number;
  lastNormalizationAt: number | null;
  readyAt: number | null;
  entryAt: number | null;
  closeDueAt: number | null;
  closedAt: number | null;
  skippedAt: number | null;
  disqualificationReason: string | null;
  lastOutcome: FundingRuleOutcome | null;
}

const fundingRuleTrackers: Record<string, FundingSymbolTracker> = {};

const ONE_HOUR_MS = 60 * 60 * 1000;

const EXTREME_FUNDING_THRESHOLD = -0.005;
const RULE_PUMP_MAX = 0.03;
const RULE_PREV_SIGNAL_MAX_HOURS = 4;
const HOLD_HOURS = 8;
const HOLD_MS = HOLD_HOURS * ONE_HOUR_MS;
const READY_WINDOW_MS = 15 * 60 * 1000;
const CLOSE_READY_WINDOW_MS = 15 * 60 * 1000;
const CLOSED_RETENTION_MS = 24 * ONE_HOUR_MS;
const SKIPPED_RETENTION_MS = 24 * ONE_HOUR_MS;
const IDLE_RETENTION_MS = 48 * ONE_HOUR_MS;

const FUNDING_LEVERAGE = 2;
const FUNDING_NOTIONAL = 10_000;
const FUNDING_MARGIN = 5_000;

function parseNumber(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatPercent(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return `${(value * 100).toFixed(digits)}%`;
}

function parseEpochMs(value: unknown): number | null {
  if (typeof value !== "number") return null;
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

function createTracker(nowMs: number): FundingSymbolTracker {
  return {
    phase: "WATCHING",
    currentEpisode: null,
    lastFundingRate: null,
    lastPrice: null,
    lastSeenAt: nowMs,
    lastNormalizationAt: null,
    readyAt: null,
    entryAt: null,
    closeDueAt: null,
    closedAt: null,
    skippedAt: null,
    disqualificationReason: null,
    lastOutcome: null,
  };
}

function updateTrackerLifecycle(tracker: FundingSymbolTracker, nowMs: number): void {
  if (tracker.phase === "READY" && tracker.readyAt !== null && nowMs - tracker.readyAt >= READY_WINDOW_MS) {
    tracker.phase = "HOLDING";
  }

  if (tracker.phase === "HOLDING" && tracker.closeDueAt !== null && nowMs >= tracker.closeDueAt) {
    tracker.phase = "READY_CLOSE";
  }

  if (
    tracker.phase === "READY_CLOSE" &&
    tracker.closeDueAt !== null &&
    nowMs - tracker.closeDueAt >= CLOSE_READY_WINDOW_MS
  ) {
    tracker.phase = "CLOSED";
    tracker.closedAt = nowMs;
  }
}

function maybePruneTracker(symbol: string, tracker: FundingSymbolTracker, nowMs: number): void {
  if (tracker.phase === "CLOSED" && tracker.closedAt !== null && nowMs - tracker.closedAt > CLOSED_RETENTION_MS) {
    delete fundingRuleTrackers[symbol];
    return;
  }
  if (tracker.phase === "SKIPPED" && tracker.skippedAt !== null && nowMs - tracker.skippedAt > SKIPPED_RETENTION_MS) {
    delete fundingRuleTrackers[symbol];
    return;
  }
  if (
    tracker.phase === "WATCHING" &&
    tracker.currentEpisode === null &&
    tracker.lastNormalizationAt !== null &&
    nowMs - tracker.lastNormalizationAt > IDLE_RETENTION_MS
  ) {
    delete fundingRuleTrackers[symbol];
  }
}

function buildSkippedReason(outcome: {
  pumpBeforeExtreme: number;
  prevSignalGapHours: number | null;
  pumpConditionMet: boolean;
  gapConditionMet: boolean;
}): string {
  if (!outcome.gapConditionMet) {
    if (outcome.prevSignalGapHours === null) {
      return "Rule I rejected: no previous normalization signal exists for this token yet (needs previous signal < 4h).";
    }
    return `Rule I rejected: previous signal gap is ${outcome.prevSignalGapHours.toFixed(
      2
    )}h, must be below ${RULE_PREV_SIGNAL_MAX_HOURS}h.`;
  }
  if (!outcome.pumpConditionMet) {
    return `Rule I rejected: pump_before_extreme=${formatPercent(
      outcome.pumpBeforeExtreme
    )}, must be below ${formatPercent(RULE_PUMP_MAX)}.`;
  }
  return "Rule I rejected: conditions not met.";
}

function buildRequirements(tracker: FundingSymbolTracker): Array<{ label: string; met: boolean }> {
  const outcome = tracker.lastOutcome;
  if (!outcome) {
    return [
      { label: "Funding reached extreme <= -0.50%/h", met: tracker.currentEpisode !== null },
      { label: "Waiting for normalization event", met: true },
    ];
  }

  return [
    { label: "Normalization event detected", met: true },
    {
      label: `pump_before_extreme < ${formatPercent(RULE_PUMP_MAX)}`,
      met: outcome.pumpConditionMet,
    },
    {
      label: `prev_signal_gap < ${RULE_PREV_SIGNAL_MAX_HOURS}h`,
      met: outcome.gapConditionMet,
    },
  ];
}

function buildSetup(symbol: string, tracker: FundingSymbolTracker, rate: number, nowMs: number): FundingRuleISetup | null {
  const peakExtremeRate =
    tracker.lastOutcome?.peakExtremeRate ??
    (tracker.currentEpisode ? tracker.currentEpisode.minRate : null);
  const pumpBeforeExtreme =
    tracker.lastOutcome?.pumpBeforeExtreme ??
    (tracker.currentEpisode && tracker.currentEpisode.startPrice > 0
      ? (tracker.currentEpisode.maxPrice - tracker.currentEpisode.startPrice) / tracker.currentEpisode.startPrice
      : null);

  let score = 30;
  if (tracker.phase === "READY") score = 100;
  else if (tracker.phase === "HOLDING") score = 82;
  else if (tracker.phase === "READY_CLOSE") score = 95;
  else if (tracker.phase === "CLOSED") score = 90;
  else if (tracker.phase === "SKIPPED") score = 25;

  const closeDueAt = tracker.closeDueAt;
  const hoursUntilClose = closeDueAt === null ? null : Math.max(0, (closeDueAt - nowMs) / ONE_HOUR_MS);
  const requirements = buildRequirements(tracker);

  return {
    symbol,
    direction: "SHORT",
    phase: tracker.phase,
    score,
    fundingRate: rate,
    fundingRatePct: formatPercent(rate, 3),
    peakExtremeRate,
    extremeDetectedAt: tracker.currentEpisode?.startedAt ?? tracker.lastOutcome?.normalizationAt ?? null,
    normalizationAt: tracker.lastOutcome?.normalizationAt ?? null,
    pumpBeforeExtreme,
    prevSignalGapHours: tracker.lastOutcome?.prevSignalGapHours ?? null,
    disqualificationReason: tracker.phase === "SKIPPED" ? tracker.disqualificationReason : null,
    entryAt: tracker.entryAt,
    closeDueAt,
    hoursUntilClose,
    holdHours: HOLD_HOURS,
    leverage: FUNDING_LEVERAGE,
    notional: FUNDING_NOTIONAL,
    margin: FUNDING_MARGIN,
    requirements,
  };
}

function evaluateNormalization(
  tracker: FundingSymbolTracker,
  nowMs: number,
  currentRate: number
): void {
  if (!tracker.currentEpisode) return;
  const episode = tracker.currentEpisode;
  const prevSignalGapHours =
    tracker.lastNormalizationAt === null ? null : (nowMs - tracker.lastNormalizationAt) / ONE_HOUR_MS;
  const pumpBeforeExtreme =
    episode.startPrice > 0 ? (episode.maxPrice - episode.startPrice) / episode.startPrice : Number.POSITIVE_INFINITY;
  const pumpConditionMet = pumpBeforeExtreme < RULE_PUMP_MAX;
  const gapConditionMet =
    prevSignalGapHours !== null && prevSignalGapHours < RULE_PREV_SIGNAL_MAX_HOURS;
  const matched = pumpConditionMet && gapConditionMet;

  const outcome: FundingRuleOutcome = {
    normalizationAt: nowMs,
    peakExtremeRate: episode.minRate,
    pumpBeforeExtreme,
    prevSignalGapHours,
    pumpConditionMet,
    gapConditionMet,
    matched,
  };

  tracker.lastOutcome = outcome;
  tracker.lastNormalizationAt = nowMs;
  tracker.currentEpisode = null;

  if (matched) {
    tracker.phase = "READY";
    tracker.readyAt = nowMs;
    tracker.entryAt = nowMs;
    tracker.closeDueAt = nowMs + HOLD_MS;
    tracker.closedAt = null;
    tracker.skippedAt = null;
    tracker.disqualificationReason = null;
    return;
  }

  tracker.phase = "SKIPPED";
  tracker.readyAt = null;
  tracker.entryAt = null;
  tracker.closeDueAt = null;
  tracker.closedAt = null;
  tracker.skippedAt = nowMs;
  tracker.disqualificationReason = buildSkippedReason(outcome);

  // Guard against edge cases where current rate is still extremely negative.
  if (currentRate <= EXTREME_FUNDING_THRESHOLD) {
    tracker.phase = "WATCHING";
    tracker.disqualificationReason = null;
    tracker.skippedAt = null;
    tracker.currentEpisode = {
      startedAt: nowMs,
      startPrice: tracker.lastPrice ?? 0,
      maxPrice: tracker.lastPrice ?? 0,
      minRate: currentRate,
      lastExtremeAt: nowMs,
    };
  }
}

export async function screenFundingRuleIBybit(
  tickers: TickerData[],
  instruments: InstrumentInfo[],
  nowMs = Date.now()
): Promise<FundingRuleISetup[]> {
  const instrumentMap = new Map<string, InstrumentInfo>();
  for (const instrument of instruments) {
    instrumentMap.set(instrument.symbol, instrument);
  }

  const setups: FundingRuleISetup[] = [];
  const seenSymbols = new Set<string>();

  for (const ticker of tickers) {
    const instrument = instrumentMap.get(ticker.symbol);
    if (!instrument) continue;
    if (instrument.status !== "Trading") continue;
    if (instrument.contractType !== "LinearPerpetual") continue;
    if (instrument.quoteCoin !== "USDT" && instrument.quoteCoin !== "USDC") continue;

    const symbol = ticker.symbol;
    seenSymbols.add(symbol);
    const currentRate = parseNumber(ticker.fundingRate);
    const currentPrice = parseNumber(ticker.lastPrice);
    const previousRate = fundingRuleTrackers[symbol]?.lastFundingRate ?? null;

    let tracker = fundingRuleTrackers[symbol];
    const hasExtremeNow = currentRate <= EXTREME_FUNDING_THRESHOLD;
    if (!tracker) {
      if (!hasExtremeNow) continue;
      tracker = createTracker(nowMs);
      fundingRuleTrackers[symbol] = tracker;
    }

    tracker.lastSeenAt = nowMs;
    tracker.lastPrice = currentPrice;

    if (hasExtremeNow) {
      if (tracker.phase === "CLOSED") {
        tracker.phase = "WATCHING";
        tracker.closedAt = null;
      }

      if (tracker.phase !== "HOLDING" && tracker.phase !== "READY_CLOSE") {
        if (!tracker.currentEpisode) {
          tracker.currentEpisode = {
            startedAt: nowMs,
            startPrice: currentPrice,
            maxPrice: currentPrice,
            minRate: currentRate,
            lastExtremeAt: nowMs,
          };
        } else {
          tracker.currentEpisode.maxPrice = Math.max(tracker.currentEpisode.maxPrice, currentPrice);
          tracker.currentEpisode.minRate = Math.min(tracker.currentEpisode.minRate, currentRate);
          tracker.currentEpisode.lastExtremeAt = nowMs;
        }
        if (tracker.phase !== "READY") {
          tracker.phase = "WATCHING";
        }
      }
    } else if (
      tracker.currentEpisode &&
      tracker.phase !== "HOLDING" &&
      tracker.phase !== "READY_CLOSE" &&
      tracker.phase !== "READY"
    ) {
      const movingTowardZero = previousRate === null || currentRate > previousRate;
      if (movingTowardZero) {
        evaluateNormalization(tracker, nowMs, currentRate);
      } else {
        tracker.currentEpisode = null;
      }
    }

    updateTrackerLifecycle(tracker, nowMs);
    tracker.lastFundingRate = currentRate;

    const setup = buildSetup(symbol, tracker, currentRate, nowMs);
    if (setup) setups.push(setup);
  }

  for (const [symbol, tracker] of Object.entries(fundingRuleTrackers)) {
    if (!seenSymbols.has(symbol)) {
      maybePruneTracker(symbol, tracker, nowMs);
      continue;
    }
    maybePruneTracker(symbol, tracker, nowMs);
  }

  const phaseOrder: Record<FundingRuleIPhase, number> = {
    READY_CLOSE: 0,
    READY: 1,
    HOLDING: 2,
    WATCHING: 3,
    SKIPPED: 4,
    CLOSED: 5,
  };

  setups.sort((a, b) => {
    const phaseCmp = (phaseOrder[a.phase] ?? 99) - (phaseOrder[b.phase] ?? 99);
    if (phaseCmp !== 0) return phaseCmp;
    return b.score - a.score;
  });

  return setups;
}

export function hydrateFundingRuleITrackers(snapshot: unknown): void {
  Object.keys(fundingRuleTrackers).forEach((symbol) => delete fundingRuleTrackers[symbol]);
  if (!snapshot || typeof snapshot !== "object") return;

  const parsed = snapshot as { trackers?: Record<string, Partial<FundingSymbolTracker>> };
  if (!parsed.trackers || typeof parsed.trackers !== "object") return;

  for (const [symbol, rawTracker] of Object.entries(parsed.trackers)) {
    if (!rawTracker || typeof rawTracker !== "object") continue;
    const phase = rawTracker.phase;
    if (
      phase !== "WATCHING" &&
      phase !== "READY" &&
      phase !== "HOLDING" &&
      phase !== "READY_CLOSE" &&
      phase !== "CLOSED" &&
      phase !== "SKIPPED"
    ) {
      continue;
    }

    const currentEpisodeRaw = rawTracker.currentEpisode as FundingExtremeEpisode | null | undefined;
    const currentEpisode =
      currentEpisodeRaw &&
      parseEpochMs(currentEpisodeRaw.startedAt) !== null &&
      Number.isFinite(currentEpisodeRaw.startPrice) &&
      Number.isFinite(currentEpisodeRaw.maxPrice) &&
      Number.isFinite(currentEpisodeRaw.minRate) &&
      parseEpochMs(currentEpisodeRaw.lastExtremeAt) !== null
        ? {
            startedAt: currentEpisodeRaw.startedAt,
            startPrice: currentEpisodeRaw.startPrice,
            maxPrice: currentEpisodeRaw.maxPrice,
            minRate: currentEpisodeRaw.minRate,
            lastExtremeAt: currentEpisodeRaw.lastExtremeAt,
          }
        : null;

    const lastOutcomeRaw = rawTracker.lastOutcome as FundingRuleOutcome | null | undefined;
    const lastOutcome =
      lastOutcomeRaw &&
      parseEpochMs(lastOutcomeRaw.normalizationAt) !== null &&
      Number.isFinite(lastOutcomeRaw.peakExtremeRate) &&
      Number.isFinite(lastOutcomeRaw.pumpBeforeExtreme)
        ? {
            normalizationAt: lastOutcomeRaw.normalizationAt,
            peakExtremeRate: lastOutcomeRaw.peakExtremeRate,
            pumpBeforeExtreme: lastOutcomeRaw.pumpBeforeExtreme,
            prevSignalGapHours:
              typeof lastOutcomeRaw.prevSignalGapHours === "number"
                ? lastOutcomeRaw.prevSignalGapHours
                : null,
            pumpConditionMet: Boolean(lastOutcomeRaw.pumpConditionMet),
            gapConditionMet: Boolean(lastOutcomeRaw.gapConditionMet),
            matched: Boolean(lastOutcomeRaw.matched),
          }
        : null;

    fundingRuleTrackers[symbol] = {
      phase,
      currentEpisode,
      lastFundingRate: typeof rawTracker.lastFundingRate === "number" ? rawTracker.lastFundingRate : null,
      lastPrice: typeof rawTracker.lastPrice === "number" ? rawTracker.lastPrice : null,
      lastSeenAt: parseEpochMs(rawTracker.lastSeenAt) ?? Date.now(),
      lastNormalizationAt: parseEpochMs(rawTracker.lastNormalizationAt),
      readyAt: parseEpochMs(rawTracker.readyAt),
      entryAt: parseEpochMs(rawTracker.entryAt),
      closeDueAt: parseEpochMs(rawTracker.closeDueAt),
      closedAt: parseEpochMs(rawTracker.closedAt),
      skippedAt: parseEpochMs(rawTracker.skippedAt),
      disqualificationReason:
        typeof rawTracker.disqualificationReason === "string"
          ? rawTracker.disqualificationReason
          : null,
      lastOutcome,
    };
  }
}

export function getFundingRuleITrackerSnapshot(): Record<string, unknown> {
  const nowMs = Date.now();
  for (const [symbol, tracker] of Object.entries(fundingRuleTrackers)) {
    maybePruneTracker(symbol, tracker, nowMs);
  }

  return {
    trackers: fundingRuleTrackers,
  };
}
