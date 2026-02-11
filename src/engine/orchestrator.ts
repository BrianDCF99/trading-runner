import { getAllInstruments, getTickers } from "../exchanges/bybitClient.js";
import type { ExistingSetupState, MarketStateRow, NormalizedSetup, ScanRunInput } from "../domain/types.js";
import type { StrategyPlugin } from "./types.js";
import { logger } from "../lib/logger.js";
import { SupabaseStore } from "../storage/supabaseStore.js";

export interface ReadyNotification {
  setup: NormalizedSetup;
  reason: "NEW_READY" | "BECAME_READY";
}

export interface NewListingNotification {
  setup: NormalizedSetup;
}

interface CycleResult {
  setups: NormalizedSetup[];
  readyNotifications: ReadyNotification[];
  newListingNotifications: NewListingNotification[];
  run: ScanRunInput;
}

function resolvePluginStrategyIds(plugin: StrategyPlugin): string[] {
  if (plugin.strategyIds && plugin.strategyIds.length > 0) return plugin.strategyIds;
  return [plugin.id];
}

function hasConfiguredEntry(strategyConfig: { enabledIds: Set<string>; disabledIds: Set<string> }, id: string): boolean {
  return strategyConfig.enabledIds.has(id) || strategyConfig.disabledIds.has(id);
}

function isSetupEnabledForPlugin(
  strategyConfig: { enabledIds: Set<string>; disabledIds: Set<string> },
  plugin: StrategyPlugin,
  setup: NormalizedSetup
): boolean {
  const pluginStrategyIds = resolvePluginStrategyIds(plugin);
  const pluginConfigured = pluginStrategyIds.some((id) => hasConfiguredEntry(strategyConfig, id));

  if (!pluginConfigured) return true;
  if (strategyConfig.disabledIds.has(setup.strategyId)) return false;
  if (strategyConfig.enabledIds.has(setup.strategyId)) return true;
  if (strategyConfig.enabledIds.has(plugin.id)) return true;
  return false;
}

export function buildSetupEvents(
  exchange: string,
  current: NormalizedSetup[],
  existingMap: Map<string, ExistingSetupState>
): {
  events: Array<{
    exchange: string;
    setupKey: string;
    strategyId: string;
    eventType: "NEW" | "PHASE_CHANGE" | "READY";
    message: string;
    payload?: Record<string, unknown>;
  }>;
  readyNotifications: ReadyNotification[];
  newListingNotifications: NewListingNotification[];
} {
  const events: Array<{
    exchange: string;
    setupKey: string;
    strategyId: string;
    eventType: "NEW" | "PHASE_CHANGE" | "READY";
    message: string;
    payload?: Record<string, unknown>;
  }> = [];
  const readyNotifications: ReadyNotification[] = [];
  const newListingNotifications: NewListingNotification[] = [];

  for (const setup of current) {
    const prev = existingMap.get(setup.key);

    if (!prev) {
      events.push({
        exchange,
        setupKey: setup.key,
        strategyId: setup.strategyId,
        eventType: "NEW",
        message: `New setup ${setup.symbol} (${setup.strategyName}) phase=${setup.phase}`,
        payload: setup.payload,
      });

      if (setup.isReady) {
        events.push({
          exchange,
          setupKey: setup.key,
          strategyId: setup.strategyId,
          eventType: "READY",
          message: `Setup READY ${setup.symbol} (${setup.strategyName})`,
          payload: setup.payload,
        });
        readyNotifications.push({ setup, reason: "NEW_READY" });
      }

      if (setup.phase === "WATCHING" && setup.strategyId.startsWith("bybit:new-listing:")) {
        newListingNotifications.push({ setup });
      }
      continue;
    }

    if (prev.phase !== setup.phase) {
      events.push({
        exchange,
        setupKey: setup.key,
        strategyId: setup.strategyId,
        eventType: "PHASE_CHANGE",
        message: `Setup phase changed ${setup.symbol} ${prev.phase} -> ${setup.phase}`,
        payload: setup.payload,
      });
    }

    if (!prev.is_ready && setup.isReady) {
      events.push({
        exchange,
        setupKey: setup.key,
        strategyId: setup.strategyId,
        eventType: "READY",
        message: `Setup became READY ${setup.symbol} (${setup.strategyName})`,
        payload: setup.payload,
      });
      readyNotifications.push({ setup, reason: "BECAME_READY" });
    }
  }

  return { events, readyNotifications, newListingNotifications };
}

