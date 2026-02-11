import { randomUUID } from "node:crypto";
import { config, hasTelegramConfig } from "../config/env.js";
import type { ExistingSetupState, NormalizedSetup } from "../domain/types.js";
import { buildSetupEvents } from "../engine/orchestrator.js";
import { formatPacificDateTime } from "../lib/time.js";
import { logger } from "../lib/logger.js";
import { TelegramBot } from "../notifications/telegramBot.js";
import { formatCloseSetupMessage, formatReadySetupMessage } from "../notifications/strategyTelegramMessages.js";
import { formatWatchingFlowMessage } from "../notifications/watchingFlowMessage.js";
import { resolveWatchingCheckpointLabel } from "../strategies/nextAlert.js";
import type { ActiveTrackedSetup } from "../storage/supabaseStore.js";

interface CycleSpec {
  name: string;
  setups: NormalizedSetup[];
  expectedReady: Array<{ key: string; reason: "NEW_READY" | "BECAME_READY" }>;
  expectedCloseKeys: string[];
}

function makeSetup(input: {
  key: string;
  symbol: string;
  phase: string;
  isReady: boolean;
  score: number;
  strategyId?: string;
  strategyName?: string;
  launchTime?: number;
  entryHour?: number;
  entryWindowEnd?: number;
  holdHours?: number;
  disqualificationReason?: string;
}): NormalizedSetup {
  const now = Date.now();
  const isS7 = (input.strategyId ?? "").includes("s7-pumpdump");
  const launchTime = input.launchTime ?? now - (isS7 ? 8 : 4) * 60 * 60 * 1000;
  const entryHour = input.entryHour ?? (isS7 ? 8 : 4);
  const entryWindowEnd = input.entryWindowEnd ?? (entryHour === 8 ? 12 : 8);
  const holdHours = input.holdHours ?? 14 * 24;
  const hoursSinceListing = (now - launchTime) / 3_600_000;

  return {
    key: input.key,
    exchange: "bybit",
    strategyId: input.strategyId ?? "bybit:new-listing:red4h-hivol:v2",
    strategyName: input.strategyName ?? "New Listing Red4h+HiVol",
    symbol: input.symbol,
    direction: "SHORT",
    phase: input.phase,
    score: input.score,
    isReady: input.isReady,
    payload: {
      launchTime,
      entryHour,
      entryWindowEnd,
      hoursSinceListing,
      holdHours,
      exitHoursFromListing: entryHour + holdHours,
      disqualificationReason: input.disqualificationReason ?? null,
      generatedAt: new Date(now).toISOString(),
    },
  };
}

function toExistingMap(setups: NormalizedSetup[]): Map<string, ExistingSetupState> {
  const map = new Map<string, ExistingSetupState>();
  for (const setup of setups) {
    map.set(setup.key, {
      signal_key: setup.key,
      phase: setup.phase,
      is_ready: setup.isReady,
    });
  }
  return map;
}

function assertCycle(
  cycleName: string,
  actual: Array<{ key: string; reason: "NEW_READY" | "BECAME_READY" }>,
  expected: Array<{ key: string; reason: "NEW_READY" | "BECAME_READY" }>
): void {
  const normalize = (rows: Array<{ key: string; reason: "NEW_READY" | "BECAME_READY" }>): string[] =>
    rows.map((row) => `${row.key}|${row.reason}`).sort();
  const actualRows = normalize(actual);
  const expectedRows = normalize(expected);
  if (actualRows.length !== expectedRows.length) {
    throw new Error(
      `${cycleName}: expected ${expectedRows.length} ready notifications, got ${actualRows.length}. expected=${expectedRows.join(",")} actual=${actualRows.join(",")}`
    );
  }
  for (let i = 0; i < expectedRows.length; i += 1) {
    if (actualRows[i] !== expectedRows[i]) {
      throw new Error(
        `${cycleName}: ready notifications mismatch. expected=${expectedRows.join(",")} actual=${actualRows.join(",")}`
      );
    }
  }
}

function parseDryRunFlag(): boolean {
  return process.argv.includes("--dry-run");
}

function toActiveTrackedSetup(setup: NormalizedSetup, updatedAt: string): ActiveTrackedSetup {
  return {
    key: setup.key,
    exchange: setup.exchange,
    strategyId: setup.strategyId,
    strategyName: setup.strategyName,
    symbol: setup.symbol,
    direction: setup.direction,
    phase: setup.phase,
    score: setup.score,
    isReady: setup.isReady,
    payload: setup.payload,
    updatedAt,
  };
}

