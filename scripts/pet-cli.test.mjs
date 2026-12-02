import assert from 'node:assert/strict';
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCliReader } from '../watcher/cli.mjs';

async function cli(t, source) {
  const directory = await mkdtemp(join(tmpdir(), 'pancake cli & fixture '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, 'cli.mjs');
  await writeFile(script, '#!/usr/bin/env node\n' + source, { mode: 0o700 });
  const executable = process.platform === 'win32' ? join(directory, 'pancake.cmd') : script;
  if (process.platform === 'win32') {
    await writeFile(executable, `@echo off\r\n"${process.execPath}" "%~dp0cli.mjs" %*\r\n`);
  }
  return { directory, executable };
}

test('background queries reuse saved CLI auth and transfer JSON through private files', async t => {
  const fixture = await cli(t, `
    import assert from 'node:assert/strict';
    import { writeFile } from 'node:fs/promises';
    const credentialKey = 'WAFFO_PRIVATE_KEY';
    assert.equal(process.env[credentialKey], undefined);
    assert.deepEqual(process.argv.slice(2), ['graphql','query','--background','--file','-','--output','response.json','--json']);
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    const request = JSON.parse(input);
    assert.equal(request.query, 'query { me { id } }');
    await writeFile('response.json', JSON.stringify({ queryDirectory: process.cwd(), me: { id: 'MER_fixture' } }), { mode: 0o600 });
    console.log(JSON.stringify({
      schemaVersion:1, ok:true, data:{exported:true},
      meta:{apiOrigin:'https://example.test',merchantId:'MER_fixture',source:'stored',environmentVerified:true,actualEnvironment:'test'}
    }));
  `);
  const previous = process.env.WAFFO_PRIVATE_KEY;
  process.env.WAFFO_PRIVATE_KEY = 'fixture-only';
  const reader = createCliReader(fixture);
  if (previous === undefined) delete process.env.WAFFO_PRIVATE_KEY;
  else process.env.WAFFO_PRIVATE_KEY = previous;
  assert.equal(await reader.configStamp(), 'missing');
  const result = await reader.read('query { me { id } }', {}, new AbortController().signal);
  assert.deepEqual(result.context, { apiOrigin: 'https://example.test', merchantId: 'MER_fixture', environment: 'test' });
  assert.deepEqual(result.data.me, { id: 'MER_fixture' });
  await assert.rejects(lstat(result.data.queryDirectory), { code: 'ENOENT' });
  assert.equal(await reader.configStamp(), 'missing');
});

test('reports an older CLI and respects a rate-limit retry interval', async t => {
  const old = await cli(t, `console.log(JSON.stringify({schemaVersion:1,ok:false,error:{code:'INVALID_ARGUMENT',message:'Invalid command, missing argument, or unsupported option. Run pancake --help or pancake schema <command>.'}})); process.exitCode = 2;`);
  const limited = await cli(t, `console.log(JSON.stringify({schemaVersion:1,ok:false,error:{code:'RATE_LIMITED',details:{retryAfterMs:240000}}})); process.exitCode = 1;`);
  await assert.rejects(createCliReader(old).read('query { me { id } }', {}), { code: 'CLI_INCOMPATIBLE' });
  await assert.rejects(createCliReader(limited).read('query { me { id } }', {}), { code: 'RATE_LIMITED', retryAfterMs: 240000 });
});
