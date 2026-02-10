import { config, hasSupabaseConfig, hasTelegramConfig } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { SupabaseStore } from "./storage/supabaseStore.js";
import { createSupabaseServiceClient } from "./storage/supabaseClient.js";
import { TelegramBot, type TelegramCommand } from "./notifications/telegramBot.js";
import { BybitFundingPlugin } from "./engine/plugins/bybitFundingPlugin.js";
import { BybitNewListingPlugin } from "./engine/plugins/bybitNewListingPlugin.js";
import { StrategyOrchestrator } from "./engine/orchestrator.js";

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

function formatReadySignalMessage(input: {
  symbol: string;
  strategyName: string;
  score: number;
  phase: string;
  reason: string;
}): string {
  return [
    `🚨 <b>Signal READY</b>`,
    `Exchange: <b>${config.exchange.toUpperCase()}</b>`,
    `Symbol: <b>${input.symbol}</b>`,
    `Strategy: <b>${input.strategyName}</b>`,
    `Phase: <b>${input.phase}</b>`,
    `Score: <b>${input.score.toFixed(0)}%</b>`,
    `Trigger: ${input.reason}`,
    `Time: ${new Date().toISOString()}`,
  ].join("\n");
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

    if (bot.enabled && result.readyNotifications.length > 0) {
      for (const event of result.readyNotifications) {
        await bot.sendMessage(
          formatReadySignalMessage({
            symbol: event.signal.symbol,
            strategyName: event.signal.strategyName,
            score: event.signal.score,
            phase: event.signal.phase,
            reason: event.reason,
          })
        );
      }
    }

    logger.info("Cycle finished", {
      trigger,
      signalCount: result.run.signalCount,
      readyCount: result.run.readyCount,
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
        `Last heartbeat: ${status.lastHeartbeat ?? "-"}`,
        `Last run: ${status.lastRunAt ?? "-"}`,
        `Last duration: ${status.lastRunDurationMs ?? "-"} ms`,
        `Signals: <b>${status.signalCount}</b> active`,
        `Ready: <b>${status.readyCount}</b>`,
        `Error: ${status.lastError ?? "none"}`,
      ].join("\n");
      await bot.sendMessage(text, cmd.chatId);
      return;
    }

    case "ready": {
      const ready = await store.getReadySignals(config.exchange, 10);
      if (ready.length === 0) {
        await bot.sendMessage("No READY signals at the moment.", cmd.chatId);
        return;
      }

      const lines = ready.map(
        (r, i) => `${i + 1}. <b>${r.symbol}</b> - ${r.strategy} - ${r.phase} (${r.score.toFixed(0)}%)`
      );

      await bot.sendMessage(`✅ <b>Top READY signals</b>\n${lines.join("\n")}`, cmd.chatId);
      return;
    }

    case "scan": {
      await bot.sendMessage("Manual scan requested. Running now...", cmd.chatId);
      await executeCycle("manual");
      return;
    }

    default: {
      await bot.sendMessage(
        [
          "Available commands:",
          "/ping",
          "/status",
          "/ready",
          "/scan",
        ].join("\n"),
        cmd.chatId
      );
      return;
    }
  }
}

let stopPolling: (() => void) | null = null;
if (bot.enabled && config.telegramEnablePolling) {
  stopPolling = bot.startPolling(handleTelegramCommand);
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