function formatWatchingSnapshot(setups: NormalizedSetup[]): string {
  const now = Date.now();
  return formatWatchingFlowMessage(
    setups.map((setup) => {
      const tracked = toActiveTrackedSetup(setup, new Date(now).toISOString());
      return {
        symbol: setup.symbol,
        phase: setup.phase,
        nextAlert: resolveWatchingCheckpointLabel(tracked, now),
      };
    })
  );
}

async function main(): Promise<void> {
  const dryRun = parseDryRunFlag();
  const bot = new TelegramBot({
    token: config.telegramBotToken,
    chatId: config.telegramChatId,
  });

  if (!dryRun && !hasTelegramConfig()) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID");
  }

  const now = Date.now();
  const sharedWatchingFlowSetups = (): NormalizedSetup[] => [
    makeSetup({
      key: "mock:flow-watch:omega",
      symbol: "OMEGAUSDT",
      phase: "WATCHING",
      isReady: false,
      score: 30,
      launchTime: now - Math.floor(2.6 * 60 * 60 * 1000),
      entryHour: 4,
    }),
    makeSetup({
      key: "mock:flow-leg1:aurora",
      symbol: "AURORAUSDT",
      phase: "READY_LEG1",
      isReady: true,
      score: 100,
      launchTime: now - Math.floor(4.02 * 60 * 60 * 1000),
      entryHour: 4,
    }),
    makeSetup({
      key: "mock:flow-leg2:bravo",
      symbol: "BRAVOUSDT",
      phase: "READY_LEG2",
      isReady: true,
      score: 100,
      launchTime: now - Math.floor(8.03 * 60 * 60 * 1000),
      entryHour: 8,
    }),
    makeSetup({
      key: "mock:flow-s7:cosmo",
      symbol: "COSMOUSDT",
      phase: "READY_S7",
      isReady: true,
      score: 100,
      strategyId: "bybit:new-listing:s7-pumpdump:v2",
      strategyName: "New Listing S7 PumpDump",
      launchTime: now - Math.floor(8.01 * 60 * 60 * 1000),
      entryHour: 8,
    }),
    makeSetup({
      key: "mock:flow-closed:legacy",
      symbol: "LEGACYUSDT",
      phase: "CLOSED",
      isReady: false,
      score: 90,
      launchTime: now - Math.floor(15.0 * 24 * 60 * 60 * 1000),
      entryHour: 4,
    }),
  ];

  const cycleSpecs: CycleSpec[] = [
    {
      name: "cycle-1-baseline-mixed-stages",
      setups: [
        ...sharedWatchingFlowSetups(),
        makeSetup({
          key: "mock:espusdt:red4h",
          symbol: "ESPUSDT",
          phase: "WATCHING",
          isReady: false,
          score: 33,
          launchTime: now - Math.floor(3.2 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:zamausdt:s7",
          symbol: "ZAMAUSDT",
          phase: "SKIPPED",
          isReady: false,
          score: 30,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(9.1 * 60 * 60 * 1000),
          entryHour: 8,
          disqualificationReason: "ret_8h not negative at 8h checkpoint",
        }),
        makeSetup({
          key: "mock:alphausdt:red4h",
          symbol: "ALPHAUSDT",
          phase: "HOLDING_LEG1",
          isReady: false,
          score: 78,
          launchTime: now - Math.floor(8.9 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:betausdt:s7",
          symbol: "BETAUSDT",
          phase: "HOLDING_S7",
          isReady: false,
          score: 80,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(16.4 * 60 * 60 * 1000),
          entryHour: 8,
        }),
        makeSetup({
          key: "mock:gammausdt:red4h",
          symbol: "GAMMAUSDT",
          phase: "HOLDING_LEG1_LEG2",
          isReady: false,
          score: 84,
          launchTime: now - Math.floor(40.5 * 60 * 60 * 1000),
          entryHour: 4,
        }),
      ],
      expectedReady: [
        { key: "mock:flow-leg1:aurora", reason: "NEW_READY" },
        { key: "mock:flow-leg2:bravo", reason: "NEW_READY" },
        { key: "mock:flow-s7:cosmo", reason: "NEW_READY" },
      ],
      expectedCloseKeys: [],
    },
    {
      name: "cycle-2-leg1-became-ready",
      setups: [
        ...sharedWatchingFlowSetups(),
        makeSetup({
          key: "mock:espusdt:red4h",
          symbol: "ESPUSDT",
          phase: "READY_LEG1",
          isReady: true,
          score: 100,
          launchTime: now - Math.floor(4.03 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:zamausdt:s7",
          symbol: "ZAMAUSDT",
          phase: "SKIPPED",
          isReady: false,
          score: 30,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(9.2 * 60 * 60 * 1000),
          entryHour: 8,
          disqualificationReason: "max_pump_4h threshold unmet",
        }),
        makeSetup({
          key: "mock:alphausdt:red4h",
          symbol: "ALPHAUSDT",
          phase: "HOLDING_LEG1",
          isReady: false,
          score: 78,
          launchTime: now - Math.floor(9.0 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:betausdt:s7",
          symbol: "BETAUSDT",
          phase: "HOLDING_S7",
          isReady: false,
          score: 80,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(16.5 * 60 * 60 * 1000),
          entryHour: 8,
        }),
        makeSetup({
          key: "mock:gammausdt:red4h",
          symbol: "GAMMAUSDT",
          phase: "HOLDING_LEG1_LEG2",
          isReady: false,
          score: 84,
          launchTime: now - Math.floor(40.6 * 60 * 60 * 1000),
          entryHour: 4,
        }),
      ],
      expectedReady: [{ key: "mock:espusdt:red4h", reason: "BECAME_READY" }],
      expectedCloseKeys: [],
    },
    {
      name: "cycle-3-leg2-became-ready",
      setups: [
        ...sharedWatchingFlowSetups(),
        makeSetup({
          key: "mock:espusdt:red4h",
          symbol: "ESPUSDT",
          phase: "HOLDING_LEG1",
          isReady: false,
          score: 78,
          launchTime: now - Math.floor(5.0 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:alphausdt:red4h",
          symbol: "ALPHAUSDT",
          phase: "READY_LEG2",
          isReady: true,
          score: 100,
          launchTime: now - Math.floor(8.05 * 60 * 60 * 1000),
          entryHour: 8,
        }),
        makeSetup({
          key: "mock:betausdt:s7",
          symbol: "BETAUSDT",
          phase: "HOLDING_S7",
          isReady: false,
          score: 80,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(16.6 * 60 * 60 * 1000),
          entryHour: 8,
        }),
        makeSetup({
          key: "mock:gammausdt:red4h",
          symbol: "GAMMAUSDT",
          phase: "HOLDING_LEG1_LEG2",
          isReady: false,
          score: 84,
          launchTime: now - Math.floor(40.7 * 60 * 60 * 1000),
          entryHour: 4,
        }),
      ],
      expectedReady: [{ key: "mock:alphausdt:red4h", reason: "BECAME_READY" }],
      expectedCloseKeys: [],
    },
    {
      name: "cycle-4-new-ready-s7",
      setups: [
        ...sharedWatchingFlowSetups(),
        makeSetup({
          key: "mock:espusdt:red4h",
          symbol: "ESPUSDT",
          phase: "HOLDING_LEG1",
          isReady: false,
          score: 78,
          launchTime: now - Math.floor(6.0 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:deltausdt:s7",
          symbol: "DELTAUSDT",
          phase: "READY_S7",
          isReady: true,
          score: 100,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(8.02 * 60 * 60 * 1000),
          entryHour: 8,
        }),
        makeSetup({
          key: "mock:gammausdt:red4h",
          symbol: "GAMMAUSDT",
          phase: "HOLDING_LEG1_LEG2",
          isReady: false,
          score: 84,
          launchTime: now - Math.floor(40.8 * 60 * 60 * 1000),
          entryHour: 4,
        }),
      ],
      expectedReady: [{ key: "mock:deltausdt:s7", reason: "NEW_READY" }],
      expectedCloseKeys: [],
    },
    {
      name: "cycle-5-ready-close",
      setups: [
        ...sharedWatchingFlowSetups(),
        makeSetup({
          key: "mock:gammausdt:red4h",
          symbol: "GAMMAUSDT",
          phase: "READY_CLOSE",
          isReady: false,
          score: 100,
          launchTime: now - Math.floor(14.03 * 24 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:deltausdt:s7",
          symbol: "DELTAUSDT",
          phase: "HOLDING_S7",
          isReady: false,
          score: 80,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(10.0 * 60 * 60 * 1000),
          entryHour: 8,
        }),
      ],
      expectedReady: [],
      expectedCloseKeys: ["mock:gammausdt:red4h"],
    },
    {
      name: "cycle-6-steady-state-no-duplicates",
      setups: [
        ...sharedWatchingFlowSetups(),
        makeSetup({
          key: "mock:espusdt:red4h",
          symbol: "ESPUSDT",
          phase: "HOLDING_LEG1",
          isReady: false,
          score: 78,
          launchTime: now - Math.floor(7.1 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:alphausdt:red4h",
          symbol: "ALPHAUSDT",
          phase: "HOLDING_LEG1_LEG2",
          isReady: false,
          score: 84,
          launchTime: now - Math.floor(11.1 * 60 * 60 * 1000),
          entryHour: 4,
        }),
        makeSetup({
          key: "mock:deltausdt:s7",
          symbol: "DELTAUSDT",
          phase: "HOLDING_S7",
          isReady: false,
          score: 80,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(11.0 * 60 * 60 * 1000),
          entryHour: 8,
        }),
        makeSetup({
          key: "mock:zamausdt:s7",
          symbol: "ZAMAUSDT",
          phase: "SKIPPED",
          isReady: false,
          score: 30,
          strategyId: "bybit:new-listing:s7-pumpdump:v2",
          strategyName: "New Listing S7 PumpDump",
          launchTime: now - Math.floor(13.4 * 60 * 60 * 1000),
          entryHour: 8,
          disqualificationReason: "max_pump_4h threshold unmet",
        }),
      ],
      expectedReady: [],
      expectedCloseKeys: [],
    },
  ];

  let existingMap = new Map<string, ExistingSetupState>();
  const sentMessageIds: number[] = [];

  if (!dryRun) {
    const startMsgId = await bot.sendMessage(
      `🧪 <b>Mock Trigger Test Started</b>\nRunner: <b>${config.runnerName}</b>\nExchange: <b>${config.exchange.toUpperCase()}</b>\nTime (PT): ${formatPacificDateTime(new Date())}`
    );
    if (startMsgId !== null) sentMessageIds.push(startMsgId);
  }

  for (const cycle of cycleSpecs) {
    const { readyNotifications } = buildSetupEvents(config.exchange, cycle.setups, existingMap);
    const actualReady = readyNotifications.map((item) => ({ key: item.setup.key, reason: item.reason }));
    assertCycle(cycle.name, actualReady, cycle.expectedReady);

    const closeSetups = cycle.setups.filter((setup) => setup.phase === "READY_CLOSE");
    const actualCloseKeys = closeSetups.map((setup) => setup.key).sort();
    const expectedCloseKeys = [...cycle.expectedCloseKeys].sort();
    if (actualCloseKeys.join("|") !== expectedCloseKeys.join("|")) {
      throw new Error(
        `${cycle.name}: close setup mismatch. expected=${expectedCloseKeys.join(",")} actual=${actualCloseKeys.join(",")}`
      );
    }

    for (const notification of readyNotifications) {
      if (!dryRun) {
        await bot.sendMessage(formatWatchingSnapshot(cycle.setups));

        const decisionId = randomUUID();
        const messageId = await bot.sendMessage(
          formatReadySetupMessage({
            exchange: config.exchange,
            setup: notification.setup,
            reason: notification.reason,
          }),
          undefined,
          {
            inlineKeyboard: [
              [
                { text: "Filled", callbackData: `exec:${decisionId}:filled` },
                { text: "Not Filled", callbackData: `exec:${decisionId}:not_filled` },
              ],
            ],
          }
        );
        if (messageId !== null) sentMessageIds.push(messageId);

        await bot.sendMessage(formatWatchingSnapshot(cycle.setups));
      }
    }

    for (const closeSetup of closeSetups) {
      if (!dryRun) {
        await bot.sendMessage(formatWatchingSnapshot(cycle.setups));

        const messageId = await bot.sendMessage(
          formatCloseSetupMessage({
            exchange: config.exchange,
            setup: closeSetup,
          })
        );
        if (messageId !== null) sentMessageIds.push(messageId);

        await bot.sendMessage(formatWatchingSnapshot(cycle.setups));
      }
    }

    existingMap = toExistingMap(cycle.setups);
  }

  logger.info("Mock trigger validation completed", {
    cycles: cycleSpecs.length,
    messagesSent: sentMessageIds.length,
    dryRun,
  });

  if (!dryRun) {
    await bot.sendMessage(
      `✅ <b>Mock Trigger Test Completed</b>\nCycles: <b>${cycleSpecs.length}</b>\nMessages sent: <b>${sentMessageIds.length}</b>\nTime (PT): ${formatPacificDateTime(new Date())}`
    );
  }
}

void main().catch((error) => {
  logger.error("Mock trigger test failed", error);
  process.exitCode = 1;
});
