import fs from 'node:fs';
import path from 'node:path';

const roles = {
  development: 'Implement scoped changes and run the affected tests.',
  review: 'Inspect changes read-only. Report reproducible issues with file and line.',
};
export function profile(role) {
  if (!Object.hasOwn(roles, role)) throw new Error('Unknown role');
  const text = 'Read project instructions first. Verify claims against current files.\n' + roles[role] + '\n';
  const targets = [
    '~/.claude/CLAUDE.md',
    '~/.codex/AGENTS.md',
    '~/.cursor/rules/team.mdc',
    '~/.config/opencode/AGENTS.md',
  ];
  return {
    role,
    text,
    bytes: Buffer.byteLength(text),
    unsupported: ['permissions', 'hooks'],
    config: { rulesDir: 'rules', rules: [{ id: 'team', targets }] },
  };
}
export function generate(role, dir) {
  const data = profile(role);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.mkdirSync(path.join(dir, 'rules'));
  fs.writeFileSync(path.join(dir, 'rules/team.md'), data.text, { flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(data.config, null, 2), { flag: 'wx' });
  return data;
}

export function verifyTargets(targets) {
  for (const target of targets) {
    if (!fs.lstatSync(target.path).isFile() || target.sync(fs.readFileSync(target.path, 'utf8')).changed)
      throw new Error('Post-apply verification failed');
  }
}
