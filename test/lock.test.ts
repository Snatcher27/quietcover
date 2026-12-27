import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { acquireLock, LockHeldError } from '../scripts/chain.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const folder = () => mkdtempSync(join(tmpdir(), 'quietcover-lock-'));

/** A process that takes the lock and then stays until it is killed. */
async function holder(name: string, directory: string) {
  const code = `
    const { acquireLock } = await import('./scripts/chain.ts');
    acquireLock(${JSON.stringify(name)}, ${JSON.stringify(directory)});
    console.log('held');
    setInterval(() => undefined, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT });
  await once(child.stdout, 'data');
  return child;
}

void describe('the lock of an account', () => {
  void it('lets one run in at a time, and the next once it is released', () => {
    const directory = folder();
    const release = acquireLock('a', directory);
    assert.throws(() => acquireLock('a', directory), LockHeldError);
    acquireLock('b', directory)();
    release();
    acquireLock('a', directory)();
    acquireLock('a', directory)();
    // Old lock files are cleared away.
    assert.equal(readdirSync(directory).filter((file) => file.startsWith('a.')).length, 1);
  });

  void it('is kept from other processes while its holder lives, and taken over once it died', async () => {
    const directory = folder();
    const child = await holder('a', directory);
    try {
      assert.throws(() => acquireLock('a', directory), new RegExp(`process ${String(child.pid)}`));
    } finally {
      child.kill('SIGKILL');
      await once(child, 'exit');
    }
    const release = acquireLock('a', directory);
    assert.throws(() => acquireLock('a', directory), LockHeldError);
    release();
  });

  void it('goes to only one of many that find a dead holder at once', async () => {
    const directory = folder();
    const dead = await holder('a', directory);
    dead.kill('SIGKILL');
    await once(dead, 'exit');
    const code = `
      const { acquireLock } = await import('./scripts/chain.ts');
      try { acquireLock('a', ${JSON.stringify(directory)}); console.log('won'); }
      catch (error) { console.log(error.name); }
      setTimeout(() => undefined, 3000);`;
    const outputs = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT });
        const [data] = (await once(child.stdout, 'data')) as [Buffer];
        await once(child, 'exit');
        return data.toString().trim();
      }),
    );
    assert.equal(outputs.filter((output) => output === 'won').length, 1, outputs.join());
    assert.equal(outputs.filter((output) => output === 'LockHeldError').length, 7, outputs.join());
  });

  void it('stops every script with its own exit code while another run holds it', () => {
    // A key made for this test. Each script stops at the lock, before it asks any node anything.
    const key = generatePrivateKey();
    const name = `quietcover-97-${privateKeyToAccount(key).address.toLowerCase()}`;
    const release = acquireLock(name);
    const directory = folder();
    const env = {
      PATH: process.env.PATH,
      DEPLOYER_PRIVATE_KEY: key,
      MAX_SPEND_BNB: '0',
      BSC_RPC: 'http://127.0.0.1:1',
      DEPLOYMENT_FILE: join(directory, 'deployment.json'),
      REHEARSAL_KEYS_FILE: join(directory, 'keys.json'),
    };
    try {
      for (const args of [
        ['deploy.ts'],
        ['keeper.ts'],
        ['keeper.ts', 'once'],
        ['visitor.ts', 'maintain'],
        ['visitor.ts', 'visitor-round'],
        ['rehearsal.ts'],
      ]) {
        const [script, ...rest] = args;
        const run = spawnSync(process.execPath, [join(ROOT, 'scripts', script), ...rest], { env, timeout: 60_000 });
        assert.equal(run.status, 75, `${args.join(' ')}: ${String(run.stderr)}`);
        assert.match(String(run.stderr), /another run .* holds the lock/);
      }
      assert.deepEqual(readdirSync(directory), []);
    } finally {
      release();
      // The scripts' own directory, so what was left for this key is removed.
      for (const file of readdirSync('/tmp').filter((found) => found.startsWith(name))) rmSync(join('/tmp', file));
    }
  });
});
