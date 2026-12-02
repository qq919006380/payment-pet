import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const HISTORY_LIMIT = 8 * 1024 * 1024;
const invalidHistory = () => new Error('Invalid desktop payment history');

export function contextKey({ apiOrigin, merchantId, environment }) {
  return JSON.stringify([apiOrigin, merchantId, environment]);
}

export function historyContext(context) {
  return createHash('sha256').update(contextKey(context)).digest('hex');
}

async function optionalLstat(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function validateHistory(value) {
  if (value?.version !== 1 || !/^[a-f0-9]{64}$/.test(value.context ?? '')
    || !value.payments || typeof value.payments !== 'object' || Array.isArray(value.payments)) {
    throw invalidHistory();
  }
  for (const [id, entry] of Object.entries(value.payments)) {
    if (!/^PAY_[A-Za-z0-9]+$/.test(id) || !Number.isSafeInteger(entry?.createdAt)
      || typeof entry.pending !== 'boolean') throw invalidHistory();
  }
  return value;
}

/** Stores delivery state in the shared directory using the existing version 1 file format. */
export function paymentHistory(directory) {
  const key = join(directory, 'desktop-payments.json');

  async function checkDirectory() {
    const info = await optionalLstat(directory);
    if (!info?.isDirectory() || info.isSymbolicLink()) throw invalidHistory();
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw invalidHistory();
  }

  async function checkFile() {
    const info = await optionalLstat(key);
    if (info && (!info.isFile() || info.isSymbolicLink())) throw invalidHistory();
    return info;
  }

  return {
    key,
    async read() {
      await checkDirectory();
      const info = await checkFile();
      if (!info) return undefined;
      if (info.size > HISTORY_LIMIT) throw invalidHistory();
      const handle = await open(key, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const file = await handle.stat();
        if (!file.isFile() || file.size > HISTORY_LIMIT) throw invalidHistory();
        return validateHistory(JSON.parse(await handle.readFile('utf8')));
      } finally {
        await handle.close();
      }
    },
    async save(value) {
      const data = JSON.stringify(value) + '\n';
      if (Buffer.byteLength(data) > HISTORY_LIMIT) throw invalidHistory();
      await checkDirectory();
      await checkFile();
      const temporary = join(directory, `.desktop-payments-${randomUUID()}.tmp`);
      const handle = await open(temporary, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(data, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, key);
      } finally {
        await unlink(temporary).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
    },
  };
}
