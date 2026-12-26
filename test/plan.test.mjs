import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTmpDir, runCli, writeFile } from './helpers.mjs';

test('plan and apply preflight every target without exposing content', t => {
  const cwd = makeTmpDir(t);
  const config = path.join(cwd, 'config.json');
  const first = path.join(cwd, 'first.md');
  const last = path.join(cwd, 'last.md');
  const secret = 'fixture-sentinel-184';
  const cli = mode => runCli([mode, '--config', config], { home: cwd, cwd });
  writeFile(config, JSON.stringify({ rulesDir: './rules', rules: [{ id: 'demo', targets: [first, last] }] }));
  writeFile(path.join(cwd, 'rules/demo.md'), 'API_KEY=' + secret);
  writeFile(last, '<!-- sync-harnesses:demo:start -->\n' + secret);
  for (const mode of ['--plan', '--check', '--apply']) {
    const result = cli(mode);
    assert.equal(result.status, 1);
    assert.ok(!(result.stdout + result.stderr).includes(secret));
    assert.ok(!fs.existsSync(first));
    if (mode === '--plan') {
      assert.equal(result.stdout, cli(mode).stdout);
      assert.deepEqual(JSON.parse(result.stdout).targets.map(t => t.status), ['changed', 'error']);
    }
  }
  fs.unlinkSync(last);
  assert.equal(cli('--plan').status, 0);
  assert.ok(!fs.existsSync(first));
  writeFile(config, '{"token":"' + secret + '"');
  assert.equal(cli('--plan').status, 2);
  assert.ok(!cli('--plan').stderr.includes(secret));
});

test('MCP credentials never appear in a plan, check diff or JSON parse error', t => {
  const cwd = makeTmpDir(t);
  const config = path.join(cwd, 'config.json');
  const target = path.join(cwd, 'mcp.json');
  const secret = 'sentinel-opaque-value';
  writeFile(config, JSON.stringify({ mcp: {
    servers: { demo: { command: 'demo', env: { CUSTOM: secret } } },
    targets: [{ type: 'cursor', path: target }],
  } }));
  for (const contents of ['{}', '{"key":' + secret]) {
    writeFile(target, contents);
    for (const mode of ['--plan', '--check']) {
      const result = runCli([mode, '--config', config], { home: cwd, cwd });
      assert.equal(result.status, mode === '--plan' && contents === '{}' ? 0 : 1);
      assert.ok(!(result.stdout + result.stderr).includes(secret));
      assert.equal(fs.readFileSync(target, 'utf8'), contents);
    }
  }
});
