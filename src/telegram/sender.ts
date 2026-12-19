// ============================================================================
// Action executor — the ONLY path from agent decisions to Telegram sends.
// Every outgoing action is validated against the allowlist before this layer.
// ============================================================================

import type { Bot } from 'grammy';

export interface ActionExecutor {
  sendText(chatId: string, text: string, replyToMessageId?: number | null): Promise<void>;
  sendSticker(chatId: string, stickerFileId: string, replyToMessageId?: number | null): Promise<void>;
  addReaction(chatId: string, messageId: number, emoji: string): Promise<void>;
}

/** Production executor backed by the grammY Bot API. */
export class TelegramActionExecutor implements ActionExecutor {
  constructor(private readonly bot: Bot) {}

  async sendText(chatId: string, text: string, replyToMessageId?: number | null): Promise<void> {
    await this.bot.api.sendMessage(chatId, text, {
      ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
      link_preview_options: { is_disabled: true },
    });
  }

  async sendSticker(chatId: string, stickerFileId: string, replyToMessageId?: number | null): Promise<void> {
    await this.bot.api.sendSticker(chatId, stickerFileId, {
      ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
    });
  }

  async addReaction(chatId: string, messageId: number, emoji: string): Promise<void> {
    // grammY types reactions as a fixed emoji union; runtime accepts any emoji.
    await this.bot.api.setMessageReaction(chatId, messageId, [{ type: 'emoji', emoji }] as never[]);
  }
}

/** Test executor that records calls instead of hitting the network. */
export class RecordingExecutor implements ActionExecutor {
  readonly sent: Array<{ kind: 'text' | 'sticker' | 'reaction'; chatId: string; payload: string; replyTo?: number | null }> =
    [];

  async sendText(chatId: string, text: string, replyToMessageId?: number | null): Promise<void> {
    this.sent.push({ kind: 'text', chatId, payload: text, replyTo: replyToMessageId ?? null });
  }

  async sendSticker(chatId: string, stickerFileId: string, replyToMessageId?: number | null): Promise<void> {
    this.sent.push({ kind: 'sticker', chatId, payload: stickerFileId, replyTo: replyToMessageId ?? null });
  }

  async addReaction(chatId: string, messageId: number, emoji: string): Promise<void> {
    this.sent.push({ kind: 'reaction', chatId, payload: `${messageId}:${emoji}` });
  }
}
