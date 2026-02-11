import { config, hasSupabaseConfig, hasTelegramConfig } from "./config/env.js";
import { randomUUID } from "node:crypto";
import { logger } from "./lib/logger.js";
import { SupabaseStore } from "./storage/supabaseStore.js";
import { createSupabaseServiceClient } from "./storage/supabaseClient.js";
import { TelegramBot, type TelegramCallback, type TelegramCommand } from "./notifications/telegramBot.js";
import {
  formatCloseSetupMessage,
  formatNewListingMessage,
  formatReadySetupMessage,
} from "./notifications/strategyTelegramMessages.js";
import { formatWatchingFlowMessage } from "./notifications/watchingFlowMessage.js";
import { BybitFundingPlugin } from "./engine/plugins/bybitFundingPlugin.js";
import { BybitNewListingPlugin } from "./engine/plugins/bybitNewListingPlugin.js";
import { StrategyOrchestrator } from "./engine/orchestrator.js";
import { formatPacificDateTime } from "./lib/time.js";
import {
  listAvailableStrategyStageCatalogs,
  resolveStrategyStageCatalog,
} from "./strategies/stageCatalog.js";
import { resolveNextAlertLabel, resolveWatchingCheckpointLabel } from "./strategies/nextAlert.js";

const supabaseClient = createSupabaseServiceClient();
const store = new SupabaseStore(supabaseClient);

if (!hasSupabaseConfig()) {
  logger.warn("Supabase credentials missing: runner will scan but DB writes are disabled.");
}

const bot = new TelegramBot({
  token: config.telegramBotToken,
  chatId: config.telegramChatId,
});

if (!hasTelegramConfig()) {
  logger.warn("Telegram credentials missing: bot alerts/commands disabled.");
}

const plugins = [new BybitFundingPlugin(), new BybitNewListingPlugin()];
const orchestrator = new StrategyOrchestrator(plugins, store, config.runnerName, config.exchange);

let cycleInProgress = false;

function parseExecutionDecisionData(
  data: string
): { decisionId: string; decision: "filled" | "not_filled" } | null {
  const match = data.match(/^exec:([0-9a-fA-F-]{36}):(filled|not_filled)$/);
  if (!match) return null;
  return {
    decisionId: match[1],
    decision: match[2] as "filled" | "not_filled",
  };
}

