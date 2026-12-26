import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { run } from '../src/cli.mjs';
import { makeTmpDir, readFile, runCli, writeFile } from './helpers.mjs';

function setup(t) {
  const home = makeTmpDir(t);
  const first = home+'/first.md';
  const last = home+'/last.md';
  const config = writeFile(home+'/config.json',JSON.stringify({
    rulesDir:'rules',rules:[{id:'demo',targets:[first,last]}],
  }));
  writeFile(home+'/rules/demo.md','managed');
  writeFile(first,'manual\n');
  return {home,first,last,config};
}

test('a write failure rolls back preceding targets', async t => {
  const {home,first,last,config} = setup(t);
  const rename = fs.renameSync;
  let failed = false;
  t.mock.method(fs,'renameSync',(a,b) => {
    if (b === last) { failed = true; throw new Error('injected'); }
    return rename(a,b);
  });
  const code = await run(['--apply','--config',config],{home,stdout:()=>{},stderr:()=>{}});
  assert.equal(code,1);
  assert.ok(failed);
  assert.equal(readFile(first),'manual\n');
  assert.ok(!fs.existsSync(last));
});

test('a concurrent edit after planning survives the rollback', async t => {
  const {home,first,last,config} = setup(t);
  const rename = fs.renameSync;
  t.mock.method(fs,'renameSync',(a,b) => {
    if (b === first) writeFile(last,'other writer');
    return rename(a,b);
  });
  assert.equal(await run(['--apply','--config',config],{home,stdout:()=>{},stderr:()=>{}}),1);
  assert.equal(readFile(first),'manual\n');
  assert.equal(readFile(last),'other writer');
});

test('recover keeps manual edits, refuses changed blocks and preserves journal on no-op',t => {
  const {home,first,last,config} = setup(t);
  const cli = option => runCli([option],{home,config});
  assert.equal(cli('--apply').status,0);
  const state = home+'/.local/state/sync-harnesses';
  const journal = state+'/'+fs.readdirSync(state)[0];
  assert.equal(fs.statSync(journal).mode & 0o777,0o600);
  assert.ok(!readFile(journal).includes('manual'));
  assert.match(cli('--apply').stdout,/0 updated/);
  const saved = readFile(last);
  writeFile(last,saved.replace('managed','manual override'));
  assert.equal(cli('--recover').status,1);
  assert.match(readFile(first),/managed/);
  writeFile(last,saved);
  writeFile(first,'additional\n'+readFile(first)+'footer\n');
  assert.equal(cli('--recover').status,0);
  assert.equal(readFile(first),'additional\nmanual\nfooter\n');
  assert.doesNotMatch(readFile(first),/managed/);
  assert.ok(!fs.existsSync(last));
  assert.equal(cli('--recover').status,0);
});

test('restore only managed JSON entries',t => {
  const home = makeTmpDir(t);
  const file = writeFile(home+'/cursor.json','{"custom":1,"mcpServers":{"kb":{"command":"old"}}}');
  const config = writeFile(home+'/config.json',JSON.stringify({mcp:{
    targets:[{path:file,type:'cursor'}],servers:{kb:{command:'next'}},
  }}));
  assert.equal(runCli(['--apply'],{home,config}).status,0);
  writeFile(file,JSON.stringify({...JSON.parse(readFile(file)),custom:2}));
  assert.equal(runCli(['--recover'],{home,config}).status,0);
  assert.deepEqual(JSON.parse(readFile(file)),{custom:2,mcpServers:{kb:{command:'old'}}});
});

test('a rollback conflict preserves the external edit and still restores earlier files', async t => {
  const {home,first,last,config} = setup(t);
  const third = home+'/third.md';
  const settings = JSON.parse(readFile(config));
  settings.rules[0].targets.push(third);
  writeFile(config,JSON.stringify(settings));
  const rename = fs.renameSync;
  t.mock.method(fs,'renameSync',(a,b) => {
    if (b === third) {
      writeFile(last,'other writer');
      throw new Error('injected');
    }
    return rename(a,b);
  });
  assert.equal(await run(['--apply','--config',config],{home,stdout:()=>{},stderr:()=>{}}),1);
  assert.equal(readFile(last),'other writer');
  assert.equal(readFile(first),'manual\n');
  assert.equal(runCli(['--apply'],{home,config}).status,1);
});

test('apply cannot replace a symbolic link with a regular file', t => {
  const {home,first,last,config} = setup(t);
  fs.symlinkSync(writeFile(home+'/original','linked'),last);
  assert.equal(runCli(['--apply'],{home,config}).status,1);
  assert.ok(fs.lstatSync(last).isSymbolicLink());
  assert.equal(readFile(first),'manual\n');
});

test('recover restores distinct duplicate blocks at their original positions', t => {
  const {home,first,config} = setup(t);
  const block = text => '<!-- sync-harnesses:demo:start -->\n'+text+'\n<!-- sync-harnesses:demo:end -->';
  const before = 'intro\n'+block('first')+'\nmiddle\n\n'+block('second')+'\n'+block('third')+'\n'+block('fourth')+'\nend';
  writeFile(first,before);
  assert.equal(runCli(['--apply'],{home,config}).status,0);
  const applied = readFile(first);
  writeFile(first,'edited\n'+applied);
  assert.equal(runCli(['--recover'],{home,config}).status,1);
  assert.equal(readFile(first),'edited\n'+applied);
  writeFile(first,applied);
  assert.equal(runCli(['--recover'],{home,config}).status,0);
  assert.equal(readFile(first),before);
});
