import { logger } from "../lib/logger.js";

export interface TelegramCommand {
  chatId: string;
  text: string;
  command: string;
  args: string[];
  updateId: number;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number | string };
    text?: string;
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

  async sendMessage(text: string, forceChatId?: string): Promise<void> {
    if (!this.enabled || !this.token) return;
    const chatId = forceChatId ?? this.chatId;
    if (!chatId) return;

    try {
      const res = await fetch(this.apiUrl("/sendMessage"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
      });

      if (!res.ok) {
        logger.warn("Telegram sendMessage failed", { status: res.status, text: await res.text() });
      }
    } catch (error) {
      logger.warn("Telegram sendMessage error", error);
    }
  }

  startPolling(onCommand: (command: TelegramCommand) => Promise<void> | void): () => void {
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
          const text = update.message?.text?.trim();
          if (!text || !text.startsWith("/")) continue;

          const [rawCommand, ...args] = text.split(/\s+/);
          const command = rawCommand.replace(/^\//, "").toLowerCase();
          const chatId = String(update.message?.chat.id ?? "");
          if (!chatId) continue;

          await onCommand({
            chatId,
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
      allowed_updates: JSON.stringify(["message"]),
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
