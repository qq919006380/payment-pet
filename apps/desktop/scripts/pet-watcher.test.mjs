import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { historyContext, paymentHistory } from '../watcher/history.mjs';
import { LOOKBACK_MS, scanPayments } from '../watcher/payments.mjs';
import { PaymentWatcher } from '../watcher/watcher.mjs';

const clock = Date.parse('2026-11-23T06:00:00Z');
const context = { apiOrigin: 'https://test.example', merchantId: 'MER_A', environment: 'test' };

function payment(suffix, createdAt, total, currency = 'USD') {
  return { id: `PAY_${suffix}`, status: 'succeeded', createdAt: new Date(createdAt).toISOString(),
    snapshotAmountDetails: { total, currency } };
}

function fixture(readPage = () => {}) {
  const state = { context, now: clock, stamp: 'first', payments: [], calls: [], messages: [], offers: [], saves: [] };
  let monotonic = 0;
  let history;
  const reader = {
    async configStamp() { return state.stamp; },
    async read(document, variables, signal) {
      signal?.throwIfAborted();
      state.calls.push({ document, variables });
      const eligible = state.payments.filter(payment => payment.createdAt >= variables.from && payment.createdAt <= variables.through);
      const details = document.includes('snapshotAmountDetails');
      const items = eligible.slice(variables.offset, variables.offset + variables.limit).map(payment => details
        ? payment
        : { ...payment, snapshotAmountDetails: undefined });
      const response = { context: state.context, data: { identity: { id: state.context.merchantId }, total: eligible.length, items } };
      await readPage({ document, variables, response, signal });
      return response;
    },
  };
  const repository = {
    key: 'test-history',
    async read() { return structuredClone(history); },
    async save(value) {
      history = structuredClone(value);
      state.saves.push(structuredClone(value));
    },
  };
  const build = () => {
    const watcher = new PaymentWatcher({
      emit: message => state.messages.push(message),
      present: async (action, expiresAt, signal) => {
        state.offers.push({ action, expiresAt });
        return state.present?.({ action, expiresAt, signal });
      },
      now: () => state.now,
      pacingClock: { now: () => monotonic, async wait(ms) { monotonic += ms; } },
    });
    watcher.configure(reader, repository);
    return watcher;
  };
  return Object.assign(state, { reader, repository, build });
}

test('baselines old payments, queues while hidden, and persists zero-amount and mixed-currency playback after acknowledgement', async () => {
  const state = fixture();
  let watcher = state.build();
  watcher.setPresentable(true);
  state.payments.push(payment('baseline', clock - 60_000, '29.99'));
  await watcher.tick();
  assert.equal(state.offers.length, 0);
  assert.equal(state.saves.at(-1).payments.PAY_baseline.pending, false);

  watcher.setPresentable(false);
  state.payments.push(payment('expired', clock - LOOKBACK_MS + 5, '99.00'));
  state.payments.push(payment('zero', clock, '0.00'), payment('cad', clock, '9.99', 'cad'));
  await watcher.tick();
  assert.equal(state.offers.length, 0);
  assert.equal(state.saves.at(-1).payments.PAY_zero.pending, true);
  assert.equal(state.saves.at(-1).payments.PAY_expired.pending, true);

  watcher.stop();
  state.now += 6;
  watcher = state.build();
  watcher.setPresentable(true);
  await watcher.tick();
  assert.equal(state.offers.length, 1);
  assert.equal(state.saves.at(-1).payments.PAY_zero.pending, true, 'An unacknowledged offer stays pending');
  assert.deepEqual(state.offers[0].action.amounts, [
    { currency: 'USD', minorAmount: '0', decimals: 2 },
    { currency: 'CAD', minorAmount: '999', decimals: 2 },
  ]);
  assert.equal(state.offers[0].action.count, 2);
  assert.equal(state.offers[0].expiresAt, clock + LOOKBACK_MS);
  assert.equal('PAY_expired' in state.saves.at(-1).payments, false);

  let persisted = false;
  state.present = () => () => { persisted = true; };
  await watcher.tick();
  assert.equal(persisted, true);
  assert.equal(state.saves.at(-1).payments.PAY_zero.pending, false);
  await watcher.tick();
  assert.equal(state.offers.length, 2, 'Acknowledged payment is never re-offered');
  watcher.stop();
});

