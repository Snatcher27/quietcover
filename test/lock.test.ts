import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

  /** What the lock file `name` in `directory` says about its holder: process id, boot id, start time. */
  const record = (directory: string, name: string) =>
    readFileSync(join(directory, `${name}.lock.1`), 'utf8').split(' ');

  void it(
    'does not take a reused process id for the holder: the start time and boot must match too',
    { skip: process.platform !== 'linux' },
    async () => {
      const directory = folder();
      const child = await holder('a', directory);
      try {
        const [pid, boot, start] = record(directory, 'a');
        assert.deepEqual(
          [pid, boot],
          [String(child.pid), readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()],
        );
        assert.match(start, /^\d+$/);
        // As if the holder had died, and this process, alive, had been given its id since.
        for (const left of [
          [pid, boot, String(Number(start) - 1)],
          [pid, '00000000-0000-0000-0000-000000000000', start],
        ]) {
          const other = folder();
          writeFileSync(join(other, 'a.lock.1'), left.join(' '));
          acquireLock('a', other)();
        }
        const same = folder();
        writeFileSync(join(same, 'a.lock.1'), [pid, boot, start].join(' '));
        assert.throws(() => acquireLock('a', same), LockHeldError);
      } finally {
        child.kill('SIGKILL');
        await once(child, 'exit');
      }
    },
  );

  void it('is kept in a folder of the home that only its owner can read', () => {
    const home = folder();
    const before = process.env.HOME;
    process.env.HOME = home;
    try {
      const directory = join(home, '.quietcover-locks');
      acquireLock('a')();
      assert.equal(statSync(directory).mode & 0o777, 0o700);
      chmodSync(directory, 0o755);
      acquireLock('a')();
      assert.equal(statSync(directory).mode & 0o777, 0o700);
    } finally {
      process.env.HOME = before;
    }
  });

  void it('refuses to run when the home folder is not an absolute path, so that no lock lands where the run started', () => {
    const cwd = folder();
    const code = `
      const { acquireLock } = await import(${JSON.stringify(new URL('../scripts/chain.ts', import.meta.url).href)});
      acquireLock('a');`;
    for (const HOME of ['', 'home', './home']) {
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        cwd,
        env: { PATH: process.env.PATH, HOME },
        encoding: 'utf8',
        timeout: 60_000,
      });
      assert.notEqual(run.status, 0, `HOME=${HOME}`);
      assert.match(run.stderr, /home folder .* is not an absolute path/);
      assert.deepEqual(readdirSync(cwd), []);
    }
  });

  void it('stops every script with its own exit code while another run holds it', () => {
    // A key made for this test. Each script stops at the lock, before it asks any node anything.
    const key = generatePrivateKey();
    const home = folder();
    const locks = join(home, '.quietcover-locks');
    mkdirSync(locks);
    const release = acquireLock(`quietcover-97-${privateKeyToAccount(key).address.toLowerCase()}`, locks);
    const directory = folder();
    const env = {
      PATH: process.env.PATH,
      HOME: home,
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
    }
  });
});
