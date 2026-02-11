import { logger } from "../lib/logger.js";

export interface TelegramCommand {
  chatId: string;
  fromUserId: number;
  text: string;
  command: string;
  args: string[];
  updateId: number;
}

export interface TelegramCallback {
  callbackQueryId: string;
  chatId: string;
  messageId: number;
  data: string;
  fromUserId: number;
  updateId: number;
}

export interface TelegramInlineButton {
  text: string;
  callbackData: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number | string };
    from?: { id: number };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number };
    data?: string;
    message?: {
      message_id: number;
      chat: { id: number | string };
    };
  };
}

export class TelegramBot {
  private readonly token?: string;
  private readonly chatId?: string;
  private offset = 0;
  private polling = false;

  constructor(input: { token?: string; chatId?: string }) {
    this.token = input.token;
    this.chatId = input.chatId;
  }

  get enabled(): boolean {
    return Boolean(this.token && this.chatId);
  }

  private apiUrl(path: string): string {
    return `https://api.telegram.org/bot${this.token}${path}`;
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  async sendMessage(
    text: string,
    forceChatId?: string,
    options?: { inlineKeyboard?: TelegramInlineButton[][] }
  ): Promise<number | null> {
    if (!this.enabled || !this.token) return null;
    const chatId = forceChatId ?? this.chatId;
    if (!chatId) return null;

    try {
      const payload: Record<string, unknown> = {
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      };

      if (options?.inlineKeyboard && options.inlineKeyboard.length > 0) {
        payload.reply_markup = {
          inline_keyboard: options.inlineKeyboard.map((row) =>
            row.map((button) => ({
              text: button.text,
              callback_data: button.callbackData,
            }))
          ),
        };
      }
      const maxAttempts = 4;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const res = await fetch(this.apiUrl("/sendMessage"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        const rawBody = await res.text();
        let parsedBody:
          | {
              ok?: boolean;
              result?: { message_id?: number };
              description?: string;
              parameters?: { retry_after?: number };
            }
          | null = null;
        try {
          parsedBody = JSON.parse(rawBody) as {
            ok?: boolean;
            result?: { message_id?: number };
            description?: string;
            parameters?: { retry_after?: number };
          };
        } catch {
          parsedBody = null;
        }

        if (res.ok && parsedBody?.ok) {
          return parsedBody.result?.message_id ?? null;
        }

        if (res.status === 429 && attempt < maxAttempts) {
          const retryAfterSec = Number(parsedBody?.parameters?.retry_after ?? 3);
          const waitMs = Math.max(1_000, (Number.isFinite(retryAfterSec) ? retryAfterSec : 3) * 1_000 + 250);
          logger.warn("Telegram sendMessage rate-limited, retrying", {
            attempt,
            waitMs,
            description: parsedBody?.description ?? rawBody,
          });
          await this.sleep(waitMs);
          continue;
        }

        if (!res.ok) {
          logger.warn("Telegram sendMessage failed", { status: res.status, text: rawBody });
          return null;
        }

        logger.warn("Telegram sendMessage API error", {
          description: parsedBody?.description ?? "unknown",
          text: rawBody,
        });
        return null;
      }

      return null;
    } catch (error) {
      logger.warn("Telegram sendMessage error", error);
      return null;
    }
  }

  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    if (!this.token) return;
    try {
      const res = await fetch(this.apiUrl("/answerCallbackQuery"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callback_query_id: callbackQueryId,
          text,
        }),
      });

      if (!res.ok) {
        logger.warn("Telegram answerCallbackQuery failed", { status: res.status, text: await res.text() });
      }
    } catch (error) {
      logger.warn("Telegram answerCallbackQuery error", error);
    }
  }

  startPolling(
    onCommand: (command: TelegramCommand) => Promise<void> | void,
    onCallback?: (callback: TelegramCallback) => Promise<void> | void
  ): () => void {
    if (!this.enabled || !this.token) {
      logger.info("Telegram polling disabled (missing token/chat) ");
      return () => {};
    }

    this.polling = true;

    const loop = async (): Promise<void> => {
      if (!this.polling) return;

      try {
        const updates = await this.getUpdates();

        for (const update of updates) {
          this.offset = Math.max(this.offset, update.update_id + 1);

          const callbackQuery = update.callback_query;
          if (callbackQuery && onCallback) {
            const callbackData = callbackQuery.data?.trim();
            const chatId = String(callbackQuery.message?.chat.id ?? "");
            const messageId = Number(callbackQuery.message?.message_id ?? 0);

            if (callbackData && chatId && Number.isFinite(messageId) && messageId > 0) {
              await onCallback({
                callbackQueryId: callbackQuery.id,
                chatId,
                messageId,
                data: callbackData,
                fromUserId: callbackQuery.from.id,
                updateId: update.update_id,
              });
            }
          }

          const text = update.message?.text?.trim();
          if (!text || !text.startsWith("/")) continue;

          const [rawCommand, ...args] = text.split(/\s+/);
          const commandToken = rawCommand.replace(/^\//, "").toLowerCase();
          const command = commandToken.split("@")[0] ?? "";
          if (!command) continue;
          const chatId = String(update.message?.chat.id ?? "");
          if (!chatId) continue;

          await onCommand({
            chatId,
            fromUserId: Number(update.message?.from?.id ?? 0),
            text,
            command,
            args,
            updateId: update.update_id,
          });
        }
      } catch (error) {
        logger.warn("Telegram polling loop error", error);
      } finally {
        if (this.polling) setTimeout(loop, 1_500);
      }
    };

    void loop();
    logger.info("Telegram polling started");

    return () => {
      this.polling = false;
      logger.info("Telegram polling stopped");
    };
  }

  private async getUpdates(): Promise<TelegramUpdate[]> {
    if (!this.token) return [];

    const params = new URLSearchParams({
      timeout: "20",
      offset: String(this.offset),
      allowed_updates: JSON.stringify(["message", "callback_query"]),
    });

    const res = await fetch(`${this.apiUrl("/getUpdates")}?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`Telegram getUpdates HTTP ${res.status}`);
    }

    const body = (await res.json()) as { ok: boolean; result?: TelegramUpdate[]; description?: string };
    if (!body.ok) {
      throw new Error(`Telegram getUpdates failed: ${body.description ?? "unknown"}`);
    }

    return body.result ?? [];
  }
}