test('uses the same fixed two-hour window for every page and excludes records outside it', async () => {
  const state = fixture();
  state.payments.push(payment('tooOld', clock - LOOKBACK_MS - 1, '7.00'));
  for (let i = 0; i < 101; i++) state.payments.push(payment(`p${i}`, clock - 101 + i, '10.00'));
  state.payments.push(payment('future', clock + 1, '21.00'));
  const { rows } = await scanPayments({ read: state.reader.read, started: clock, canReadAmount: () => true });
  assert.equal(rows.size, 101);
  assert.equal(rows.has('PAY_tooOld'), false);
  assert.equal(rows.has('PAY_future'), false);
  assert.deepEqual(state.calls.map(({ variables }) => variables.offset), [0, 100, undefined]);
  for (const { variables } of state.calls) {
    assert.equal(variables.from, new Date(clock - LOOKBACK_MS).toISOString());
    assert.equal(variables.through, new Date(clock).toISOString());
  }
});

test('fallback still requires full pages, a stable closing count, and the same verified account', async () => {
  let rejectClosingCount = false;
  let changeContext = false;
  const state = fixture(({ document, response }) => {
    if (document.includes('snapshotAmountDetails')) throw Object.assign(new Error('Unavailable field'), { code: 'INVALID_QUERY' });
    if (document.includes('DesktopPaymentCount') && rejectClosingCount) response.data.total++;
    if (document.includes('DesktopPaymentCount') && changeContext) response.context = { ...context, merchantId: 'MER_B' };
  });
  const watcher = state.build();
  await watcher.tick();
  assert.equal(state.saves.length, 1);
  assert.match(state.messages.at(-1).message, /does not yet allow payment amounts/);
  assert.equal(state.calls.length, 3);
  assert.equal(state.calls[0].document.includes('snapshotAmountDetails'), true);
  assert.equal(state.calls[1].document.includes('snapshotAmountDetails'), false);

  state.payments.push(payment('new', clock, '9.99'));
  rejectClosingCount = true;
  await watcher.tick();
  assert.equal(state.messages.at(-1).status, 'recovering');
  assert.equal(state.saves.length, 1);
  rejectClosingCount = false;
  changeContext = true;
  await watcher.tick();
  assert.equal(state.messages.at(-1).status, 'environment_unverified');
  assert.equal(state.saves.length, 1);
  changeContext = false;

  watcher.setPresentable(true);
  await watcher.tick();
  assert.equal(state.offers.at(-1).action.count, 1);
  assert.equal(state.offers.at(-1).action.unavailableAmountCount, 1);
  assert.deepEqual(state.offers.at(-1).action.amounts, []);
  watcher.stop();
});

test('invalidates an in-progress scan on sleep or configuration change and baselines a new environment', async () => {
  let changeStamp = false;
  let unblock;
  let readStarted;
  const state = fixture(async ({ document }) => {
    if (!document.includes('DesktopPaymentCount')) return;
    if (changeStamp) {
      changeStamp = false;
      state.stamp = 'new';
    }
    if (readStarted) {
      readStarted();
      await new Promise(resolve => { unblock = resolve; });
    }
  });
  const watcher = state.build();
  watcher.setPresentable(true);
  state.stamp = 'missing';
  await watcher.tick();
  assert.equal(state.calls.length, 0);
  assert.equal(state.messages.at(-1).status, 'auth_required');
  state.stamp = 'saved';
  await watcher.tick();
  const baselineGeneration = state.messages.at(-1).generation;
  assert.equal(state.saves.length, 1);

  state.payments.push(payment('new', clock, '9.99'));
  const started = new Promise(resolve => { readStarted = resolve; });
  const tick = watcher.tick();
  await started;
  const calls = state.calls.length;
  await watcher.tick();
  assert.equal(state.calls.length, calls, 'Only one scan can be in flight');
  watcher.pause();
  unblock();
  readStarted = undefined;
  await tick;
  assert.equal(state.messages.at(-1).status, 'sleeping');
  assert.equal(state.saves.length, 1);
  assert.equal(state.offers.length, 0);

  watcher.resume();
  changeStamp = true;
  await watcher.tick();
  assert.equal(state.saves.length, 1);
  assert.equal(state.offers.length, 0);
  state.context = { ...context, environment: 'prod' };
  await watcher.tick();
  assert.equal(state.messages.at(-1).status, 'watching');
  assert.ok(state.messages.at(-1).generation > baselineGeneration);
  assert.equal(state.saves.at(-1).context, historyContext(state.context));
  assert.equal(state.saves.at(-1).payments.PAY_new.pending, false);
  assert.equal(state.offers.length, 0);
  watcher.stop();
});

