// ============================================================================
// Telegram update → normalized AgentEvent.
// Parsing is defensive: unknown update shapes are ignored safely.
// ============================================================================

export type AgentEventType =
  | 'TEXT_MESSAGE'
  | 'REPLY_TO_BOT'
  | 'MENTION'
  | 'PRIVATE_MESSAGE'
  | 'STICKER'
  | 'MEDIA'
  | 'REACTION'
  | 'MEMBER_JOINED'
  | 'MEMBER_LEFT'
  | 'EDITED_MESSAGE'
  | 'COMMAND';

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface AgentEvent {
  type: AgentEventType;
  updateId: number;
  chatId: string;
  chatType: 'private' | 'group' | 'supergroup' | 'channel';
  messageId: number;
  from: TelegramUser | null;
  text: string;
  /** Original text (kept for conversational style). */
  rawText: string;
  replyToMessageId: number | null;
  /** User ids explicitly @mentioned in the text/entities. */
  mentionedUserIds: number[];
  /** Command name without slash (for COMMAND events). */
  command?: string;
  args?: string;
  /** Sticker metadata when type is STICKER. */
  sticker?: {
    fileId: string;
    fileUniqueId: string;
    setName?: string;
    emoji?: string;
    type?: string;
  };
  /** Sticker of the message this event replies to (for /add_sticker etc.). */
  replySticker?: {
    fileId: string;
    fileUniqueId: string;
    setName?: string;
    emoji?: string;
    type?: string;
  };
  /** Media kind for MEDIA events. */
  mediaKind?: 'photo' | 'voice' | 'video' | 'gif' | 'document' | 'audio';
  isBot: boolean;
  timestamp: number;
}

