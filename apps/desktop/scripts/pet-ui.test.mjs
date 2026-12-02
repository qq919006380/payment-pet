import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { CelebrationQueue } from '../src/celebration-queue.ts';
import { coinCurrencySymbol, formatMoney } from '../src/connector-protocol.ts';
import { messages, operationNote, stateNote } from '../src/i18n.ts';
import { normalizeHitRegions, opaqueHitRegions, placeHitRegions } from '../src/pet-hit-regions.ts';
import { animationFrame, PANCAKE_THEME } from '@payment-pet/pet-visuals/theme';

test('pet hit bands keep the detached paw and leave the transparent body margin and gap open', () => {
  const rows = [
    [0, 1, 1, 1, 0, 0],
    [0, 1, 1, 1, 0, 1],
    [0, 1, 1, 1, 0, 1],
    [0, 0, 1, 0, 0, 0],
  ];
  const data = Uint8ClampedArray.from(rows.flatMap(row => row.flatMap(alpha => [0, 0, 0, alpha ? 255 : 10])));
  assert.deepEqual(opaqueHitRegions({ data, width: 6, height: 4 }), [
    [0, 1 / 6, 0, 4 / 6, 3 / 4],
    [0, 5 / 6, 1 / 4, 1, 3 / 4],
    [0, 2 / 6, 3 / 4, 3 / 6, 1],
  ]);
});

test('native pet hit regions follow the scaled canvas layout and omit areas outside the viewport', () => {
  const sprites = placeHitRegions([[0, .125, .25, .75, .75]], 20, 8, 160, 120);
  assert.deepEqual(normalizeHitRegions([...sprites, [1, -32, 0, 32, 16], [0, 170, 0, 180, 16]], 160, 128), [
    [0, .25, .296875, .875, .765625],
    [1, 0, 0, Math.round(.2 * 4096) / 4096, .125],
  ]);
});

test('coin stamps follow the payment currency, including distinct dollar marks', () => {
  const symbols = { usd: '$', AUD: 'A$', CAD: 'CA$', MXN: 'MX$', HKD: 'HK$', SGD: 'S$', TWD: 'NT$', PEN: 'S/', EUR: '€', GBP: '£', CNY: '¥', JPY: '¥', KRW: '₩', THB: '฿', IDR: 'Rp', PHP: '₱', MYR: 'RM', VND: '₫', KWD: 'KWD' };
  for (const [currency, expected] of Object.entries(symbols)) assert.equal(coinCurrencySymbol(currency), expected, currency);
  assert.equal(coinCurrencySymbol('unknown'), '');
});

test('the renderer formats exact, zero and non-two-decimal wire amounts', () => {
  assert.equal(formatMoney({ currency: 'USD', minorAmount: '999', decimals: 2 }), '+ $9.99');
  assert.equal(formatMoney({ currency: 'USD', minorAmount: '0', decimals: 2 }), '+ $0.00');
  assert.equal(formatMoney({ currency: 'KWD', minorAmount: '1234', decimals: 3 }), '+ KWD 1.234');
  assert.equal(formatMoney({ currency: 'JPY', minorAmount: '999', decimals: 0 }), '+ JPY 999');
  assert.equal(formatMoney({ currency: 'USD', minorAmount: '9007199254740994122', decimals: 2 }), '+ $90071992547409941.22');
});

test('theme timing matches the approved asset contract including held frames', async () => {
  const info = JSON.parse(await readFile(new URL('../assets/pets/pancake/asset-info.json', import.meta.url), 'utf8'));
  for (const row of info.rows) {
    assert.deepEqual(PANCAKE_THEME.animations[row.state].durationsMs, row.durationsMs);
    assert.equal(PANCAKE_THEME.animations[row.state].frames, row.frames);
    assert.equal(animationFrame(row.state, row.durationsMs.reduce((a, b) => a + b, 0)), 0);
  }
  assert.equal(animationFrame('idle', 279), 0); assert.equal(animationFrame('idle', 280), 1);
});

test('a paid celebration finishes before the next payment and the deferred manual preview', async () => {
  const played = [];
  const finish = new Map();
  const queue = new CelebrationQueue(
    payment => new Promise(resolve => { played.push(payment); finish.set(payment, resolve); }),
    async () => { played.push('preview'); },
  );
  queue.payment('first');
  queue.preview();
  queue.preview();
  queue.payment('second');
  assert.deepEqual(played, ['first']);
  finish.get('first')();
  await setImmediate();
  assert.deepEqual(played, ['first', 'second']);
  finish.get('second')();
  await setImmediate();
  assert.deepEqual(played, ['first', 'second', 'preview']);
});

test('a payment preempts a preview and loss of presentation clears queued effects', async () => {
  const played = [];
  const untilCancelled = (label, signal) => new Promise(resolve => {
    played.push(label);
    signal.addEventListener('abort', () => { played.push('cancel ' + label); resolve(); }, { once: true });
  });
  const queue = new CelebrationQueue((payment, signal) => untilCancelled(payment, signal), signal => untilCancelled('preview', signal));
  queue.preview();
  queue.payment('first');
  await setImmediate();
  assert.deepEqual(played, ['preview', 'cancel preview', 'first']);
  queue.payment('queued');
  queue.preview();
  queue.cancel();
  await setImmediate();
  assert.deepEqual(played, ['preview', 'cancel preview', 'first', 'cancel first']);
});

test('desktop statuses, CLI sign-in guidance and payment feedback follow one selected language', () => {
  for (const status of ['initializing', 'watching', 'auth_required', 'recovering', 'cli_missing', 'cli_incompatible', 'environment_unverified', 'sleeping', 'stopped']) {
    const state = { version: 1, type: 'state', generation: 1, context: null, status, message: 'secret server payload' };
    assert.doesNotMatch(stateNote(state, 'en'), /[\u4e00-\u9fff]/);
    assert.match(stateNote(state, 'zh'), /[\u4e00-\u9fff]/);
    assert.doesNotMatch(stateNote(state, 'zh') + stateNote(state, 'en'), /secret server payload/);
  }
  for (const status of ['pending', 'success', 'error']) {
    const value = { operation: 'environment', status, message: 'untrusted failure' };
    assert.doesNotMatch(operationNote(value, 'en'), /[\u4e00-\u9fff]/);
    assert.match(operationNote(value, 'zh'), /[\u4e00-\u9fff]/);
  }
  assert.match(stateNote({ status: 'auth_required' }, 'en'), /pancake login/);
  assert.match(stateNote({ status: 'auth_required' }, 'zh'), /pancake login/);
  assert.match(stateNote({ status: 'cli_missing' }, 'en'), /Install Pancake CLI/);
  assert.match(stateNote({ status: 'cli_incompatible' }, 'zh'), /更新 Pancake CLI/);
  assert.doesNotMatch(messages.en.success(2) + messages.en.unavailable(1) + messages.en.preview, /[\u4e00-\u9fff]/);
  assert.match(operationNote({ status: 'error', operation: 'environment', message: 'RSA keys use their assigned environment.' }, 'zh'), /pancake login/);
});
