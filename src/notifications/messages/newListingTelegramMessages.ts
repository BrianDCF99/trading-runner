import type { ExchangeId, NormalizedSetup } from "../../domain/types.js";
import { formatPacificDateTime } from "../../lib/time.js";

function readNumericPayloadField(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key];
  if (typeof value !== "number" || Number.isNaN(value)) return null;
  return value;
}

function getListingCheckpointMs(input: NormalizedSetup): number | null {
  const launchTime = readNumericPayloadField(input.payload, "launchTime");
  const entryHour = readNumericPayloadField(input.payload, "entryHour");
  if (launchTime === null || entryHour === null) return null;
  return launchTime + entryHour * 60 * 60 * 1000;
}

function formatDuration(ms: number): string {
  const abs = Math.abs(ms);
  const totalMinutes = Math.floor(abs / 60_000);
  if (totalMinutes <= 0) return "under 1m";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes}m`;
  if (minutes <= 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

function formatTimeSinceCheckpoint(input: NormalizedSetup): string {
  const checkpointMs = getListingCheckpointMs(input);
  if (checkpointMs === null) return "-";
  const delta = Date.now() - checkpointMs;
  if (delta >= 0) return formatDuration(delta);
  return `in ${formatDuration(delta)}`;
}

function resolvePhaseBadge(phase: string): string {
  if (phase === "READY_LEG1") return "🟢";
  if (phase === "READY_LEG2") return "🟠";
  if (phase === "READY_S7") return "🔴";
  if (phase === "READY_CLOSE") return "🔵";
  return "⚪";
}

function resolveAlertState(reason: string): "READY" | "MISSED READY" {
  return reason === "BECAME_READY" ? "READY" : "MISSED READY";
}

function resolveEntryAction(phase: string): string {
  if (phase === "READY_LEG2") return "OPEN SHORT (ADD LEG 2)";
  return "OPEN SHORT";
}

function resolveExchangeLabel(exchange: ExchangeId | string): string {
  return String(exchange).toUpperCase();
}

function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}

export function formatNewListingReadyMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
  reason: string;
}): string {
  const alertState = resolveAlertState(input.reason);
  return [
    `${resolvePhaseBadge(input.setup.phase)} <b>${input.setup.phase} | ${alertState}</b>`,
    "",
    `<b>${resolveExchangeLabel(input.exchange)} - ${input.setup.symbol}</b>`,
    `Action: <b>${resolveEntryAction(input.setup.phase)}</b>`,
    `Reason: ${input.reason}`,
    "",
    `Time since checkpoint: ${formatTimeSinceCheckpoint(input.setup)}`,
    `Strategy: <b>${input.setup.strategyName}</b>`,
  ].join("\n");
}

export function formatNewListingDetectedMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
}): string {
  const launchTime = readNumericPayloadField(input.setup.payload, "launchTime");
  const listingPrice = readNumericPayloadField(input.setup.payload, "listingPrice");
  const turnover1h = readNumericPayloadField(input.setup.payload, "turnover1h");

  return [
    `🆕 <b>NEW LISTING</b>`,
    "",
    `<b>${resolveExchangeLabel(input.exchange)} - ${input.setup.symbol}</b>`,
    `First candle open (PT): ${formatPacificDateTime(launchTime === null ? null : launchTime)}`,
    `Listing price (first candle open): ${formatUsd(listingPrice)}`,
    `Turnover_1h snapshot: ${formatUsd(turnover1h)}`,
    `Status: <b>WATCHING</b>`,
  ].join("\n");
}

export function formatNewListingCloseMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
}): string {
  return [
    `${resolvePhaseBadge(input.setup.phase)} <b>${input.setup.phase} | READY</b>`,
    "",
    `<b>${resolveExchangeLabel(input.exchange)} - ${input.setup.symbol}</b>`,
    `Action: <b>CLOSE SHORT</b>`,
    `Reason: 14-day max hold reached`,
    "",
    `Time since checkpoint: ${formatTimeSinceCheckpoint(input.setup)}`,
    `Strategy: <b>${input.setup.strategyName}</b>`,
  ].join("\n");
}
