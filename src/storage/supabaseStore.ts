import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  ExistingSetupState,
  MarketStateRow,
  NormalizedSetup,
  RunnerStatusSnapshot,
  ScanRunInput,
} from "../domain/types.js";
import { logger } from "../lib/logger.js";

interface SetupEventInput {
  exchange: string;
  setupKey: string;
  strategyId: string;
  eventType: "NEW" | "PHASE_CHANGE" | "READY";
  message: string;
  payload?: Record<string, unknown>;
}

interface ExecutionDecisionDefaultInput {
  decisionId: string;
  exchange: string;
  setupKey: string;
  strategyId: string;
  symbol: string;
  phase: string;
  runnerName: string;
  decisionReason?: string;
  telegramChatId?: string;
  telegramMessageId?: number | null;
}

export interface PendingExecutionPrompt {
  decisionId: string;
  setup: NormalizedSetup;
}

export interface ActiveTrackedSetup {
  key: string;
  exchange: NormalizedSetup["exchange"];
  strategyId: string;
  strategyName: string;
  symbol: string;
  direction: "SHORT" | "LONG";
  phase: string;
  score: number;
  isReady: boolean;
  payload: Record<string, unknown>;
  updatedAt: string;
}

export interface ChatPosition {
  key: string;
  symbol: string;
  strategyId: string;
  strategyName: string;
  phase: string;
  payload: Record<string, unknown>;
  updatedAt: string;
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
      signal_count: run.setupCount,
      ready_count: run.readySetupCount,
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

