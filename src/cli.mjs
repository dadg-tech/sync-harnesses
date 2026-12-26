import {generate,verifyTargets} from './profiles.mjs';
import fs from 'node:fs';
import { transaction } from './recovery.mjs';
import os from 'node:os';
import path from 'node:path';
import { unifiedDiff } from './diff.mjs';
import { initConfig, loadConfig, resolveConfigPath } from './config.mjs';
import { resolveUserPath, isDirectory, readIfExists } from './util.mjs';
import { buildTargets } from './targets.mjs';

export const HELP_TEXT = `sync-harnesses — idempotently sync AI coding-agent rules and MCP server configs.

Usage:
  sync-harnesses [--recover | --plan | --check | --apply] [--config <path>] [--rules-dir <path>]
  sync-harnesses --init [--config <path>]
  sync-harnesses --help

Modes:
  --recover          Restore the last successful apply for this config
  --plan             Print JSON statuses without writing files or showing content.
  --check            Dry-run: print status and a unified diff for every target
                     that drifted; exit 1 when anything is out of sync.
  --apply            Write changes idempotently (default when no mode is given).
  --init             Create a starter config and example rule if missing.
  -h, --help         Show this help.

Options:
  --config <path>    Config file. Defaults to $SYNC_HARNESSES_CONFIG, then
                     ~/.config/sync-harnesses/config.json.
  --rules-dir <path> Override rulesDir from the config file
                     (also $SYNC_HARNESSES_RULES_DIR).

Environment:
  SYNC_HARNESSES_CONFIG      Default config file path.
  SYNC_HARNESSES_RULES_DIR   Default rules directory override.

Exit codes:
  0  success, or already in sync
  1  drift or target errors (--check); target errors (--apply)
  2  usage, config, or rule-source errors
`;

function requireOptionValue(flag, value) {
  if (value === undefined || value === '') throw new Error(`Missing value for ${flag}`);
  if (value.startsWith('-')) {
    throw new Error(`Invalid value for ${flag}: ${JSON.stringify(value)} (must not start with "-")`);
  }
  return value;
}

