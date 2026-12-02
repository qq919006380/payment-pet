import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { createCliReader } from './cli.mjs';
import { paymentHistory } from './history.mjs';
import { PaymentWatcher } from './watcher.mjs';

const executable = process.argv[2];
if (!executable || !isAbsolute(executable)) throw new Error('An absolute CLI executable is required.');

let connection;
let configWatcher;
let operation;
let offer;
let closed = false;
let sleeping = false;

function emit(message) {
  if (!closed && !process.stdout.destroyed) process.stdout.write(JSON.stringify(message) + '\n');
}

function present(action, expiresAt, signal) {
  if (closed || signal.aborted || Date.now() > expiresAt) return Promise.resolve(false);
  return new Promise(resolve => {
    const id = randomUUID();
    const deadline = Math.min(expiresAt, Date.now() + 4500);
    const abort = () => finish(false);
    const timeout = setTimeout(abort, Math.max(0, deadline - Date.now()) + 500);
    function finish(presented) {
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
      if (offer?.id === id) offer = undefined;
      resolve(presented ? () => emit({ version: 1, type: 'presentation_saved', deliveryId: id }) : false);
    }
    signal.addEventListener('abort', abort, { once: true });
    offer = { id, finish };
    emit({ ...action, deliveryId: id, expiresAt: deadline });
  });
}

const watcher = new PaymentWatcher({ emit, present });

function watchDirectory() {
  configWatcher?.close();
  configWatcher = undefined;
  if (closed || !connection) return;
  const selected = connection;
  let observed;
  const detect = async () => {
    try {
      const stamp = await selected.reader.configStamp();
      if (closed || selected !== connection || active !== configWatcher) return;
      const changed = observed !== undefined && stamp !== observed;
      observed = stamp;
      if (changed) watcher.invalidate();
    } catch {
      // The polling loop reports configuration errors.
    }
  };
  let active;
  try {
    active = watch(selected.directory, (_event, filename) => {
      if (!filename || filename === 'config.json') void detect();
    });
    configWatcher = active;
    active.on('error', () => {
      active.close();
      if (configWatcher === active) configWatcher = undefined;
    });
    void detect();
  } catch {
    // A first login may create the directory after the pet starts polling.
  }
}

function stop() {
  if (closed) return;
  closed = true;
  operation?.abort();
  configWatcher?.close();
  watcher.stop();
  process.stdin.destroy();
}

async function changeEnvironment(environment) {
  if (operation || !connection || closed || sleeping) return;
  const selected = connection;
  const controller = new AbortController();
  operation = controller;
  const notify = (status, message) => {
    if (!closed && selected === connection) {
      emit({ version: 1, type: 'operation', directory: selected.directory, operation: 'environment', status, message });
    }
  };
  notify('pending', 'Verifying the selected environment…');
  watcher.pause();
  try {
    await selected.reader.setEnvironment(environment, controller.signal);
    controller.signal.throwIfAborted();
    notify('success', `Now using ${environment === 'prod' ? 'Production' : 'Test'}.`);
  } catch {
    notify('error', controller.signal.aborted
      ? 'Environment verification interrupted.'
      : 'Could not verify this environment. Check the current saved selection.');
  } finally {
    if (operation === controller) {
      operation = undefined;
      if (!closed) {
        watchDirectory();
        watcher.invalidate();
        if (!sleeping) watcher.resume();
      }
    }
  }
}

function configure(directory) {
  if (typeof directory !== 'string' || directory.length > 4096 || !isAbsolute(directory) || directory.includes('\0')) {
    throw new Error('Invalid directory');
  }
  const reader = createCliReader({ executable, directory });
  operation?.abort();
  operation = undefined;
  connection = { directory, reader };
  watcher.configure(reader, paymentHistory(directory));
  watchDirectory();
  watcher.start();
  if (!sleeping) watcher.resume();
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.stdout.on('error', stop);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.once('close', stop);
input.on('line', line => {
  if (closed) return;
  if (Buffer.byteLength(line) > 8192) {
    stop();
    return;
  }
  try {
    const value = JSON.parse(line);
    if (value?.version !== 1) throw new Error('Invalid protocol');
    switch (value.type) {
      case 'configure':
        configure(value.directory);
        break;
      case 'environment':
        if (value.environment !== 'test' && value.environment !== 'prod') throw new Error('Invalid environment');
        void changeEnvironment(value.environment);
        break;
      case 'presentation':
        if (typeof value.visible !== 'boolean') throw new Error('Invalid visibility');
        watcher.setPresentable(value.visible);
        break;
      case 'presented':
        if (typeof value.deliveryId !== 'string') throw new Error('Invalid delivery');
        if (offer?.id === value.deliveryId) offer.finish(true);
        break;
      case 'reconnect':
        if (connection) {
          watchDirectory();
          watcher.invalidate();
        }
        break;
      case 'sleep':
        sleeping = true;
        watcher.pause();
        break;
      case 'wake':
        sleeping = false;
        if (!operation) watcher.resume();
        break;
      case 'stop':
        stop();
        break;
      default:
        throw new Error('Unknown protocol message');
    }
  } catch {
    emit({ version: 1, type: 'protocol_error', message: 'The payment watcher received an invalid command.' });
  }
});
emit({ version: 1, type: 'ready' });
