import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { contextKey, historyContext } from './history.mjs';
import { failureStatus, LOOKBACK_MS, pendingCelebration, scanPayments } from './payments.mjs';

const READ_SPACING_MS = 300;
const READ_BURST = 8;
const DELIVERY_RETRIES_MS = [50, 150, 350];

/** Owns polling and delivery state. Each complete scan uses one saved CLI configuration. */
export class PaymentWatcher {
  #generation = 0;
  #context = null;
  #contextKey;
  #history;
  #repository;
  #reader;
  #stamp;
  #controller;
  #timer;
  #busy = false;
  #paused = false;
  #stopped = false;
  #pending = false;
  #presentable = false;
  #amountUnavailableUntil = 0;
  #rateLimitedUntil = 0;
  #nextReadAt = -Infinity;

  constructor({
    emit,
    present,
    now = Date.now,
    pacingClock = { now: () => performance.now(), wait: (ms, signal) => delay(ms, undefined, { signal }) },
  }) {
    this.emit = emit;
    this.present = present;
    this.now = now;
    this.pacingClock = pacingClock;
  }

  configure(reader, repository) {
    if (this.#repository?.key !== repository.key) this.#history = undefined;
    this.#reader = reader;
    this.#repository = repository;
    this.#stamp = undefined;
    this.invalidate();
  }

  start() {
    if (this.#timer || this.#stopped) return;
    this.#timer = setInterval(() => { void this.tick(); }, 5000);
    this.#checkSoon();
  }

  #checkSoon() {
    if (this.#stopped || this.#paused || !this.#timer) return;
    if (this.#busy) {
      this.#pending = true;
      return;
    }
    this.#pending = false;
    void this.tick();
  }

  setPresentable(presentable) {
    if (this.#presentable === presentable) return;
    this.#presentable = presentable;
    if (presentable && Object.values(this.#history?.value?.payments ?? {}).some(entry => entry.pending)) {
      this.#checkSoon();
    }
  }

  invalidate() {
    if (this.#stopped) return;
    this.#generation++;
    this.#controller?.abort();
    this.#context = null;
    if (!this.#paused) this.#state('initializing', 'Checking CLI login and environment.');
    this.#checkSoon();
  }

  pause() {
    if (this.#stopped || this.#paused) return;
    this.#paused = true;
    this.#generation++;
    this.#controller?.abort();
    this.#state('sleeping', 'Sleeping. Payments will be checked after wake.');
  }

  resume() {
    if (this.#stopped || !this.#paused) return;
    this.#paused = false;
    this.#checkSoon();
  }

  stop() {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#generation++;
    this.#controller?.abort();
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #state(status, message, extra) {
    this.emit({ version: 1, type: 'state', generation: this.#generation, status, context: this.#context, message, ...extra });
  }

  async #reserveRead(signal) {
    const now = this.pacingClock.now();
    const slot = Math.max(this.#nextReadAt, now - (READ_BURST - 1) * READ_SPACING_MS);
    this.#nextReadAt = slot + READ_SPACING_MS;
    const wait = Math.max(0, Math.ceil(slot - now));
    if (wait > 0) await this.pacingClock.wait(wait, signal);
  }

  async #saveHistory(history, value, repository) {
    if (history.value?.context !== value.context) history.onSaved = undefined;
    history.value = value;
    history.dirty = true;
    const retries = history.onSaved ? DELIVERY_RETRIES_MS : [];
    for (let attempt = 0; ; attempt++) {
      try {
        await repository.save(value);
        break;
      } catch (error) {
        const retry = retries[attempt];
        if (retry === undefined) throw error;
        await delay(retry);
      }
    }
    history.dirty = false;
    const onSaved = history.onSaved;
    history.onSaved = undefined;
    onSaved?.();
  }

  async tick() {
    if (this.#busy || this.#paused || this.#stopped || !this.#reader) return;
    this.#busy = true;
    const reader = this.#reader;
    const repository = this.#repository;
    const controller = new AbortController();
    this.#controller = controller;
    const { signal } = controller;
    const started = this.now();
    try {
      const stamp = await reader.configStamp();
      signal.throwIfAborted();
      if (stamp !== this.#stamp) {
        this.#amountUnavailableUntil = 0;
        this.#rateLimitedUntil = 0;
        this.#stamp = stamp;
        this.#generation++;
        this.#context = null;
        this.#contextKey = undefined;
        this.#state('initializing', 'Verifying CLI login.');
      }
      if (stamp === 'missing') {
        this.#state('auth_required', 'Log in with the Pancake CLI, then reconnect.');
        return;
      }
      if (started < this.#rateLimitedUntil) return;
      const current = async () => {
        signal.throwIfAborted();
        if (await reader.configStamp() !== stamp) {
          this.invalidate();
        }
        signal.throwIfAborted();
      };
      const { context, rows } = await scanPayments({
        started,
        read: async (document, variables) => {
          await this.#reserveRead(signal);
          await current();
          const result = await reader.read(document, variables, signal);
          await current();
          return result;
        },
        canReadAmount: () => this.now() >= this.#amountUnavailableUntil,
        onAmountUnavailable: () => { this.#amountUnavailableUntil = this.now() + 60000; },
      });
      await current();
      const verifiedKey = contextKey(context);
      if (this.#contextKey && this.#contextKey !== verifiedKey) {
        this.#generation++;
      }
      this.#contextKey = verifiedKey;
      this.#context = context;
      if (!this.#history) {
        const value = await repository.read();
        await current();
        this.#history = { value, dirty: false };
      }
      const history = this.#history;
      const key = historyContext(context);
      const previous = history.value?.context === key ? history.value : undefined;
      const observed = this.now();
      const payments = {};
      for (const [id, entry] of Object.entries(previous?.payments ?? {})) {
        if (entry.createdAt + LOOKBACK_MS >= observed) payments[id] = entry;
      }
      for (const [id, row] of rows) {
        if (row.createdAt + LOOKBACK_MS >= observed) {
          payments[id] ??= { createdAt: row.createdAt, pending: !!previous };
        }
      }
      const next = { version: 1, context: key, payments };
      if (history.dirty || !previous || JSON.stringify(payments) !== JSON.stringify(previous.payments)) {
        await this.#saveHistory(history, next, repository);
        await current();
      }
      this.#state('watching', this.now() < this.#amountUnavailableUntil
        ? 'Watching successful payments. This server does not yet allow payment amounts.'
        : 'Watching for successful payments.', {
        checkedAt: new Date(observed).toISOString(),
        durationMs: this.now() - started,
      });
      if (!this.#presentable) return;
      const offer = pendingCelebration(rows, payments, this.#generation, this.now());
      if (!offer) return;
      const presented = await this.present(offer.action, offer.expiresAt, signal);
      if (!presented) return;
      // Playback has already started. Save its acknowledgement even if the scan is later invalidated.
      for (const id of offer.ids) payments[id] = { ...payments[id], pending: false };
      if (typeof presented === 'function') history.onSaved = presented;
      await this.#saveHistory(history, next, repository);
    } catch (error) {
      if (!signal.aborted && !this.#stopped && !this.#paused) {
        this.#context = null;
        if (error?.code === 'RATE_LIMITED') {
          const retry = Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : 0;
          this.#rateLimitedUntil = this.now() + Math.max(60000, retry);
        }
        this.#state(...failureStatus(error?.code));
      }
    } finally {
      this.#busy = false;
      this.#controller = undefined;
      if (this.#pending) queueMicrotask(() => this.#checkSoon());
    }
  }
}
