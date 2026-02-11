import { config, hasTelegramConfig } from "../config/env.js";
import type { ExistingSetupState, NormalizedSetup } from "../domain/types.js";
import { buildSetupEvents } from "../engine/orchestrator.js";
import { logger } from "../lib/logger.js";
import { formatPacificDateTime } from "../lib/time.js";
import { formatCloseSetupMessage, formatReadySetupMessage } from "../notifications/strategyTelegramMessages.js";
import { TelegramBot } from "../notifications/telegramBot.js";
import { STRATEGY_IDS } from "../strategies/ids.js";

interface FundingCycleSpec {
  name: string;
  setups: NormalizedSetup[];
  expectedReady: Array<{ key: string; reason: "NEW_READY" | "BECAME_READY" }>;
  expectedCloseKeys: string[];
}

function parseDryRunFlag(): boolean {
  return process.argv.includes("--dry-run");
}

function makeFundingSetup(input: {
  key: string;
  symbol: string;
  phase: string;
  isReady: boolean;
  score: number;
  normalizationOffsetHours?: number;
  closeOffsetHours?: number;
  disqualificationReason?: string | null;
}): NormalizedSetup {
  const now = Date.now();
  const normalizationAt =
    input.normalizationOffsetHours === undefined ? now - 30 * 60 * 1000 : now - input.normalizationOffsetHours * 60 * 60 * 1000;
  const closeDueAt =
    input.closeOffsetHours === undefined ? normalizationAt + 8 * 60 * 60 * 1000 : now + input.closeOffsetHours * 60 * 60 * 1000;

  return {
    key: input.key,
    exchange: "bybit",
    strategyId: STRATEGY_IDS.bybit.funding.ruleI,
    strategyName: "Funding Rule I v7",
    symbol: input.symbol,
    direction: "SHORT",
    phase: input.phase,
    score: input.score,
    isReady: input.isReady,
    payload: {
      normalizationAt,
      closeDueAt,
      pumpBeforeExtreme: 0.012,
      prevSignalGapHours: 2.1,
      fundingRate: -0.0025,
      holdHours: 8,
      leverage: 2,
      notional: 10_000,
      margin: 5_000,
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
  if (actualRows.join("|") !== expectedRows.join("|")) {
    throw new Error(
      `${cycleName}: ready notification mismatch expected=${expectedRows.join(",")} actual=${actualRows.join(",")}`
    );
  }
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

  const cycles: FundingCycleSpec[] = [
    {
      name: "cycle-1-watching",
      setups: [
        makeFundingSetup({
          key: "mock:funding:watch:alpha",
          symbol: "ALPHAUSDT",
          phase: "WATCHING",
          isReady: false,
          score: 32,
          closeOffsetHours: 8,
        }),
      ],
      expectedReady: [],
      expectedCloseKeys: [],
    },
    {
      name: "cycle-2-ready",
      setups: [
        makeFundingSetup({
          key: "mock:funding:watch:alpha",
          symbol: "ALPHAUSDT",
          phase: "READY",
          isReady: true,
          score: 100,
          normalizationOffsetHours: 0.1,
          closeOffsetHours: 7.9,
        }),
      ],
      expectedReady: [{ key: "mock:funding:watch:alpha", reason: "BECAME_READY" }],
      expectedCloseKeys: [],
    },
    {
      name: "cycle-3-holding",
      setups: [
        makeFundingSetup({
          key: "mock:funding:watch:alpha",
          symbol: "ALPHAUSDT",
          phase: "HOLDING",
          isReady: false,
          score: 82,
          normalizationOffsetHours: 4,
          closeOffsetHours: 4,
        }),
      ],
      expectedReady: [],
      expectedCloseKeys: [],
    },
    {
      name: "cycle-4-ready-close",
      setups: [
        makeFundingSetup({
          key: "mock:funding:watch:alpha",
          symbol: "ALPHAUSDT",
          phase: "READY_CLOSE",
          isReady: false,
          score: 95,
          normalizationOffsetHours: 8.1,
          closeOffsetHours: -0.1,
        }),
      ],
      expectedReady: [],
      expectedCloseKeys: ["mock:funding:watch:alpha"],
    },
    {
      name: "cycle-5-closed",
      setups: [
        makeFundingSetup({
          key: "mock:funding:watch:alpha",
          symbol: "ALPHAUSDT",
          phase: "CLOSED",
          isReady: false,
          score: 90,
          normalizationOffsetHours: 8.5,
          closeOffsetHours: -0.5,
        }),
      ],
      expectedReady: [],
      expectedCloseKeys: [],
    },
  ];

  if (!dryRun) {
    await bot.sendMessage(
      [
        "🧪 <b>Funding Mock Trigger Test Started</b>",
        `Runner: <b>${config.runnerName}</b>`,
        `Exchange: <b>${config.exchange.toUpperCase()}</b>`,
        `Time (PT): ${formatPacificDateTime(new Date())}`,
      ].join("\n")
    );
  }

  let existingMap = new Map<string, ExistingSetupState>();
  let alertsSent = 0;

  for (const cycle of cycles) {
    const { readyNotifications } = buildSetupEvents(config.exchange, cycle.setups, existingMap);
    const actualReady = readyNotifications.map((item) => ({ key: item.setup.key, reason: item.reason }));
    assertCycle(cycle.name, actualReady, cycle.expectedReady);

    const closeSetups = cycle.setups.filter((setup) => setup.phase === "READY_CLOSE");
    const actualCloseKeys = closeSetups.map((setup) => setup.key).sort();
    const expectedCloseKeys = [...cycle.expectedCloseKeys].sort();
    if (actualCloseKeys.join("|") !== expectedCloseKeys.join("|")) {
      throw new Error(
        `${cycle.name}: close setup mismatch expected=${expectedCloseKeys.join(",")} actual=${actualCloseKeys.join(",")}`
      );
    }

    for (const notification of readyNotifications) {
      if (!dryRun) {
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
                { text: "Filled", callbackData: "exec:mock:filled" },
                { text: "Not Filled", callbackData: "exec:mock:not_filled" },
              ],
            ],
          }
        );
        if (messageId !== null) alertsSent += 1;
      }
    }

    for (const closeSetup of closeSetups) {
      if (!dryRun) {
        const messageId = await bot.sendMessage(
          formatCloseSetupMessage({
            exchange: config.exchange,
            setup: closeSetup,
          })
        );
        if (messageId !== null) alertsSent += 1;
      }
    }

    existingMap = toExistingMap(cycle.setups);
  }

  logger.info("Funding mock trigger validation completed", {
    cycles: cycles.length,
    alertsSent,
    dryRun,
  });

  if (!dryRun) {
    await bot.sendMessage(
      [
        "✅ <b>Funding Mock Trigger Test Completed</b>",
        `Cycles: <b>${cycles.length}</b>`,
        `Alerts sent: <b>${alertsSent}</b>`,
        `Time (PT): ${formatPacificDateTime(new Date())}`,
      ].join("\n")
    );
  }
}

void main().catch((error) => {
  logger.error("Funding mock trigger test failed", error);
  process.exitCode = 1;
});