const BOT_COMMAND_RE = /^\/([a-zA-Z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/;

/** Detect the bot's name/nickname inside free text (Persian + latin). */
export function textMentionsBot(text: string, names: string[]): boolean {
  const lower = text.toLowerCase();
  for (const n of names) {
    const clean = n.trim().toLowerCase();
    if (!clean) continue;
    if (lower.includes(clean)) return true;
  }
  return false;
}

interface RawUpdate {
  update_id: number;
  message?: Record<string, unknown>;
  edited_message?: Record<string, unknown>;
  callback_query?: Record<string, unknown>;
  my_chat_member?: Record<string, unknown>;
  chat_member?: Record<string, unknown>;
  message_reaction?: Record<string, unknown>;
}

function asUser(v: unknown): TelegramUser | null {
  if (!v || typeof v !== 'object') return null;
  const u = v as Record<string, unknown>;
  if (typeof u.id !== 'number') return null;
  return {
    id: u.id,
    is_bot: u.is_bot === true,
    first_name: typeof u.first_name === 'string' ? u.first_name : undefined,
    last_name: typeof u.last_name === 'string' ? u.last_name : undefined,
    username: typeof u.username === 'string' ? u.username : undefined,
  };
}

/**
 * Convert a raw Telegram update into an AgentEvent.
 * Returns null for updates the agent does not act on (reactions, unrelated).
 */
export function parseUpdate(update: unknown, botNames: string[]): AgentEvent | null {
  if (!update || typeof update !== 'object') return null;
  const u = update as RawUpdate;
  if (typeof u.update_id !== 'number') return null;

  // Membership changes.
  const chatMember = u.my_chat_member ?? u.chat_member;
  if (chatMember) {
    const chat = (chatMember as { chat?: Record<string, unknown> }).chat;
    const newStatus = (chatMember as { new_chat_member?: Record<string, unknown> }).new_chat_member;
    if (chat && typeof chat.id === 'number') {
      const status = typeof newStatus?.status === 'string' ? newStatus.status : '';
      const type: AgentEventType = status === 'left' || status === 'kicked' ? 'MEMBER_LEFT' : 'MEMBER_JOINED';
      const memberUser = asUser(newStatus?.user);
      return {
        type,
        updateId: u.update_id,
        chatId: String(chat.id),
        chatType: normalizeChatType(chat.type),
        messageId: 0,
        from: memberUser,
        text: '',
        rawText: '',
        replyToMessageId: null,
        mentionedUserIds: [],
        isBot: memberUser?.is_bot === true,
        timestamp: Date.now(),
      };
    }
    return null;
  }

  // Reactions — recorded as events (decision engine usually ignores them).
  if (u.message_reaction) {
    const r = u.message_reaction as { chat?: Record<string, unknown> };
    if (r.chat && typeof r.chat.id === 'number') {
      return {
        type: 'REACTION',
        updateId: u.update_id,
        chatId: String(r.chat.id),
        chatType: normalizeChatType(r.chat.type),
        messageId: 0,
        from: null,
        text: '',
        rawText: '',
        replyToMessageId: null,
        mentionedUserIds: [],
        isBot: false,
        timestamp: Date.now(),
      };
    }
    return null;
  }

  const msg = (u.message ?? u.edited_message) as Record<string, unknown> | undefined;
  if (!msg) return null;

  const chat = msg.chat as Record<string, unknown> | undefined;
  if (!chat || typeof chat.id !== 'number') return null;
  const chatId = String(chat.id);
  const chatType = normalizeChatType(chat.type);
  const from = asUser(msg.from);
  const messageId = typeof msg.message_id === 'number' ? msg.message_id : 0;
  const replyToMsg = msg.reply_to_message as Record<string, unknown> | undefined;
  const replyTo = replyToMsg?.message_id;
  const replyStickerRaw = replyToMsg?.sticker as Record<string, unknown> | undefined;
  const replySticker =
    replyStickerRaw && typeof replyStickerRaw.file_id === 'string'
      ? {
          fileId: replyStickerRaw.file_id,
          fileUniqueId:
            typeof replyStickerRaw.file_unique_id === 'string' ? replyStickerRaw.file_unique_id : replyStickerRaw.file_id,
          setName: typeof replyStickerRaw.set_name === 'string' ? replyStickerRaw.set_name : undefined,
          emoji: typeof replyStickerRaw.emoji === 'string' ? replyStickerRaw.emoji : undefined,
          type: typeof replyStickerRaw.type === 'string' ? replyStickerRaw.type : undefined,
        }
      : undefined;
  const edited = Boolean(u.edited_message);

  // Entities: mentions & commands.
  const entities = Array.isArray(msg.entities) ? (msg.entities as Array<Record<string, unknown>>) : [];
  const mentionedUserIds: number[] = [];
  let command: string | undefined;
  let args: string | undefined;
  const text = typeof msg.text === 'string' ? msg.text : '';

  for (const e of entities) {
    const type = e.type;
    const offset = typeof e.offset === 'number' ? e.offset : 0;
    const length = typeof e.length === 'number' ? e.length : 0;
    if (type === 'mention') {
      // @username — resolved later only via known members; no id here.
      continue;
    }
    if (type === 'text_mention' && e.user) {
      const u2 = asUser(e.user);
      if (u2) mentionedUserIds.push(u2.id);
    }
    if (type === 'bot_command' && offset === 0) {
      const rawCmd = text.slice(offset, offset + length);
      const m = BOT_COMMAND_RE.exec(rawCmd);
      if (m) {
        command = m[1]?.toLowerCase();
        const after = text.slice(rawCmd.length).trim();
        args = after.length > 0 ? after : '';
      }
    }
  }

  const isBotMessage = from?.is_bot === true;
  const mentionsMe =
    mentionedUserIds.length > 0 || (isBotMessage ? false : textMentionsBot(text, botNames));

  if (command) {
    return {
      type: 'COMMAND',
      updateId: u.update_id,
      chatId,
      chatType,
      messageId,
      from,
      text,
      rawText: text,
      replyToMessageId: typeof replyTo === 'number' ? replyTo : null,
      mentionedUserIds,
      command,
      args: args ?? '',
      ...(replySticker ? { replySticker } : {}),
      isBot: isBotMessage,
      timestamp: Date.now(),
    };
  }

  // Sticker.
  const stickerRaw = msg.sticker as Record<string, unknown> | undefined;
  if (stickerRaw && typeof stickerRaw.file_id === 'string') {
    return {
      type: 'STICKER',
      updateId: u.update_id,
      chatId,
      chatType,
      messageId,
      from,
      text: '',
      rawText: '',
      replyToMessageId: typeof replyTo === 'number' ? replyTo : null,
      mentionedUserIds,
      sticker: {
        fileId: stickerRaw.file_id,
        fileUniqueId: typeof stickerRaw.file_unique_id === 'string' ? stickerRaw.file_unique_id : stickerRaw.file_id,
        setName: typeof stickerRaw.set_name === 'string' ? stickerRaw.set_name : undefined,
        emoji: typeof stickerRaw.emoji === 'string' ? stickerRaw.emoji : undefined,
        type: typeof stickerRaw.type === 'string' ? stickerRaw.type : undefined,
      },
      isBot: isBotMessage,
      timestamp: Date.now(),
    };
  }

  // Other media.
  const mediaKind = detectMediaKind(msg);
  if (mediaKind) {
    return {
      type: edited ? 'EDITED_MESSAGE' : 'MEDIA',
      updateId: u.update_id,
      chatId,
      chatType,
      messageId,
      from,
      text: typeof msg.caption === 'string' ? msg.caption : '',
      rawText: typeof msg.caption === 'string' ? msg.caption : '',
      replyToMessageId: typeof replyTo === 'number' ? replyTo : null,
      mentionedUserIds,
      mediaKind,
      isBot: isBotMessage,
      timestamp: Date.now(),
    };
  }

  if (typeof msg.text !== 'string') return null;

  const isPrivate = chatType === 'private';
  const replyToRaw = (msg.reply_to_message as Record<string, unknown> | undefined)?.from;
  const replyToUser = asUser(replyToRaw);
  const isReplyToBot = replyToUser?.is_bot === true;

  let type: AgentEventType = 'TEXT_MESSAGE';
  if (edited) type = 'EDITED_MESSAGE';
  else if (isPrivate) type = 'PRIVATE_MESSAGE';
  else if (isReplyToBot) type = 'REPLY_TO_BOT';
  else if (mentionsMe) type = 'MENTION';

  return {
    type,
    updateId: u.update_id,
    chatId,
    chatType,
    messageId,
    from,
    text,
    rawText: text,
    replyToMessageId: typeof replyTo === 'number' ? replyTo : null,
    mentionedUserIds,
    ...(replySticker ? { replySticker } : {}),
    isBot: isBotMessage,
    timestamp: Date.now(),
  };
}

function normalizeChatType(t: unknown): AgentEvent['chatType'] {
  if (t === 'private') return 'private';
  if (t === 'group') return 'group';
  if (t === 'supergroup') return 'supergroup';
  if (t === 'channel') return 'channel';
  return 'group';
}

function detectMediaKind(msg: Record<string, unknown>): AgentEvent['mediaKind'] | null {
  if (msg.photo) return 'photo';
  if (msg.voice) return 'voice';
  if (msg.video) return 'video';
  if (msg.animation || msg.gif) return 'gif';
  if (msg.audio) return 'audio';
  if (msg.document) return 'document';
  return null;
}