export function parseArgs(argv) {
  let mode = null;
  let config = null;
  let rulesDir = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { mode: 'help', config: null, rulesDir: null };
    if (arg === '--recover' || arg === '--plan' || arg === '--check' || arg === '--apply' || arg === '--init') {
      const next = arg.slice(2);
      if (mode && mode !== next) throw new Error(`Conflicting flags: --${mode} and --${next}`);
      mode = next;
      continue;
    }
    if (arg === '--config' || arg.startsWith('--config=')) {
      const value = arg.startsWith('--config=')
        ? requireOptionValue('--config', arg.slice('--config='.length))
        : requireOptionValue('--config', argv[++i]);
      config = value;
      continue;
    }
    if (arg === '--rules-dir' || arg.startsWith('--rules-dir=')) {
      const value = arg.startsWith('--rules-dir=')
        ? requireOptionValue('--rules-dir', arg.slice('--rules-dir='.length))
        : requireOptionValue('--rules-dir', argv[++i]);
      rulesDir = value;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return { mode: mode ?? 'apply', config, rulesDir };
}

function shouldSkipOptional(target) {
  if (!target.optional) return false;
  if (fs.existsSync(target.path)) return false;
  return !isDirectory(path.dirname(target.path));
}

export async function run(argv, io = {}) {
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const home = io.home ?? (env.HOME || os.homedir());

  let args;
  const hook=argv.includes('--hook=verify') && !argv.includes('--no-hooks');
  argv=argv.filter(arg=>arg!=='--hook=verify' && arg!=='--no-hooks');
  try {
    if (argv[0] === '--profile' && argv.length === 3) {
      stdout(JSON.stringify(generate(argv[1],path.resolve(cwd,argv[2])))+'\n');
      return 0;
    }
    const implicit=!argv.some(arg=>['--plan','--apply','--recover','--check','--init','--help','-h'].includes(arg));
    if(implicit && env.SYNC_HARNESSES_NEXT==='1') argv=['--plan',...argv];
    args = parseArgs(argv);
    if(implicit && args.mode==='apply' && process.stderr.isTTY) stderr('The next major defaults to --plan. Use --apply in automation.\n');
  } catch (err) {
    stderr(`sync-harnesses: ${err.message}\n`);
    return 2;
  }

  if (args.mode === 'help') {
    stdout(HELP_TEXT);
    return 0;
  }

  if (args.mode === 'init') {
    if (args.rulesDir != null) {
      stderr('sync-harnesses: --rules-dir cannot be used with --init\n');
      return 2;
    }
    try {
      const configPath = resolveConfigPath({ configArg: args.config, env, cwd, home });
      const result = initConfig(configPath);
      stdout(`Created config: ${result.configPath}\n`);
      stdout(
        result.createdRule
          ? `Created example rule: ${result.rulePath}\n`
          : `Example rule already exists: ${result.rulePath}\n`,
      );
      stdout('Next: edit the config, then run:\n');
      stdout(`  sync-harnesses --config ${JSON.stringify(result.configPath)} --check\n`);
      return 0;
    } catch (err) {
      stderr(`sync-harnesses: ${err.message}\n`);
      return 2;
    }
  }

  const mode = args.mode;
  const configPath = resolveConfigPath({ configArg: args.config, env, cwd, home });

  if (mode === 'recover') {
    try {
      const restored = transaction(home, configPath, [], true);
      stdout(`Restored ${restored} target(s)\n`);
      return 0;
    } catch {
      stderr('Recovery conflict or unavailable journal. Review managed targets.\n');
      return 1;
    }
  }

  let targets;
  try {
    const config = loadConfig(configPath);
    const rulesDirArg =
      args.rulesDir ??
      (typeof env.SYNC_HARNESSES_RULES_DIR === 'string' && env.SYNC_HARNESSES_RULES_DIR.trim() !== ''
        ? env.SYNC_HARNESSES_RULES_DIR
        : null);
    const rulesDirOverride =
      rulesDirArg != null ? resolveUserPath(rulesDirArg, { home, env, baseDir: cwd }) : null;
    targets = buildTargets(config, { home, env, rulesDirOverride }).filter((t) => !shouldSkipOptional(t));
  } catch (err) {
    const message = mode === 'plan' ? 'Invalid configuration or rule source'
      : err.message;
    stderr(`sync-harnesses: ${message}\n`);
    return 2;
  }

  const plan = targets.map(target => {
    try {
      if (fs.lstatSync(target.path,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Symbolic link target');
      const current = readIfExists(target.path);
      const next = target.sync(current);
      const changed = next.changed && (current ?? '') !== next.content;
      return { target, current, next, status: changed ? 'changed' : 'unchanged' };
    } catch (err) {
      const error = err.message.startsWith('Malformed markers') ? 'Malformed markers' : 'Cannot read or sync target';
      return { target, status: 'error', error };
    }
  });
  const failed = plan.some(item => item.error);
  if (mode === 'plan') {
    const rows = plan.map(({ target, status, error }) => ({ path: target.path, kind: target.kind, status, error }));
    stdout(JSON.stringify({ schema: 'sync-plan/v1', targets: rows }) + '\n');
    return failed ? 1 : 0;
  }

  if (mode === 'apply' && !failed) {
    const changes = plan.filter(item => item.status === 'changed');
    try {
      if (changes.length) transaction(home, configPath, changes);
      if (hook) verifyTargets(targets);
    } catch {
      stderr('Apply failed. Check for concurrent changes and pending recovery.\n');
      return 1;
    }
  }

  let outOfSync = 0;
  let updated = 0;
  let unchanged = 0;
  let errors = 0;
  const applyLog = [];

  for (const { target, current, next, status, error } of plan) {
    if (error) {
      errors++;
      const message = `ERROR   ${target.label}: ${error}`;
      if (mode === 'check') stderr(message + '\n');
      else applyLog.push(message);
      continue;
    }

    const before = current ?? '';
    const changed = status === 'changed';
    if (mode === 'check') {
      if (changed) {
        outOfSync++;
        stdout(`CHANGED ${target.label}\n`);
        const oldLabel = current == null ? '/dev/null' : `${target.path} (current)`;
        const newLabel = `${target.path} (expected)`;
        const diff = unifiedDiff(before, next.content, oldLabel, newLabel);
        const sensitive = /token|secret|password|api[_-]?key|authorization|bearer |private key|sk-[\w-]+/i;
        if (target.kind.startsWith('mcp-') || sensitive.test(before) || sensitive.test(next.content)) {
          stdout(diff.split('\n').slice(0, 2).join('\n') + '\n@@ [redacted] @@\n');
        } else {
          stdout(diff);
        }
      } else {
        stdout(`OK      ${target.label}\n`);
      }
    } else if (changed && failed) {
      applyLog.push(`SKIPPED ${target.label}`);
    } else if (changed) {
      updated++;
      applyLog.push(`UPDATED ${target.label}`);
    } else {
      unchanged++;
      applyLog.push(`UNCHANGED ${target.label}`);
    }
  }

  if (mode === 'check') {
    stdout('\n');
    if (errors > 0) {
      stdout(
        `SUMMARY: ${errors} error(s), ${outOfSync} target(s) out of sync, ` +
          `${targets.length - outOfSync - errors} in sync\n`,
      );
      return 1;
    }
    stdout(`SUMMARY: ${outOfSync} out of sync, ${targets.length - outOfSync} in sync\n`);
    return outOfSync > 0 ? 1 : 0;
  }

  for (const line of applyLog) stdout(`${line}\n`);
  stdout('\n');
  stdout(
    `SUMMARY: ${updated} updated, ${unchanged} unchanged` +
      `${errors ? `, ${errors} error(s)` : ''}\n`,
  );
  return errors > 0 ? 1 : 0;
}
