import fs from 'node:fs';
import path from 'node:path';
import { expandEnv, expandHome, isPlainObject, writeFileAtomic } from './util.mjs';
import { MCP_TARGET_TYPES } from './mcp.mjs';
import { defaultMarkers } from './rules.mjs';

export const DEFAULT_CONFIG_DIR = path.join('.config', 'sync-harnesses');

function fail(message) {
  throw new Error(message);
}

function assertAllowedKeys(obj, allowed, where) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(`Unknown key "${key}" in ${where}`);
  }
}

function normalizeTarget(raw, where) {
  if (typeof raw === 'string') {
    if (raw.trim() === '') fail(`${where} path must be a non-empty string`);
    return { path: raw, optional: false };
  }
  if (!isPlainObject(raw)) {
    fail(`${where} must be a string path or an object with { path, optional }`);
  }
  assertAllowedKeys(raw, ['path', 'optional'], where);
  if (typeof raw.path !== 'string' || raw.path.trim() === '') {
    fail(`${where}.path must be a non-empty string`);
  }
  if (raw.optional !== undefined && typeof raw.optional !== 'boolean') {
    fail(`${where}.optional must be a boolean`);
  }
  return { path: raw.path, optional: raw.optional === true };
}

function validateRule(raw, index, seenIds) {
  const where = `rules[${index}]`;
  if (!isPlainObject(raw)) fail(`${where} must be an object`);
  assertAllowedKeys(raw, ['id', 'source', 'startMarker', 'endMarker', 'targets'], where);
  if (typeof raw.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw.id)) {
    fail(`${where}.id must be a string matching [A-Za-z0-9][A-Za-z0-9._-]*`);
  }
  if (seenIds.has(raw.id)) fail(`Duplicate rule id: ${raw.id}`);
  seenIds.add(raw.id);

  const source = raw.source ?? `${raw.id}.md`;
  if (typeof source !== 'string' || source.trim() === '') {
    fail(`${where}.source must be a non-empty string`);
  }

  const hasStart = raw.startMarker !== undefined;
  const hasEnd = raw.endMarker !== undefined;
  if (hasStart !== hasEnd) {
    fail(`${where}: startMarker and endMarker must be provided together`);
  }
  let start;
  let end;
  if (hasStart) {
    if (
      typeof raw.startMarker !== 'string' ||
      raw.startMarker.trim() === '' ||
      typeof raw.endMarker !== 'string' ||
      raw.endMarker.trim() === ''
    ) {
      fail(`${where}: startMarker and endMarker must be non-empty strings`);
    }
    start = raw.startMarker;
    end = raw.endMarker;
    if (start === end) fail(`${where}: startMarker and endMarker must differ`);
    if (start.includes(end) || end.includes(start)) {
      fail(`${where}: startMarker and endMarker must not contain each other`);
    }
  } else {
    ({ start, end } = defaultMarkers(raw.id));
  }

  if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
    fail(`${where}.targets must be a non-empty array`);
  }
  const targets = raw.targets.map((target, i) => normalizeTarget(target, `${where}.targets[${i}]`));

  return { id: raw.id, source, start, end, targets };
}

function validateServer(name, raw) {
  const where = `mcp.servers.${name}`;
  if (name.trim() === '') fail('mcp.servers keys must be non-empty server names');
  if (!isPlainObject(raw)) fail(`${where} must be an object`);
  assertAllowedKeys(raw, ['command', 'args', 'env'], where);
  if (typeof raw.command !== 'string' || raw.command.trim() === '') {
    fail(`${where}.command must be a non-empty string`);
  }
  let args = [];
  if (raw.args !== undefined) {
    if (!Array.isArray(raw.args) || raw.args.some((arg) => typeof arg !== 'string')) {
      fail(`${where}.args must be an array of strings`);
    }
    args = [...raw.args];
  }
  let env = {};
  if (raw.env !== undefined) {
    if (!isPlainObject(raw.env)) fail(`${where}.env must be an object mapping names to strings`);
    for (const [key, value] of Object.entries(raw.env)) {
      if (key.trim() === '') fail(`${where}.env keys must be non-empty`);
      if (typeof value !== 'string') fail(`${where}.env.${key} must be a string`);
    }
    env = { ...raw.env };
  }
  return { name, command: raw.command, args, env };
}

function validateMcpTarget(raw, index) {
  const where = `mcp.targets[${index}]`;
  if (!isPlainObject(raw)) fail(`${where} must be an object with { type, path }`);
  assertAllowedKeys(raw, ['type', 'path', 'optional'], where);
  if (typeof raw.type !== 'string' || !MCP_TARGET_TYPES.includes(raw.type)) {
    fail(`${where}.type must be one of: ${MCP_TARGET_TYPES.join(', ')}`);
  }
  if (typeof raw.path !== 'string' || raw.path.trim() === '') {
    fail(`${where}.path must be a non-empty string`);
  }
  if (raw.optional !== undefined && typeof raw.optional !== 'boolean') {
    fail(`${where}.optional must be a boolean`);
  }
  return { type: raw.type, path: raw.path, optional: raw.optional === true };
}

