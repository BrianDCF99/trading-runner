import type { ActiveTrackedSetup } from "../storage/supabaseStore.js";
import { isBybitFundingStrategyId, isBybitNewListingStrategyId } from "./ids.js";

function readNumber(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key];
  if (typeof value !== "number" || Number.isNaN(value)) return null;
  return value;
}

function formatDurationMs(deltaMs: number): string {
  const totalMinutes = Math.max(0, Math.floor(deltaMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes}m`;
  if (minutes <= 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

function formatWhen(targetMs: number, nowMs: number): string {
  if (targetMs <= nowMs) return "due now";
  return `in ${formatDurationMs(targetMs - nowMs)}`;
}

function isNewListingStrategy(strategyId: string): boolean {
  return isBybitNewListingStrategyId(strategyId);
}

function isFundingStrategy(strategyId: string): boolean {
  return isBybitFundingStrategyId(strategyId);
}

function resolveNewListingNextAlert(setup: ActiveTrackedSetup, nowMs: number): string {
  const launchTime = readNumber(setup.payload, "launchTime");
  const entryHour = readNumber(setup.payload, "entryHour");
  const exitHoursFromListing = readNumber(setup.payload, "exitHoursFromListing");

  if (setup.phase === "READY_LEG1" || setup.phase === "READY_LEG2" || setup.phase === "READY_S7") {
    return "manual fill decision pending";
  }
  if (setup.phase === "READY_CLOSE") {
    return "close alert active now";
  }
  if (setup.phase === "SKIPPED") {
    return "none (disqualified)";
  }
  if (setup.phase === "CLOSED") {
    return "none (closed)";
  }

  if (launchTime === null) return "unknown";

  if (setup.phase === "WATCHING") {
    const checkpointHour = entryHour ?? (setup.strategyId === "bybit:new-listing:s7-pumpdump:v2" ? 8 : 4);
    return `${checkpointHour}h checkpoint ${formatWhen(launchTime + checkpointHour * 60 * 60 * 1000, nowMs)}`;
  }

  if (
    setup.phase === "HOLDING_LEG1" ||
    setup.phase === "HOLDING_LEG1_LEG2" ||
    setup.phase === "HOLDING_S7"
  ) {
    if (exitHoursFromListing !== null) {
      return `max-hold close ${formatWhen(launchTime + exitHoursFromListing * 60 * 60 * 1000, nowMs)}`;
    }
  }

  return "none";
}

export function resolveNextAlertLabel(setup: ActiveTrackedSetup, nowMs = Date.now()): string {
  if (isNewListingStrategy(setup.strategyId)) {
    return resolveNewListingNextAlert(setup, nowMs);
  }
  if (isFundingStrategy(setup.strategyId)) {
    const closeDueAt = readNumber(setup.payload, "closeDueAt");
    if (setup.phase === "READY") return "entry alert active now";
    if (setup.phase === "HOLDING" && closeDueAt !== null) {
      return `8h close checkpoint ${formatWhen(closeDueAt, nowMs)}`;
    }
    if (setup.phase === "READY_CLOSE") return "close alert active now";
    if (setup.phase === "CLOSED") return "none (closed)";
    if (setup.phase === "SKIPPED") return "none (disqualified)";
    return "normalization watch active";
  }
  return "unknown";
}

function resolveNewListingCheckpointForWatching(setup: ActiveTrackedSetup, nowMs: number): string {
  const launchTime = readNumber(setup.payload, "launchTime");
  const entryHour = readNumber(setup.payload, "entryHour");
  const exitHoursFromListing = readNumber(setup.payload, "exitHoursFromListing");

  if (launchTime === null) return "unknown checkpoint";

  if (setup.phase === "WATCHING") {
    const checkpointHour = entryHour ?? (setup.strategyId === "bybit:new-listing:s7-pumpdump:v2" ? 8 : 4);
    return `${checkpointHour}h checkpoint ${formatWhen(launchTime + checkpointHour * 60 * 60 * 1000, nowMs)}`;
  }

  if (setup.phase === "READY_LEG1") return `4h checkpoint ${formatWhen(launchTime + 4 * 60 * 60 * 1000, nowMs)}`;
  if (setup.phase === "READY_LEG2") return `8h checkpoint ${formatWhen(launchTime + 8 * 60 * 60 * 1000, nowMs)}`;
  if (setup.phase === "READY_S7") return `8h checkpoint ${formatWhen(launchTime + 8 * 60 * 60 * 1000, nowMs)}`;
  if (setup.phase === "READY_CLOSE") {
    if (exitHoursFromListing !== null) {
      return `14d close checkpoint ${formatWhen(launchTime + exitHoursFromListing * 60 * 60 * 1000, nowMs)}`;
    }
    return "14d close checkpoint due now";
  }

  if (
    setup.phase === "HOLDING_LEG1" ||
    setup.phase === "HOLDING_LEG1_LEG2" ||
    setup.phase === "HOLDING_S7"
  ) {
    if (exitHoursFromListing !== null) {
      return `14d close checkpoint ${formatWhen(launchTime + exitHoursFromListing * 60 * 60 * 1000, nowMs)}`;
    }
  }

  if (setup.phase === "CLOSED") return "closed";
  if (setup.phase === "SKIPPED") return "disqualified";
  return "none";
}

export function resolveWatchingCheckpointLabel(setup: ActiveTrackedSetup, nowMs = Date.now()): string {
  if (isNewListingStrategy(setup.strategyId)) {
    return resolveNewListingCheckpointForWatching(setup, nowMs);
  }
  if (isFundingStrategy(setup.strategyId)) {
    const closeDueAt = readNumber(setup.payload, "closeDueAt");
    if (setup.phase === "READY") return "entry checkpoint due now";
    if (setup.phase === "HOLDING" && closeDueAt !== null) {
      return `8h close checkpoint ${formatWhen(closeDueAt, nowMs)}`;
    }
    if (setup.phase === "READY_CLOSE") return "8h close checkpoint due now";
    if (setup.phase === "CLOSED") return "closed";
    if (setup.phase === "SKIPPED") return "disqualified";
    return "normalization checkpoint live";
  }
  return "unknown checkpoint";
}
