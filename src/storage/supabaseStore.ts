import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  ExistingSignalState,
  MarketStateRow,
  NormalizedSignal,
  RunnerStatusSnapshot,
  ScanRunInput,
} from "../domain/types.js";
import { logger } from "../lib/logger.js";

interface SignalEventInput {
  exchange: string;
  signalKey: string;
  strategyId: string;
  eventType: "NEW" | "PHASE_CHANGE" | "READY";
  message: string;
  payload?: Record<string, unknown>;
}

export interface StrategyConfigSnapshot {
  hasConfig: boolean;
  enabledIds: Set<string>;
  disabledIds: Set<string>;
}

export class SupabaseStore {
  constructor(private readonly client: SupabaseClient | null) {}

  get enabled(): boolean {
    return Boolean(this.client);
  }

  private get db(): SupabaseClient {
    if (!this.client) {
      throw new Error("Supabase client is not configured");
    }
    return this.client;
  }

  async recordScanRun(run: ScanRunInput): Promise<void> {
    if (!this.client) return;

    const { error } = await this.db.from("scanner_runs").insert({
      exchange: run.exchange,
      runner_name: run.runnerName,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      duration_ms: run.durationMs,
      status: run.status,
      error: run.error ?? null,
      signal_count: run.signalCount,
      ready_count: run.readyCount,
      meta: run.meta ?? {},
    });

    if (error) logger.error("Failed to record scan run", error);
  }

  async upsertEngineStatus(input: {
    exchange: string;
    runnerName: string;
    status: string;
    lastError?: string;
    meta?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.client) return;

    const { error } = await this.db.from("engine_status").upsert(
      {
        exchange: input.exchange,
        runner_name: input.runnerName,
        status: input.status,
        last_error: input.lastError ?? null,
        last_heartbeat: new Date().toISOString(),
        meta: input.meta ?? {},
      },
      { onConflict: "exchange" }
    );

    if (error) logger.error("Failed to upsert engine status", error);
  }

  async getExistingSignals(keys: string[]): Promise<Map<string, ExistingSignalState>> {
    const map = new Map<string, ExistingSignalState>();
    if (!this.client || keys.length === 0) return map;

    const { data, error } = await this.db
      .from("signals")
      .select("signal_key, phase, is_ready")
      .in("signal_key", keys);

    if (error) {
      logger.error("Failed to fetch existing signal state", error);
      return map;
    }

    for (const row of data ?? []) {
      map.set(row.signal_key, row as ExistingSignalState);
    }

    return map;
  }

  async getStrategyConfig(exchange: string): Promise<StrategyConfigSnapshot | null> {
    if (!this.client) return null;

    const { data, error } = await this.db
      .from("strategy_configs")
      .select("strategy_id, enabled")
      .eq("exchange", exchange);

    if (error) {
      logger.error("Failed to read strategy config state", error);
      return null;
    }

    const enabledIds = new Set<string>();
    const disabledIds = new Set<string>();
    for (const row of data ?? []) {
      if (row.enabled) {
        enabledIds.add(row.strategy_id as string);
      } else {
        disabledIds.add(row.strategy_id as string);
      }
    }

    return {
      hasConfig: Boolean((data ?? []).length),
      enabledIds,
      disabledIds,
    };
  }

  async upsertSignals(signals: NormalizedSignal[], seenAtIso: string): Promise<void> {
    if (!this.client || signals.length === 0) return;

    const rows = signals.map((s) => ({
      signal_key: s.key,
      exchange: s.exchange,
      strategy_id: s.strategyId,
      strategy_name: s.strategyName,
      symbol: s.symbol,
      direction: s.direction,
      phase: s.phase,
      score: s.score,
      is_ready: s.isReady,
      active: true,
      payload: s.payload,
      last_seen_at: seenAtIso,
      updated_at: seenAtIso,
    }));

    const { error } = await this.db.from("signals").upsert(rows, { onConflict: "signal_key" });
    if (error) logger.error("Failed to upsert signals", error);
  }

