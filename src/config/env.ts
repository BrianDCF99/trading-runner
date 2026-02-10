import dotenv from "dotenv";
import { z } from "zod";
import type { ExchangeId } from "../domain/types.js";

dotenv.config();

const EnvSchema = z.object({
  RUNNER_NAME: z.string().min(1).default("bybit-primary"),
  RUNNER_EXCHANGE: z.enum(["bybit", "binance", "okx"]).default("bybit"),
  SCAN_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  BYBIT_API_BASE: z.string().url().default("https://api.bybit.com"),

  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  TELEGRAM_ENABLE_POLLING: z
    .string()
    .optional()
    .transform((v) => (v ?? "true").toLowerCase() !== "false"),

  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

const env = parsed.data;

export const config = {
  runnerName: env.RUNNER_NAME,
  exchange: env.RUNNER_EXCHANGE as ExchangeId,
  scanIntervalMs: env.SCAN_INTERVAL_MS,
  bybitApiBase: env.BYBIT_API_BASE,
  supabaseUrl: env.SUPABASE_URL,
  supabaseServiceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  telegramBotToken: env.TELEGRAM_BOT_TOKEN,
  telegramChatId: env.TELEGRAM_CHAT_ID,
  telegramEnablePolling: env.TELEGRAM_ENABLE_POLLING,
  logLevel: env.LOG_LEVEL,
};

export function hasSupabaseConfig(): boolean {
  return Boolean(config.supabaseUrl && config.supabaseServiceRoleKey);
}

export function hasTelegramConfig(): boolean {
  return Boolean(config.telegramBotToken && config.telegramChatId);
}
