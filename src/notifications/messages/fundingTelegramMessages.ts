import type { ExchangeId, NormalizedSetup } from "../../domain/types.js";

function readNumericPayloadField(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key];
  if (typeof value !== "number" || Number.isNaN(value)) return null;
  return value;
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

function formatTimeSince(timeMs: number | null): string {
  if (timeMs === null) return "-";
  return formatDuration(Date.now() - timeMs);
}

function formatWhen(targetMs: number | null): string {
  if (targetMs === null) return "-";
  const delta = targetMs - Date.now();
  if (delta <= 0) return "due now";
  return `in ${formatDuration(delta)}`;
}

function formatPercent(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return `${(value * 100).toFixed(digits)}%`;
}

function resolveExchangeLabel(exchange: ExchangeId | string): string {
  return String(exchange).toUpperCase();
}

function resolveFundingReadyState(reason: string): "READY" | "MISSED READY" {
  return reason === "BECAME_READY" ? "READY" : "MISSED READY";
}

export function formatFundingReadyMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
  reason: string;
}): string {
  const normalizationAt = readNumericPayloadField(input.setup.payload, "normalizationAt");
  const pumpBeforeExtreme = readNumericPayloadField(input.setup.payload, "pumpBeforeExtreme");
  const prevSignalGapHours = readNumericPayloadField(input.setup.payload, "prevSignalGapHours");

  return [
    `🟣 <b>READY | ${resolveFundingReadyState(input.reason)}</b>`,
    "",
    `<b>${resolveExchangeLabel(input.exchange)} - ${input.setup.symbol}</b>`,
    `Action: <b>OPEN SHORT</b>`,
    `Rule: pump_before_extreme < 3% AND prev_signal_gap < 4h`,
    `Pump before extreme: <b>${formatPercent(pumpBeforeExtreme)}</b>`,
    `Previous signal gap: <b>${prevSignalGapHours === null ? "n/a" : `${prevSignalGapHours.toFixed(2)}h`}</b>`,
    "",
    `Time since normalization checkpoint: ${formatTimeSince(normalizationAt)}`,
    `Strategy: <b>${input.setup.strategyName}</b>`,
  ].join("\n");
}

export function formatFundingCloseMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
}): string {
  const closeDueAt = readNumericPayloadField(input.setup.payload, "closeDueAt");

  return [
    `🔵 <b>READY_CLOSE | READY</b>`,
    "",
    `<b>${resolveExchangeLabel(input.exchange)} - ${input.setup.symbol}</b>`,
    `Action: <b>CLOSE SHORT</b>`,
    `Reason: fixed 8h hold completed`,
    "",
    `Close checkpoint: ${formatWhen(closeDueAt)}`,
    `Strategy: <b>${input.setup.strategyName}</b>`,
  ].join("\n");
}