test('loads the old CLI watcher history in place, preserves its digest, and writes privately', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pancake-pet-history-test-'));
  try {
    const stored = { version: 1, context: historyContext(context), payments: { PAY_A: { createdAt: clock, pending: true } } };
    assert.equal(stored.context, 'fe583ad5fe34451f3a3073cde731fffbe54e6132eb6f57add562450ede521ae7');
    const path = join(directory, 'desktop-payments.json');
    await writeFile(path, JSON.stringify(stored));
    const repository = paymentHistory(directory);
    assert.deepEqual(await repository.read(), stored);
    stored.payments.PAY_A.pending = false;
    await repository.save(stored);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), stored);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the watcher process defers payments when hidden, completes mode changes through sleep, and exits on EOF', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pancake-pet-watcher-test-'));
  const fixturePath = join(directory, 'payments.json');
  const script = join(directory, 'mock-cli.mjs');
  const source = `#!/usr/bin/env node
    import { readFile, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { setTimeout } from 'node:timers/promises';
    const directory = process.env.WAFFO_CONFIG_DIR;
    const config = join(directory, 'config.json');
    if (process.argv[2] === 'env') {
      await setTimeout(200);
      await writeFile(config, JSON.stringify({ environment: process.argv[3] }));
      console.log(JSON.stringify({ schemaVersion: 1, ok: true }));
    } else {
      const payments = JSON.parse(await readFile(join(directory, 'payments.json'), 'utf8'));
      let input = '';
      for await (const chunk of process.stdin) input += chunk;
      const { variables } = JSON.parse(input);
      const items = payments.filter(payment => payment.createdAt >= variables.from && payment.createdAt <= variables.through);
      const context = ${JSON.stringify(context)};
      const { environment } = JSON.parse(await readFile(config, 'utf8'));
      await writeFile('response.json', JSON.stringify({ identity: { id: context.merchantId }, total: items.length, items }));
      console.log(JSON.stringify({ schemaVersion: 1, ok: true, data: { exported: true }, meta: {
        ...context, source: 'stored', environmentVerified: true, actualEnvironment: environment
      } }));
    }
  `;
  let child;
  try {
    await writeFile(script, source, { mode: 0o700 });
    await writeFile(join(directory, 'config.json'), JSON.stringify({ environment: 'test' }));
    await writeFile(fixturePath, '[]');
    const executable = process.platform === 'win32' ? join(directory, 'pancake.cmd') : script;
    if (process.platform === 'win32') {
      await writeFile(executable, `@echo off\r\n"${process.execPath}" "%~dp0mock-cli.mjs" %*\r\n`);
    }
    const entry = fileURLToPath(new URL('../watcher/index.mjs', import.meta.url));
    child = spawn(process.execPath, [entry, executable], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const exit = once(child, 'exit');
    const messages = [];
    let notify;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      messages.push(JSON.parse(line));
      notify?.();
    });
    async function next(match) {
      while (true) {
        const index = messages.findIndex(match);
        if (index >= 0) return messages.splice(index, 1)[0];
        await Promise.race([
          new Promise(resolve => { notify = resolve; }),
          exit.then(([code]) => { throw new Error(`Watcher exited while waiting for a message (${code})`); }),
        ]);
      }
    }
    const send = (type, value) => child.stdin.write(JSON.stringify({ version: 1, type, ...value }) + '\n');
    const watching = value => value.status === 'watching';
    await next(value => value.type === 'ready');
    send('configure', { directory });
    await next(watching);

    await writeFile(fixturePath, JSON.stringify([payment('ready', Date.now(), '0.00')]));
    send('reconnect');
    await next(watching);
    assert.equal(messages.some(value => value.type === 'celebrate'), false);
    send('presentation', { visible: true });
    const offer = await next(value => value.type === 'celebrate');
    assert.deepEqual(offer.amounts, [{ currency: 'USD', minorAmount: '0', decimals: 2 }]);
    send('presented', { deliveryId: offer.deliveryId });
    await next(value => value.type === 'presentation_saved' && value.deliveryId === offer.deliveryId);
    assert.equal((await paymentHistory(directory).read()).payments.PAY_ready.pending, false);

    send('environment', { environment: 'prod' });
    await next(value => value.type === 'operation' && value.status === 'pending');
    send('sleep');
    send('wake');
    const operation = await next(value => value.type === 'operation' && value.status !== 'pending');
    assert.equal(operation.status, 'success');
    await next(value => watching(value) && value.context.environment === 'prod');
    assert.equal(messages.some(value => value.type === 'celebrate'), false, 'Changing mode establishes a new baseline');

    child.stdin.end();
    assert.deepEqual(await exit, [0, null]);
  } finally {
    child?.kill();
    await rm(directory, { recursive: true, force: true });
  }
});