  async getExistingSetups(keys: string[]): Promise<Map<string, ExistingSetupState>> {
    const map = new Map<string, ExistingSetupState>();
    if (!this.client || keys.length === 0) return map;

    const { data, error } = await this.db
      .from("signals")
      .select("signal_key, phase, is_ready")
      .in("signal_key", keys);

    if (error) {
      logger.error("Failed to fetch existing setup state", error);
      return map;
    }

    for (const row of data ?? []) {
      map.set(row.signal_key, row as ExistingSetupState);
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

  async getTrackerState(exchange: string, trackerKey: string): Promise<Record<string, unknown> | null> {
    if (!this.client) return null;

    const { data, error } = await this.db
      .from("strategy_trackers")
      .select("state")
      .eq("exchange", exchange)
      .eq("tracker_key", trackerKey)
      .maybeSingle();

    if (error) {
      logger.error("Failed to read strategy tracker state", error);
      return null;
    }

    return (data?.state as Record<string, unknown> | null) ?? null;
  }

  async upsertTrackerState(exchange: string, trackerKey: string, state: Record<string, unknown>): Promise<void> {
    if (!this.client) return;

    const { error } = await this.db.from("strategy_trackers").upsert(
      {
        exchange,
        tracker_key: trackerKey,
        state,
      },
      { onConflict: "exchange,tracker_key" }
    );

    if (error) {
      logger.error("Failed to upsert strategy tracker state", error);
    }
  }

  async upsertSetups(setups: NormalizedSetup[], seenAtIso: string): Promise<void> {
    if (!this.client || setups.length === 0) return;

    const rows = setups.map((s) => ({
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
    if (error) logger.error("Failed to upsert setups", error);
  }

  async deactivateMissingSetups(exchange: string, activeSetupKeys: string[]): Promise<void> {
    if (!this.client) return;

    const { data, error } = await this.db
      .from("signals")
      .select("signal_key")
      .eq("exchange", exchange)
      .eq("active", true);

    if (error) {
      logger.error("Failed to query active setups for deactivation", error);
      return;
    }

    const activeSet = new Set(activeSetupKeys);
    const stale = (data ?? [])
      .map((r) => r.signal_key)
      .filter((key) => !activeSet.has(key));

    if (stale.length === 0) return;

    const { error: updateError } = await this.db
      .from("signals")
      .update({ active: false, updated_at: new Date().toISOString() })
      .in("signal_key", stale);

    if (updateError) {
      logger.error("Failed to deactivate stale setups", updateError);
      return;
    }

    logger.info("Deactivated stale setups", { count: stale.length });
  }

  async insertSetupEvents(events: SetupEventInput[]): Promise<void> {
    if (!this.client || events.length === 0) return;

    const rows = events.map((e) => ({
      exchange: e.exchange,
      signal_key: e.setupKey,
      strategy_id: e.strategyId,
      event_type: e.eventType,
      message: e.message,
      payload: e.payload ?? {},
    }));

    const { error } = await this.db.from("signal_events").insert(rows);
    if (error) logger.error("Failed to insert setup events", error);
  }

  async recordExecutionDecisionDefault(input: ExecutionDecisionDefaultInput): Promise<void> {
    if (!this.client) return;

    const { error } = await this.db.from("setup_execution_decisions").insert({
      id: input.decisionId,
      exchange: input.exchange,
      setup_key: input.setupKey,
      strategy_id: input.strategyId,
      symbol: input.symbol,
      phase: input.phase,
      runner_name: input.runnerName,
      decision: "not_filled",
      decision_source: "default_no_reply",
      decision_reason: input.decisionReason ?? null,
      telegram_chat_id: input.telegramChatId ?? null,
      telegram_message_id: input.telegramMessageId ?? null,
      decided_at: new Date().toISOString(),
    });

    if (error) {
      logger.error("Failed to insert default execution decision", error);
    }
  }

  async updateExecutionDecision(input: {
    decisionId: string;
    decision: "filled" | "not_filled";
    telegramChatId?: string;
    telegramMessageId?: number;
    telegramUserId?: number;
  }): Promise<boolean> {
    if (!this.client) return false;

    const { data, error } = await this.db
      .from("setup_execution_decisions")
      .update({
        decision: input.decision,
        decision_source: "telegram_button",
        telegram_chat_id: input.telegramChatId ?? null,
        telegram_message_id: input.telegramMessageId ?? null,
        telegram_user_id: input.telegramUserId ?? null,
        decided_at: new Date().toISOString(),
      })
      .eq("id", input.decisionId)
      .select("id")
      .limit(1);

    if (error) {
      logger.error("Failed to update execution decision", error);
      return false;
    }

    return (data ?? []).length > 0;
  }

  async getPendingExecutionPrompts(exchange: string, limit: number): Promise<PendingExecutionPrompt[]> {
    if (!this.client) return [];

    const { data: decisionRows, error: decisionError } = await this.db
      .from("setup_execution_decisions")
      .select("id, setup_key, created_at")
      .eq("exchange", exchange)
      .eq("decision", "not_filled")
      .eq("decision_source", "default_no_reply")
      .order("created_at", { ascending: false })
      .limit(Math.max(limit * 5, 20));

    if (decisionError) {
      logger.error("Failed to query pending execution decisions", decisionError);
      return [];
    }

    const latestDecisionBySetup = new Map<string, string>();
    for (const row of decisionRows ?? []) {
      const setupKey = row.setup_key as string;
      if (!setupKey || latestDecisionBySetup.has(setupKey)) continue;
      latestDecisionBySetup.set(setupKey, row.id as string);
    }

    const setupKeys = Array.from(latestDecisionBySetup.keys());
    if (setupKeys.length === 0) return [];

    const { data: setupRows, error: setupError } = await this.db
      .from("signals")
      .select("signal_key, exchange, strategy_id, strategy_name, symbol, direction, phase, score, payload, is_ready, active")
      .eq("exchange", exchange)
      .eq("active", true)
      .eq("is_ready", true)
      .in("signal_key", setupKeys);

    if (setupError) {
      logger.error("Failed to query refreshable setups", setupError);
      return [];
    }

    const setupByKey = new Map<string, (typeof setupRows)[number]>();
    for (const row of setupRows ?? []) {
      const setupKey = row.signal_key as string;
      if (!setupKey) continue;
      setupByKey.set(setupKey, row);
    }

    const results: PendingExecutionPrompt[] = [];
    for (const setupKey of setupKeys) {
      if (results.length >= limit) break;
      const setupRow = setupByKey.get(setupKey);
      if (!setupRow) continue;

      const payload = (setupRow.payload as Record<string, unknown> | null) ?? {};
      const hoursSinceListing = payload.hoursSinceListing;
      const entryWindowEnd = payload.entryWindowEnd;
      if (typeof hoursSinceListing === "number" && typeof entryWindowEnd === "number" && hoursSinceListing > entryWindowEnd) {
        continue;
      }

      const decisionId = latestDecisionBySetup.get(setupKey);
      if (!decisionId) continue;

      results.push({
        decisionId,
        setup: {
          key: setupKey,
          exchange: setupRow.exchange as NormalizedSetup["exchange"],
          strategyId: setupRow.strategy_id as string,
          strategyName: setupRow.strategy_name as string,
          symbol: setupRow.symbol as string,
          direction: (setupRow.direction as "SHORT" | "LONG") ?? "SHORT",
          phase: setupRow.phase as string,
          score: Number(setupRow.score ?? 0),
          isReady: true,
          payload,
        },
      });
    }

    return results;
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
        readySetupCount: 0,
        setupCount: 0,
      };
    }

    const [{ data: runnerData }, { data: runData }, { count: readySetupCount }, { count: setupCount }] =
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
      readySetupCount: readySetupCount ?? 0,
      setupCount: setupCount ?? 0,
    };
  }

  async getReadySetups(exchange: string, limit: number): Promise<Array<{ symbol: string; strategy: string; phase: string; score: number }>> {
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
      logger.error("Failed to query ready setups", error);
      return [];
    }

    return (data ?? []).map((row) => ({
      symbol: row.symbol,
      strategy: row.strategy_name,
      phase: row.phase,
      score: Number(row.score ?? 0),
    }));
  }

  async getActiveTrackedSetups(input: {
    exchange: string;
    strategyIds?: string[];
    limit: number;
  }): Promise<ActiveTrackedSetup[]> {
    if (!this.client) return [];

    let query = this.db
      .from("signals")
      .select(
        "signal_key, exchange, strategy_id, strategy_name, symbol, direction, phase, score, payload, is_ready, updated_at"
      )
      .eq("exchange", input.exchange)
      .eq("active", true)
      .order("updated_at", { ascending: false })
      .limit(input.limit);

    if (input.strategyIds && input.strategyIds.length > 0) {
      query = query.in("strategy_id", input.strategyIds);
    }

    const { data, error } = await query;
    if (error) {
      logger.error("Failed to query active tracked setups", error);
      return [];
    }

    return (data ?? []).map((row) => ({
      key: row.signal_key as string,
      exchange: row.exchange as NormalizedSetup["exchange"],
      strategyId: row.strategy_id as string,
      strategyName: row.strategy_name as string,
      symbol: row.symbol as string,
      direction: (row.direction as "SHORT" | "LONG") ?? "SHORT",
      phase: row.phase as string,
      score: Number(row.score ?? 0),
      isReady: Boolean(row.is_ready),
      payload: ((row.payload as Record<string, unknown> | null) ?? {}) as Record<string, unknown>,
      updatedAt: row.updated_at as string,
    }));
  }

  async getPositionsForMember(input: {
    exchange: string;
    chatId: string;
    userId: number;
    limit: number;
  }): Promise<ChatPosition[]> {
    if (!this.client) return [];

    const { data: decisionRows, error: decisionError } = await this.db
      .from("setup_execution_decisions")
      .select("setup_key, decided_at")
      .eq("exchange", input.exchange)
      .eq("telegram_chat_id", input.chatId)
      .eq("telegram_user_id", input.userId)
      .eq("decision", "filled")
      .order("decided_at", { ascending: false })
      .limit(Math.max(input.limit * 10, 50));

    if (decisionError) {
      logger.error("Failed to query chat positions from execution decisions", decisionError);
      return [];
    }

    const setupKeys = Array.from(
      new Set((decisionRows ?? []).map((row) => row.setup_key as string).filter(Boolean))
    );
    if (setupKeys.length === 0) return [];

    const positionPhases = [
      "HOLDING_LEG1",
      "HOLDING_LEG1_LEG2",
      "HOLDING_S7",
      "READY",
      "HOLDING",
      "READY_CLOSE",
      "CLOSED",
    ];

    const { data: setupRows, error: setupError } = await this.db
      .from("signals")
      .select("signal_key, symbol, strategy_id, strategy_name, phase, payload, updated_at")
      .eq("exchange", input.exchange)
      .eq("active", true)
      .in("signal_key", setupKeys)
      .in("phase", positionPhases)
      .order("updated_at", { ascending: false })
      .limit(input.limit);

    if (setupError) {
      logger.error("Failed to query chat positions from signals", setupError);
      return [];
    }

    return (setupRows ?? []).map((row) => ({
      key: row.signal_key as string,
      symbol: row.symbol as string,
      strategyId: row.strategy_id as string,
      strategyName: row.strategy_name as string,
      phase: row.phase as string,
      payload: ((row.payload as Record<string, unknown> | null) ?? {}) as Record<string, unknown>,
      updatedAt: row.updated_at as string,
    }));
  }
}
