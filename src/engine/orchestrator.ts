import { getAllInstruments, getTickers } from "../exchanges/bybitClient.js";
import type { ExistingSignalState, MarketStateRow, NormalizedSignal, ScanRunInput } from "../domain/types.js";
import type { StrategyPlugin } from "./types.js";
import { logger } from "../lib/logger.js";
import { SupabaseStore } from "../storage/supabaseStore.js";

export interface ReadyNotification {
  signal: NormalizedSignal;
  reason: "NEW_READY" | "BECAME_READY";
}

interface CycleResult {
  signals: NormalizedSignal[];
  readyNotifications: ReadyNotification[];
  run: ScanRunInput;
}

function resolvePluginStrategyIds(plugin: StrategyPlugin): string[] {
  if (plugin.strategyIds && plugin.strategyIds.length > 0) return plugin.strategyIds;
  return [plugin.id];
}

function hasConfiguredEntry(strategyConfig: { enabledIds: Set<string>; disabledIds: Set<string> }, id: string): boolean {
  return strategyConfig.enabledIds.has(id) || strategyConfig.disabledIds.has(id);
}

function isSignalEnabledForPlugin(
  strategyConfig: { enabledIds: Set<string>; disabledIds: Set<string> },
  plugin: StrategyPlugin,
  signal: NormalizedSignal
): boolean {
  const pluginStrategyIds = resolvePluginStrategyIds(plugin);
  const pluginConfigured = pluginStrategyIds.some((id) => hasConfiguredEntry(strategyConfig, id));

  if (!pluginConfigured) return true;
  if (strategyConfig.disabledIds.has(signal.strategyId)) return false;
  if (strategyConfig.enabledIds.has(signal.strategyId)) return true;
  if (strategyConfig.enabledIds.has(plugin.id)) return true;
  return false;
}

function buildSignalEvents(
  exchange: string,
  current: NormalizedSignal[],
  existingMap: Map<string, ExistingSignalState>
): {
  events: Array<{
    exchange: string;
    signalKey: string;
    strategyId: string;
    eventType: "NEW" | "PHASE_CHANGE" | "READY";
    message: string;
    payload?: Record<string, unknown>;
  }>;
  readyNotifications: ReadyNotification[];
} {
  const events: Array<{
    exchange: string;
    signalKey: string;
    strategyId: string;
    eventType: "NEW" | "PHASE_CHANGE" | "READY";
    message: string;
    payload?: Record<string, unknown>;
  }> = [];
  const readyNotifications: ReadyNotification[] = [];

  for (const signal of current) {
    const prev = existingMap.get(signal.key);

    if (!prev) {
      events.push({
        exchange,
        signalKey: signal.key,
        strategyId: signal.strategyId,
        eventType: "NEW",
        message: `New signal ${signal.symbol} (${signal.strategyName}) phase=${signal.phase}`,
        payload: signal.payload,
      });

      if (signal.isReady) {
        events.push({
          exchange,
          signalKey: signal.key,
          strategyId: signal.strategyId,
          eventType: "READY",
          message: `Signal READY ${signal.symbol} (${signal.strategyName})`,
          payload: signal.payload,
        });
        readyNotifications.push({ signal, reason: "NEW_READY" });
      }
      continue;
    }

    if (prev.phase !== signal.phase) {
      events.push({
        exchange,
        signalKey: signal.key,
        strategyId: signal.strategyId,
        eventType: "PHASE_CHANGE",
        message: `Signal phase changed ${signal.symbol} ${prev.phase} -> ${signal.phase}`,
        payload: signal.payload,
      });
    }

    if (!prev.is_ready && signal.isReady) {
      events.push({
        exchange,
        signalKey: signal.key,
        strategyId: signal.strategyId,
        eventType: "READY",
        message: `Signal became READY ${signal.symbol} (${signal.strategyName})`,
        payload: signal.payload,
      });
      readyNotifications.push({ signal, reason: "BECAME_READY" });
    }
  }

  return { events, readyNotifications };
}

export class StrategyOrchestrator {
  constructor(
    private readonly plugins: StrategyPlugin[],
    private readonly store: SupabaseStore,
    private readonly runnerName: string,
    private readonly exchange: "bybit" | "binance" | "okx"
  ) {}

