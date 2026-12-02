import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const outputName = 'response.json';
const queryArgs = ['graphql', 'query', '--background', '--file', '-', '--output', outputName, '--json'];
const credentialOverrides = new Set(['WAFFO_MERCHANT_ID', 'WAFFO_PRIVATE_KEY', 'WAFFO_PRIVATE_KEY_FILE']);

function failure(code, retryAfterMs) {
  return Object.assign(new Error(code), { code, retryAfterMs });
}

function run(executable, args, input, cwd, env, signal) {
  signal?.throwIfAborted();
  let program = executable;
  let parameters = args;
  const batch = process.platform === 'win32' && executable.toLowerCase().endsWith('.cmd');
  if (batch) {
    // The arguments are fixed, and the query and variables travel over stdin.
    // /s removes the outer quotes. Reject percent expansion in the configured path.
    if (/[%"\r\n]/.test(executable)) throw failure('CLI_INCOMPATIBLE');
    const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
    if (!isAbsolute(systemRoot)) throw failure('CLI_INCOMPATIBLE');
    program = join(systemRoot, 'System32', 'cmd.exe');
    parameters = ['/d', '/v:off', '/s', '/c', `""${executable}" ${args.join(' ')}"`];
  }

  return new Promise((resolve, reject) => {
    const child = execFile(program, parameters, {
      cwd, env, signal, encoding: 'utf8', maxBuffer: 128 * 1024, timeout: 25000,
      windowsHide: true, windowsVerbatimArguments: batch,
    }, (error, stdout) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      if (error?.code === 'ENOENT') { reject(failure('CLI_MISSING')); return; }
      let result;
      try { result = JSON.parse(stdout); }
      catch { reject(failure('CLI_UNAVAILABLE')); return; }
      if (result?.schemaVersion !== 1) { reject(failure('CLI_INCOMPATIBLE')); return; }
      if (error || result.ok !== true) {
        const code = result?.error?.code;
        const message = result?.error?.message;
        const unsupported = code === 'INVALID_ARGUMENT' && typeof message === 'string'
          && (message.includes('--background') || message.includes('unsupported option'));
        const retry = result?.error?.details?.retryAfterMs;
        reject(failure(unsupported ? 'CLI_INCOMPATIBLE' : typeof code === 'string' ? code : 'CLI_UNAVAILABLE',
          Number.isSafeInteger(retry) && retry >= 0 ? retry : undefined));
        return;
      }
      resolve(result);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function queryContext(meta) {
  if (!meta || typeof meta.apiOrigin !== 'string') throw failure('CLI_INCOMPATIBLE');
  if (meta.source !== 'stored' || typeof meta.merchantId !== 'string' || !meta.merchantId) throw failure('AUTH_REQUIRED');
  if (!meta.environmentVerified || !['prod', 'test'].includes(meta.actualEnvironment)) throw failure('ENVIRONMENT_MISMATCH');
  return { apiOrigin: meta.apiOrigin, merchantId: meta.merchantId, environment: meta.actualEnvironment };
}

export function createCliReader({ executable, directory }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    key.toUpperCase() !== 'WAFFO_CONFIG_DIR' && !credentialOverrides.has(key.toUpperCase())));
  env.WAFFO_CONFIG_DIR = directory;
  return {
    async configStamp() {
      // Metadata detects ordinary atomic login/env writes without reading the credentials.
      try {
        const file = await lstat(join(directory, 'config.json'), { bigint: true });
        if (!file.isFile()) throw failure('INVALID_CONFIG');
        return [file.dev, file.ino, file.mtimeNs, file.size].join(':');
      } catch (error) {
        if (error.code === 'ENOENT') return 'missing';
        throw error;
      }
    },
    async read(document, variables, signal) {
      const temporary = await mkdtemp(join(tmpdir(), 'pancake-pet-query-'));
      try {
        const result = await run(executable, queryArgs, JSON.stringify({ query: document, variables }), temporary, env, signal);
        const context = queryContext(result.meta);
        if (result.data?.exported !== true) throw failure('CLI_UNAVAILABLE');
        const output = join(temporary, outputName);
        const file = await lstat(output);
        if (!file.isFile() || file.size > 2 * 1024 * 1024) throw failure('CLI_UNAVAILABLE');
        const data = JSON.parse(await readFile(output, 'utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw failure('CLI_UNAVAILABLE');
        return { data, context };
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
    async setEnvironment(environment, signal) {
      if (!['prod', 'test'].includes(environment)) throw failure('ENVIRONMENT_MISMATCH');
      await run(executable, ['env', environment, '--json'], '', tmpdir(), env, signal);
    },
  };
}
