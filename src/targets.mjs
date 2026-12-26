import path from 'node:path';
import { expandUserPath, resolveUserPath } from './util.mjs';
import { loadRuleBlock, syncRuleBlocks } from './rules.mjs';
import { CODEX_MARKERS, syncOpencodeJson, syncMcpServersJson, syncCodexConfig } from './mcp.mjs';

// Build the ordered list of sync targets from a validated config.
export function buildTargets(config, { home, env = process.env, rulesDirOverride = null } = {}) {
  const baseDir = config.configDir;
  const resolvePath = (p) => resolveUserPath(p, { home, env, baseDir });
  const rulesDir = rulesDirOverride ?? resolvePath(config.rulesDir);

  // Group rule blocks by resolved target path so each file is reported and
  // written once, with blocks applied in config order.
  const ruleGroups = new Map();
  for (const rule of config.rules) {
    const expandedSource = expandUserPath(rule.source, { home, env });
    const sourcePath = path.isAbsolute(expandedSource)
      ? path.resolve(expandedSource)
      : path.resolve(rulesDir, expandedSource);
    const block = loadRuleBlock(rule, sourcePath);
    const ruleDef = { start: rule.start, end: rule.end, block };
    for (const target of rule.targets) {
      const targetPath = resolvePath(target.path);
      let group = ruleGroups.get(targetPath);
      if (!group) {
        group = { path: targetPath, optional: true, defs: [], markerOwners: new Map() };
        ruleGroups.set(targetPath, group);
      }
      const markerKey = `${rule.start}\u0000${rule.end}`;
      const owner = group.markerOwners.get(markerKey);
      if (owner !== undefined && owner !== rule.id) {
        throw new Error(
          `Duplicate marker pair targeting ${targetPath} in rules "${owner}" and "${rule.id}"`,
        );
      }
      group.markerOwners.set(markerKey, rule.id);
      if (!target.optional) group.optional = false;
      if (!group.defs.includes(ruleDef)) group.defs.push(ruleDef);
    }
  }

  const targets = [];
  for (const group of ruleGroups.values()) {
    const blocks = group.defs;
    targets.push({
      kind: 'rules',
      markers: blocks,
      label: group.path,
      path: group.path,
      optional: group.optional,
      sync: (current) => syncRuleBlocks(current, blocks),
    });
  }

  if (config.mcp.servers.length > 0) {
    const servers = config.mcp.servers;
    const seenMcpPaths = new Set();
    for (const target of config.mcp.targets) {
      const targetPath = resolvePath(target.path);
      if (seenMcpPaths.has(targetPath)) {
        throw new Error(`Duplicate mcp target path: ${targetPath}`);
      }
      seenMcpPaths.add(targetPath);
      if (ruleGroups.has(targetPath)) {
        throw new Error(`Target path is used by both rules and mcp: ${targetPath}`);
      }
      let sync;
      if (target.type === 'opencode') {
        sync = (current) => syncOpencodeJson(current, servers);
      } else if (target.type === 'codex') {
        sync = (current) => syncCodexConfig(current, servers);
      } else {
        // claude-code and cursor share the mcpServers JSON shape.
        sync = (current) => syncMcpServersJson(current, servers);
      }
      targets.push({
        kind: `mcp-${target.type}`,
        markers: target.type === 'codex' ? [CODEX_MARKERS] : null,
        names: servers.map(server => server.name),
        label: targetPath,
        path: targetPath,
        optional: target.optional,
        sync,
      });
    }
  }

  return targets;
}
