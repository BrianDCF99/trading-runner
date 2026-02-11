import { config } from "../config/env.js";
import { formatPacificDateTime } from "./time.js";

type Level = "debug" | "info" | "warn" | "error";

const levelRank: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function shouldLog(level: Level): boolean {
  return levelRank[level] >= levelRank[config.logLevel];
}

function write(level: Level, message: string, meta?: unknown): void {
  if (!shouldLog(level)) return;
  const ts = formatPacificDateTime(new Date());
  if (meta === undefined) {
    console.log(`[${ts}] [${level.toUpperCase()}] ${message}`);
    return;
  }
  console.log(`[${ts}] [${level.toUpperCase()}] ${message}`, meta);
}

export const logger = {
  debug: (message: string, meta?: unknown) => write("debug", message, meta),
  info: (message: string, meta?: unknown) => write("info", message, meta),
  warn: (message: string, meta?: unknown) => write("warn", message, meta),
  error: (message: string, meta?: unknown) => write("error", message, meta),
};