  async deactivateMissingSignals(exchange: string, activeSignalKeys: string[]): Promise<void> {
    if (!this.client) return;

    const { data, error } = await this.db
      .from("signals")
      .select("signal_key")
      .eq("exchange", exchange)
      .eq("active", true);

    if (error) {
      logger.error("Failed to query active signals for deactivation", error);
      return;
    }

    const activeSet = new Set(activeSignalKeys);
    const stale = (data ?? [])
      .map((r) => r.signal_key)
      .filter((key) => !activeSet.has(key));

    if (stale.length === 0) return;

    const { error: updateError } = await this.db
      .from("signals")
      .update({ active: false, updated_at: new Date().toISOString() })
      .in("signal_key", stale);

    if (updateError) {
      logger.error("Failed to deactivate stale signals", updateError);
      return;
    }

    logger.info("Deactivated stale signals", { count: stale.length });
  }

  async insertSignalEvents(events: SignalEventInput[]): Promise<void> {
    if (!this.client || events.length === 0) return;

    const rows = events.map((e) => ({
      exchange: e.exchange,
      signal_key: e.signalKey,
      strategy_id: e.strategyId,
      event_type: e.eventType,
      message: e.message,
      payload: e.payload ?? {},
    }));

    const { error } = await this.db.from("signal_events").insert(rows);
    if (error) logger.error("Failed to insert signal events", error);
  }

  async upsertMarketState(rows: MarketStateRow[]): Promise<void> {
    if (!this.client || rows.length === 0) return;

    const payload = rows.map((r) => ({
      exchange: r.exchange,
      symbol: r.symbol,
      price: r.price,
      change_24h: r.change24h,
      funding_rate: r.fundingRate,
      next_funding_time: r.nextFundingTime,
      open_interest: r.openInterest,
      volume_24h: r.volume24h,
      updated_at: r.updatedAt,
    }));

    const { error } = await this.db.from("market_state").upsert(payload, {
      onConflict: "exchange,symbol",
    });

    if (error) logger.error("Failed to upsert market state", error);
  }

  async getStatusSnapshot(exchange: string, runnerName: string): Promise<RunnerStatusSnapshot> {
    if (!this.client) {
      return {
        exchange: exchange as RunnerStatusSnapshot["exchange"],
        runnerName,
        lastHeartbeat: null,
        status: null,
        lastError: null,
        lastRunAt: null,
        lastRunDurationMs: null,
        readyCount: 0,
        signalCount: 0,
      };
    }

    const [{ data: runnerData }, { data: runData }, { count: readyCount }, { count: signalCount }] =
      await Promise.all([
        this.db
          .from("engine_status")
          .select("runner_name, status, last_error, last_heartbeat")
          .eq("exchange", exchange)
          .maybeSingle(),
        this.db
          .from("scanner_runs")
          .select("finished_at, duration_ms")
          .eq("exchange", exchange)
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        this.db
          .from("signals")
          .select("signal_key", { count: "exact", head: true })
          .eq("exchange", exchange)
          .eq("active", true)
          .eq("is_ready", true),
        this.db
          .from("signals")
          .select("signal_key", { count: "exact", head: true })
          .eq("exchange", exchange)
          .eq("active", true),
      ]);

    return {
      exchange: exchange as RunnerStatusSnapshot["exchange"],
      runnerName: (runnerData?.runner_name as string) ?? runnerName,
      lastHeartbeat: (runnerData?.last_heartbeat as string | null) ?? null,
      status: (runnerData?.status as string | null) ?? null,
      lastError: (runnerData?.last_error as string | null) ?? null,
      lastRunAt: (runData?.finished_at as string | null) ?? null,
      lastRunDurationMs: (runData?.duration_ms as number | null) ?? null,
      readyCount: readyCount ?? 0,
      signalCount: signalCount ?? 0,
    };
  }

  async getReadySignals(exchange: string, limit: number): Promise<Array<{ symbol: string; strategy: string; phase: string; score: number }>> {
    if (!this.client) return [];

    const { data, error } = await this.db
      .from("signals")
      .select("symbol, strategy_name, phase, score")
      .eq("exchange", exchange)
      .eq("active", true)
      .eq("is_ready", true)
      .order("score", { ascending: false })
      .limit(limit);

    if (error) {
      logger.error("Failed to query ready signals", error);
      return [];
    }

    return (data ?? []).map((row) => ({
      symbol: row.symbol,
      strategy: row.strategy_name,
      phase: row.phase,
      score: Number(row.score ?? 0),
    }));
  }
}
