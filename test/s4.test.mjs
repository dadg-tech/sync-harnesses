import assert from 'node:assert/strict';
import test from 'node:test';
import { makeTmpDir, readFile, runCli, writeFile } from './helpers.mjs';
import { generate } from '../src/profiles.mjs';
test('switching roles preserves manual content in four isolated clients', (t) => {
  const home = makeTmpDir(t);
  const file = writeFile(home + '/.codex/AGENTS.md', 'manual\n');
  for (const role of ['development', 'review']) {
    const dir = home + '/' + role;
    const { config } = generate(role, dir);
    assert.equal(runCli(['--apply'], { home, config: dir + '/config.json' }).status, 0);
    for (const target of config.rules[0].targets)
      assert.match(readFile(target.replace('~', home)), /Verify claims/);
  }
  assert.match(readFile(file), /^manual[\s\S]*read-only/);
  assert.doesNotMatch(readFile(file), /Implement/);
});

test('next mode plans by default and hooks require explicit selection', (t) => {
  const home = makeTmpDir(t);
  generate('review', home + '/profile');
  const options = { home, config: home + '/profile/config.json', env: { SYNC_HARNESSES_NEXT: '1' } };
  assert.equal(JSON.parse(runCli([], options).stdout).schema, 'sync-plan/v1');
  assert.throws(() => readFile(home + '/.codex/AGENTS.md'));
  assert.equal(runCli(['--hook=other', '--apply'], options).status, 2);
  assert.equal(runCli(['--hook=verify', '--apply'], options).status, 0);
  assert.equal(runCli(['--hook=verify', '--no-hooks', '--apply'], options).status, 0);
});