export class StrategyOrchestrator {
  private trackerStateHydrated = false;

  constructor(
    private readonly plugins: StrategyPlugin[],
    private readonly store: SupabaseStore,
    private readonly runnerName: string,
    private readonly exchange: "bybit" | "binance" | "okx"
  ) {}

  private async hydratePluginTrackers(plugins: StrategyPlugin[]): Promise<void> {
    for (const plugin of plugins) {
      if (!plugin.trackerStateKey || !plugin.hydrateTrackerState) continue;
      const snapshot = await this.store.getTrackerState(this.exchange, plugin.trackerStateKey);
      if (!snapshot) continue;
      plugin.hydrateTrackerState(snapshot);
    }
  }

  private async persistPluginTrackers(plugins: StrategyPlugin[]): Promise<void> {
    for (const plugin of plugins) {
      if (!plugin.trackerStateKey || !plugin.getTrackerStateSnapshot) continue;
      await this.store.upsertTrackerState(
        this.exchange,
        plugin.trackerStateKey,
        plugin.getTrackerStateSnapshot()
      );
    }
  }

  async runCycle(): Promise<CycleResult> {
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    const applicablePlugins = this.plugins.filter((p) => p.exchange === this.exchange);

    try {
      if (this.exchange !== "bybit") {
        throw new Error(`Exchange ${this.exchange} is not implemented yet`);
      }

      if (!this.trackerStateHydrated) {
        await this.hydratePluginTrackers(applicablePlugins);
        this.trackerStateHydrated = true;
      }

      const [tickers, instruments] = await Promise.all([getTickers(), getAllInstruments()]);

      const strategyConfig = await this.store.getStrategyConfig(this.exchange);
      const runnablePlugins = applicablePlugins.filter((plugin) => {
        if (!strategyConfig || !strategyConfig.hasConfig) return true;
        const ids = resolvePluginStrategyIds(plugin);
        const hasEnabled = ids.some((id) => strategyConfig.enabledIds.has(id));
        return hasEnabled;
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

          return rows.filter((setup) => isSetupEnabledForPlugin(strategyConfig, plugin, setup));
        })
      );

      const setupMap = new Map<string, NormalizedSetup>();
      for (const collection of outputs) {
        for (const setup of collection) {
          setupMap.set(setup.key, setup);
        }
      }

      const setups = Array.from(setupMap.values());
      const readySetupCount = setups.filter((s) => s.isReady).length;
      const setupKeys = setups.map((s) => s.key);

      const existingSetups = await this.store.getExistingSetups(setupKeys);
      const { events, readyNotifications, newListingNotifications } = buildSetupEvents(
        this.exchange,
        setups,
        existingSetups
      );

      const seenAtIso = new Date().toISOString();
      await this.store.upsertSetups(setups, seenAtIso);
      await this.store.deactivateMissingSetups(this.exchange, setupKeys);
      await this.store.insertSetupEvents(events);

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
          setupCount: setups.length,
          readySetupCount,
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
        setupCount: setups.length,
        readySetupCount,
        meta: {
          tickerCount: tickers.length,
          instrumentCount: instruments.length,
          pluginCount: runnablePlugins.length,
          enabledStrategyCount: strategyConfig?.hasConfig ? strategyConfig.enabledIds.size : 0,
        },
      };

      await this.store.recordScanRun(run);
      await this.persistPluginTrackers(applicablePlugins);

      logger.info("Scan cycle completed", {
        exchange: this.exchange,
        durationMs: run.durationMs,
        setupCount: run.setupCount,
        readySetupCount: run.readySetupCount,
      });

      return { setups, readyNotifications, newListingNotifications, run };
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
        setupCount: 0,
        readySetupCount: 0,
      };

      await this.store.recordScanRun(run);
      await this.persistPluginTrackers(applicablePlugins);
      logger.error("Scan cycle failed", { exchange: this.exchange, error: message });
      throw err;
    }
  }
}