async function executeCycle(trigger: "startup" | "interval" | "manual"): Promise<void> {
  if (cycleInProgress) {
    logger.warn("Cycle skipped because previous cycle is still running", { trigger });
    return;
  }

  cycleInProgress = true;
  try {
    logger.info("Starting scan cycle", { trigger, exchange: config.exchange });
    const result = await orchestrator.runCycle();

    if (bot.enabled) {
      for (const event of result.newListingNotifications) {
        const message = formatNewListingMessage({
          exchange: config.exchange,
          setup: event.setup,
        });
        if (message.trim().length > 0) {
          await bot.sendMessage(message);
        }
      }

      for (const event of result.readyNotifications) {
        const decisionId = randomUUID();
        const messageId = await bot.sendMessage(
          formatReadySetupMessage({
            exchange: config.exchange,
            setup: event.setup,
            reason: event.reason,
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

        await store.recordExecutionDecisionDefault({
          decisionId,
          exchange: event.setup.exchange,
          setupKey: event.setup.key,
          strategyId: event.setup.strategyId,
          symbol: event.setup.symbol,
          phase: event.setup.phase,
          runnerName: config.runnerName,
          decisionReason: event.reason,
          telegramChatId: config.telegramChatId,
          telegramMessageId: messageId,
        });
      }

      const closeSetups = result.setups.filter((setup) => setup.phase === "READY_CLOSE");
      for (const setup of closeSetups) {
        await bot.sendMessage(formatCloseSetupMessage({ exchange: config.exchange, setup }));
      }
    }

    logger.info("Cycle finished", {
      trigger,
      setupCount: result.run.setupCount,
      readySetupCount: result.run.readySetupCount,
      durationMs: result.run.durationMs,
    });
  } catch (error) {
    logger.error("Cycle execution failed", error);
  } finally {
    cycleInProgress = false;
  }
}

async function handleTelegramCommand(cmd: TelegramCommand): Promise<void> {
  if (!bot.enabled) return;

  switch (cmd.command) {
    case "ping": {
      await bot.sendMessage("🏓 pong", cmd.chatId);
      return;
    }

    case "status": {
      const status = await store.getStatusSnapshot(config.exchange, config.runnerName);
      const text = [
        `📡 <b>Runner Status</b>`,
        `Runner: <b>${status.runnerName}</b>`,
        `Exchange: <b>${status.exchange.toUpperCase()}</b>`,
        `State: <b>${status.status ?? "unknown"}</b>`,
        `Last heartbeat (PT): ${formatPacificDateTime(status.lastHeartbeat)}`,
        `Last run (PT): ${formatPacificDateTime(status.lastRunAt)}`,
        `Last duration: ${status.lastRunDurationMs ?? "-"} ms`,
        `Setups tracked: <b>${status.setupCount}</b>`,
        `Setups ready: <b>${status.readySetupCount}</b>`,
        `Error: ${status.lastError ?? "none"}`,
      ].join("\n");
      await bot.sendMessage(text, cmd.chatId);
      return;
    }

    case "ready": {
      const ready = await store.getReadySetups(config.exchange, 10);
      if (ready.length === 0) {
        await bot.sendMessage("No READY setups at the moment.", cmd.chatId);
        return;
      }

      const lines = ready.map(
        (r, i) => `${i + 1}. <b>${r.symbol}</b> - ${r.strategy} - ${r.phase} (${r.score.toFixed(0)}%)`
      );

      await bot.sendMessage(`✅ <b>Top READY setups</b>\n${lines.join("\n")}`, cmd.chatId);
      return;
    }

    case "scan": {
      await bot.sendMessage("Manual scan requested. Running now...", cmd.chatId);
      await executeCycle("manual");
      return;
    }

    case "watching": {
      const requestedToken = cmd.args[0];
      const catalog = resolveStrategyStageCatalog(config.exchange, requestedToken);
      if (!catalog) {
        const available = listAvailableStrategyStageCatalogs(config.exchange);
        const supported = available.map((item) => item.aliases[0] ?? item.key).join(", ");
        await bot.sendMessage(
          [
            `No stage catalog found for "${requestedToken ?? "(none)"}".`,
            `Try: /watching ${supported}`,
          ].join("\n"),
          cmd.chatId
        );
        return;
      }

      const tracked = await store.getActiveTrackedSetups({
        exchange: config.exchange,
        strategyIds: catalog.strategyIds,
        limit: 100,
      });
      const visiblePhases = new Set(catalog.watchingSections.map((section) => section.phase));
      const visibleTracked = tracked.filter((setup) => visiblePhases.has(setup.phase));
      const phaseToSectionTitle = Object.fromEntries(
        catalog.watchingSections.map((section) => [section.phase, section.title])
      );
      const sectionOrder = Array.from(new Set(catalog.watchingSections.map((section) => section.title)));
      const message = formatWatchingFlowMessage(
        visibleTracked.map((setup) => ({
          symbol: setup.symbol,
          phase: setup.phase,
          nextAlert: resolveWatchingCheckpointLabel(setup),
        })),
        {
          title: "Watching",
          phaseToSectionTitle,
          sectionOrder,
        }
      );

      await bot.sendMessage(
        [
          `🎯 <b>${catalog.name}</b>`,
          `Exchange: <b>${config.exchange.toUpperCase()}</b>`,
          `Scope: <b>global strategy tracking only</b>`,
          `Tracked coins: <b>${visibleTracked.length}</b>`,
          "",
          message,
        ].join("\n"),
        cmd.chatId
      );
      return;
    }

    case "positions": {
      const positions = await store.getPositionsForMember({
        exchange: config.exchange,
        chatId: cmd.chatId,
        userId: cmd.fromUserId,
        limit: 25,
      });
      if (positions.length === 0) {
        await bot.sendMessage("No active positions found for your member id in this chat.", cmd.chatId);
        return;
      }

      const lines = positions.map(
        (position, index) =>
          `${index + 1}. <b>${position.symbol}</b> | ${position.phase} | ${resolveNextAlertLabel({
            key: position.key,
            exchange: config.exchange,
            strategyId: position.strategyId,
            strategyName: position.strategyName,
            symbol: position.symbol,
            direction: "SHORT",
            phase: position.phase,
            score: 0,
            isReady: false,
            payload: position.payload,
            updatedAt: position.updatedAt,
          })}`
      );

      await bot.sendMessage(
        [
          `📌 <b>Your Positions</b>`,
          `Chat: <code>${cmd.chatId}</code>`,
          `Member: <code>${cmd.fromUserId}</code>`,
          `Count: <b>${positions.length}</b>`,
          "",
          ...lines,
        ].join("\n"),
        cmd.chatId
      );
      return;
    }

    case "refresh": {
      const pending = await store.getPendingExecutionPrompts(config.exchange, 10);
      if (pending.length === 0) {
        await bot.sendMessage("No refreshable READY setups pending confirmation right now.", cmd.chatId);
        return;
      }

      await bot.sendMessage(
        `Refreshing ${pending.length} pending setup confirmation prompt(s)...`,
        cmd.chatId
      );

      for (const item of pending) {
        await bot.sendMessage(
          formatReadySetupMessage({
            exchange: config.exchange,
            setup: item.setup,
            reason: "REFRESH_PENDING_CONFIRMATION",
          }),
          cmd.chatId,
          {
            inlineKeyboard: [
              [
                { text: "Filled", callbackData: `exec:${item.decisionId}:filled` },
                { text: "Not Filled", callbackData: `exec:${item.decisionId}:not_filled` },
              ],
            ],
          }
        );
      }
      return;
    }

    default: {
      await bot.sendMessage(
        [
          "Available commands:",
          "/ping",
          "/status",
          "/ready",
          "/watching [strategy]",
          "/positions",
          "/scan",
          "/refresh",
        ].join("\n"),
        cmd.chatId
      );
      return;
    }
  }
}

async function handleTelegramCallback(callback: TelegramCallback): Promise<void> {
  if (!bot.enabled) return;

  const parsed = parseExecutionDecisionData(callback.data);
  if (!parsed) {
    await bot.answerCallbackQuery(callback.callbackQueryId, "Unknown action");
    return;
  }

  const updated = await store.updateExecutionDecision({
    decisionId: parsed.decisionId,
    decision: parsed.decision,
    telegramChatId: callback.chatId,
    telegramMessageId: callback.messageId,
    telegramUserId: callback.fromUserId,
  });

  if (!updated) {
    await bot.answerCallbackQuery(callback.callbackQueryId, "Decision not found");
    return;
  }

  await bot.answerCallbackQuery(
    callback.callbackQueryId,
    parsed.decision === "filled" ? "Marked as filled" : "Marked as not filled"
  );
}

let stopPolling: (() => void) | null = null;
if (bot.enabled && config.telegramEnablePolling) {
  stopPolling = bot.startPolling(handleTelegramCommand, handleTelegramCallback);
}

const intervalHandle = setInterval(() => {
  void executeCycle("interval");
}, config.scanIntervalMs);

void executeCycle("startup");

function shutdown(signal: string): void {
  logger.info(`Received ${signal}, shutting down runner...`);
  clearInterval(intervalHandle);
  if (stopPolling) stopPolling();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
