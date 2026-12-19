// ============================================================================
// ANIMA — Cloudflare Worker entry point (fetch + scheduled).
// ============================================================================

import { loadConfig, type Env, ConfigError } from './config/env';
import { AppDb } from './database/repo';
import { D1Executor } from './database/sql';
import { BudgetManager } from './ai/budget';
import { AIRouter } from './ai/router';
import { buildProviders } from './ai/providers';
import { PersonalityStore } from './personality/dna';
import { EmotionStore } from './personality/emotions';
import { RateLimiter } from './security/ratelimit';
import { TelegramActionExecutor } from './telegram/sender';
import { createBotHandle } from './telegram/bot';
import { handleWebhook, type CallbackUpdate } from './telegram/webhook';
import type { AgentEvent } from './telegram/events';
import { handleCommand, type CommandDeps, type CommandEvent, tryGameAnswer } from './telegram/commands';
import { Orchestrator } from './agent/orchestrator';
import { runScheduled, type SchedulerDeps } from './scheduler/jobs';
import { handleDashboardApi } from './dashboard/api';
import { createLogger } from './observability/logs';

interface AppContext {
  env: Env;
  config: ReturnType<typeof loadConfig>;
  db: AppDb;
  budget: BudgetManager;
  router: AIRouter;
  personality: PersonalityStore;
  emotions: EmotionStore;
  limiter: RateLimiter;
  logger: ReturnType<typeof createLogger>;
}

function buildContext(env: Env): AppContext | { error: string } {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return { error: err.message };
    throw err;
  }
  const db = new AppDb(new D1Executor(env.ANIMA_DB));
  const logger = createLogger(config.logLevel);
  const budget = new BudgetManager(db, config);
  const providers = buildProviders({ env, config, db });
  const router = new AIRouter({ db, config, budget, providers });
  const personality = new PersonalityStore(db, config.botName, '\u0622\u0646\u06CC\u0645\u0627');
  const emotions = new EmotionStore(db);
  const limiter = new RateLimiter(db);
  return { env, config, db, budget, router, personality, emotions, limiter, logger };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // ---------------------------------------------------------- public health
    if (url.pathname === '/healthz' || url.pathname === '/health') {
      return new Response(
        JSON.stringify({ status: 'ok', service: 'anima', time: new Date().toISOString() }),
        { headers: { 'content-type': 'application/json' } },
      );
    }

    const ctx = buildContext(env);
    if ('error' in ctx) {
      return new Response(JSON.stringify({ error: ctx.error }), { status: 500, headers: { 'content-type': 'application/json' } });
    }

    // ------------------------------------------------------------- dashboard
    // The UI itself is served as a static asset (public/dashboard/index.html)
    // by Wrangler's assets binding; this is only a fallback.
    if (url.pathname === '/dashboard' || url.pathname === '/dashboard/') {
      return new Response('Dashboard asset not deployed. Add the "assets" binding (see wrangler.jsonc).', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    if (url.pathname.startsWith('/api/dashboard/')) {
      const res = await handleDashboardApi(request, {
        db: ctx.db,
        config: ctx.config,
        budget: ctx.budget,
        personality: ctx.personality,
        emotions: ctx.emotions,
      });
      if (res) return res;
    }

    // -------------------------------------------------------------- webhook
    if (url.pathname === '/telegram/webhook' || url.pathname === '/webhook') {
      return await dispatchWebhook(request, ctx);
    }

    return new Response('Not found', { status: 404 });
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    const ctx = buildContext(env);
    if ('error' in ctx) {
      console.error(JSON.stringify({ level: 'error', msg: 'config_error', detail: ctx.error }));
      return;
    }
    const cron = (_event as { cron?: string }).cron ?? '*/5 * * * *';
    const botHandle = await createBotHandle(ctx.config, ctx.db);
    const deps: SchedulerDeps = {
      db: ctx.db,
      config: ctx.config,
      router: ctx.router,
      budget: ctx.budget,
      personality: ctx.personality,
      emotions: ctx.emotions,
      logger: ctx.logger,
      executor: botHandle ? new TelegramActionExecutor(botHandle.bot) : executorStub(),
    };
    await runScheduled(cron, deps);
  },
};

/** Fallback executor that logs instead of sending (no token configured). */
function executorStub() {
  return {
    async sendText(): Promise<void> {},
    async sendSticker(): Promise<void> {},
    async addReaction(): Promise<void> {},
  };
}

async function dispatchWebhook(request: Request, ctx: AppContext): Promise<Response> {
  const botHandle = await createBotHandle(ctx.config, ctx.db);
  const api = botHandle?.bot.api;
  const executor = botHandle ? new TelegramActionExecutor(botHandle.bot) : executorStub();

  const commandDeps: CommandDeps = {
    db: ctx.db,
    config: ctx.config,
    personality: ctx.personality,
    emotions: ctx.emotions,
    budget: ctx.budget,
    executor,
    ...(api ? { api } : {}),
    logger: ctx.logger,
  };

  const orchestrator = new Orchestrator({
    db: ctx.db,
    config: ctx.config,
    router: ctx.router,
    budget: ctx.budget,
    personality: ctx.personality,
    emotions: ctx.emotions,
    executor,
    limiter: ctx.limiter,
    logger: ctx.logger,
  });

  const onEvent = async (ev: AgentEvent): Promise<void> => {
    if (ev.type === 'COMMAND') {
      await handleCommand(ev as CommandEvent, commandDeps);
      return;
    }
    // Game answers are checked before generic handling (active session only).
    if (ev.text && !ev.isBot) {
      const handled = await tryGameAnswer(ev, commandDeps);
      if (handled) return;
    }
    await orchestrator.handleEvent(ev);
  };

  const onCallback = async (cb: CallbackUpdate): Promise<void> => {
    // Minimal callback support: confirm flows re-dispatch as commands.
    // e.g. callback_data "cmd:reset_personality confirm"
    if (!cb.callbackData.startsWith('cmd:')) return;
    const [cmd, ...rest] = cb.callbackData.slice(4).split(' ');
    if (!cmd) return;
    const fakeEvent: CommandEvent = {
      type: 'COMMAND',
      updateId: cb.updateId,
      chatId: cb.chatId,
      chatType: 'group',
      messageId: cb.messageId,
      from: { id: cb.fromId, is_bot: false },
      text: `/${cmd} ${rest.join(' ')}`.trim(),
      rawText: '',
      replyToMessageId: null,
      mentionedUserIds: [],
      command: cmd.toLowerCase(),
      args: rest.join(' '),
      isBot: false,
      timestamp: Date.now(),
    };
    await handleCommand(fakeEvent, commandDeps);
  };

  return handleWebhook(request, {
    db: ctx.db,
    config: ctx.config,
    onEvent,
    onCallback,
  });
}