function validateMcp(raw) {
  if (!isPlainObject(raw)) fail('mcp must be an object');
  assertAllowedKeys(raw, ['servers', 'targets'], 'mcp');

  if (raw.servers !== undefined && raw.servers !== null && !isPlainObject(raw.servers)) {
    fail('mcp.servers must be an object mapping server names to definitions');
  }
  if (raw.servers === null) {
    fail('mcp.servers must be an object mapping server names to definitions');
  }
  const rawServers = raw.servers ?? {};
  const serverNames = Object.keys(rawServers);
  if (serverNames.length === 0 && raw.targets !== undefined) {
    fail('mcp.targets is defined but mcp.servers is empty');
  }
  if (serverNames.length === 0) return { servers: [], targets: [] };
  if (raw.targets === undefined) fail('mcp.servers is defined but mcp.targets is missing');
  if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
    fail('mcp.targets must be a non-empty array');
  }
  const servers = serverNames.map((name) => validateServer(name, rawServers[name]));
  const targets = raw.targets.map((target, index) => validateMcpTarget(target, index));
  return { servers, targets };
}

export function validateConfig(raw, configPath = '<config>') {
  if (!isPlainObject(raw)) fail(`Config must be a JSON object: ${configPath}`);
  assertAllowedKeys(raw, ['$schema', 'rulesDir', 'rules', 'mcp'], 'config');

  const rulesDir = raw.rulesDir ?? './rules';
  if (typeof rulesDir !== 'string' || rulesDir.trim() === '') {
    fail('rulesDir must be a non-empty string');
  }

  let rules = [];
  if (raw.rules !== undefined) {
    if (!Array.isArray(raw.rules)) fail('rules must be an array');
    const seenIds = new Set();
    rules = raw.rules.map((rule, index) => validateRule(rule, index, seenIds));
  }

  let mcp = { servers: [], targets: [] };
  if (raw.mcp !== undefined) mcp = validateMcp(raw.mcp);

  if (rules.length === 0 && mcp.servers.length === 0) {
    fail('Config defines nothing to sync (add at least one rule or mcp server)');
  }

  return {
    configPath,
    configDir: path.dirname(configPath),
    rulesDir,
    rules,
    mcp,
  };
}

export function loadConfig(configPath) {
  let text;
  try {
    text = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      fail(
        `Config not found: ${configPath}. ` +
          'Run "sync-harnesses --init" to create a starter config, or pass --config <path>.',
      );
    }
    throw err;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    fail(`Invalid JSON in config ${configPath}`);
  }
  return validateConfig(raw, configPath);
}

// --config > $SYNC_HARNESSES_CONFIG > ~/.config/sync-harnesses/config.json
export function resolveConfigPath({ configArg, env = process.env, cwd = process.cwd(), home } = {}) {
  const raw =
    configArg ??
    (typeof env.SYNC_HARNESSES_CONFIG === 'string' && env.SYNC_HARNESSES_CONFIG.trim() !== ''
      ? env.SYNC_HARNESSES_CONFIG
      : null);
  if (raw != null) {
    const expanded = expandHome(expandEnv(raw, env), home);
    return path.resolve(cwd, expanded);
  }
  return path.join(home, DEFAULT_CONFIG_DIR, 'config.json');
}

export function starterConfig() {
  return {
    rulesDir: './rules',
    rules: [
      {
        id: 'team-guidelines',
        source: 'team-guidelines.md',
        targets: [
          '~/.claude/CLAUDE.md',
          '~/.codex/AGENTS.md',
          '~/.config/opencode/AGENTS.md',
          { path: '~/.cursor/rules/team-guidelines.mdc', optional: true },
        ],
      },
    ],
    mcp: {
      servers: {
        example: {
          command: 'npx',
          args: ['-y', 'example-mcp-server'],
        },
      },
      targets: [
        { type: 'opencode', path: '~/.config/opencode/opencode.json' },
        { type: 'codex', path: '~/.codex/config.toml' },
        { type: 'claude-code', path: '~/.claude.json' },
        { type: 'cursor', path: '~/.cursor/mcp.json' },
      ],
    },
  };
}

export function starterRuleMarkdown() {
  return [
    '# Team guidelines',
    '',
    '- Keep changes small and reviewable.',
    '- Run tests before opening a pull request.',
    '- Prefer existing project conventions over new abstractions.',
    '',
  ].join('\n');
}

export function initConfig(configPath) {
  if (fs.existsSync(configPath)) {
    fail(`Refusing to overwrite existing config: ${configPath}`);
  }
  const config = starterConfig();
  const configDir = path.dirname(configPath);
  const rulesDir = path.resolve(configDir, config.rulesDir);
  const rulePath = path.join(rulesDir, 'team-guidelines.md');

  fs.mkdirSync(rulesDir, { recursive: true });
  let createdRule = false;
  if (!fs.existsSync(rulePath)) {
    writeFileAtomic(rulePath, starterRuleMarkdown());
    createdRule = true;
  }
  writeFileAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return { configPath, rulePath, createdRule };
}