  async runCycle(): Promise<CycleResult> {
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();

    try {
      if (this.exchange !== "bybit") {
        throw new Error(`Exchange ${this.exchange} is not implemented yet`);
      }

      const [tickers, instruments] = await Promise.all([getTickers(), getAllInstruments()]);

      const strategyConfig = await this.store.getStrategyConfig(this.exchange);
      const applicablePlugins = this.plugins.filter((p) => p.exchange === this.exchange);
      const runnablePlugins = applicablePlugins.filter((plugin) => {
        if (!strategyConfig || !strategyConfig.hasConfig) return true;
        const ids = resolvePluginStrategyIds(plugin);
        const hasEnabled = ids.some((id) => strategyConfig.enabledIds.has(id));
        const hasConfigured = ids.some((id) => hasConfiguredEntry(strategyConfig, id));
        return hasEnabled || !hasConfigured;
      });

      const outputs = await Promise.all(
        runnablePlugins.map(async (plugin) => {
          const rows = await plugin.run({
            exchange: this.exchange,
            tickers,
            instruments,
            now: Date.now(),
          });

          if (!strategyConfig || !strategyConfig.hasConfig) return rows;

          return rows.filter((signal) => isSignalEnabledForPlugin(strategyConfig, plugin, signal));
        })
      );

      const signalMap = new Map<string, NormalizedSignal>();
      for (const collection of outputs) {
        for (const signal of collection) {
          signalMap.set(signal.key, signal);
        }
      }

      const signals = Array.from(signalMap.values());
      const readyCount = signals.filter((s) => s.isReady).length;
      const signalKeys = signals.map((s) => s.key);

      const existingSignals = await this.store.getExistingSignals(signalKeys);
      const { events, readyNotifications } = buildSignalEvents(this.exchange, signals, existingSignals);

      const seenAtIso = new Date().toISOString();
      await this.store.upsertSignals(signals, seenAtIso);
      await this.store.deactivateMissingSignals(this.exchange, signalKeys);
      await this.store.insertSignalEvents(events);

      const marketRows: MarketStateRow[] = tickers.map((t) => ({
        exchange: this.exchange,
        symbol: t.symbol,
        price: Number.parseFloat(t.lastPrice) || 0,
        change24h: (Number.parseFloat(t.price24hPcnt) || 0) * 100,
        fundingRate: Number.parseFloat(t.fundingRate) || 0,
        nextFundingTime: Number.parseInt(t.nextFundingTime, 10) || 0,
        openInterest: Number.parseFloat(t.openInterest) || 0,
        volume24h: Number.parseFloat(t.volume24h) || 0,
        updatedAt: seenAtIso,
      }));
      await this.store.upsertMarketState(marketRows);

      await this.store.upsertEngineStatus({
        exchange: this.exchange,
        runnerName: this.runnerName,
        status: "ok",
        meta: {
          signalCount: signals.length,
          readyCount,
          tickerCount: tickers.length,
          pluginCount: runnablePlugins.length,
          enabledStrategyCount: strategyConfig?.hasConfig ? strategyConfig.enabledIds.size : 0,
        },
      });

      const finishedAtMs = Date.now();
      const run: ScanRunInput = {
        exchange: this.exchange,
        runnerName: this.runnerName,
        startedAt: startedAtIso,
        finishedAt: new Date(finishedAtMs).toISOString(),
        durationMs: finishedAtMs - startedAtMs,
        status: "ok",
        signalCount: signals.length,
        readyCount,
        meta: {
          tickerCount: tickers.length,
          instrumentCount: instruments.length,
          pluginCount: runnablePlugins.length,
          enabledStrategyCount: strategyConfig?.hasConfig ? strategyConfig.enabledIds.size : 0,
        },
      };

      await this.store.recordScanRun(run);

      logger.info("Scan cycle completed", {
        exchange: this.exchange,
        durationMs: run.durationMs,
        signalCount: run.signalCount,
        readyCount: run.readyCount,
      });

      return { signals, readyNotifications, run };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown cycle error";
      const finishedAtMs = Date.now();

      await this.store.upsertEngineStatus({
        exchange: this.exchange,
        runnerName: this.runnerName,
        status: "error",
        lastError: message,
      });

      const run: ScanRunInput = {
        exchange: this.exchange,
        runnerName: this.runnerName,
        startedAt: startedAtIso,
        finishedAt: new Date(finishedAtMs).toISOString(),
        durationMs: finishedAtMs - startedAtMs,
        status: "error",
        error: message,
        signalCount: 0,
        readyCount: 0,
      };

      await this.store.recordScanRun(run);
      logger.error("Scan cycle failed", { exchange: this.exchange, error: message });
      throw err;
    }
  }
}
