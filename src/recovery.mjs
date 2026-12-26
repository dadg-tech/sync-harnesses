import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readIfExists, writeFileAtomic } from './util.mjs';

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
}

function block(text, {start,end}) {
  const from = text.indexOf(start);
  if (from < 0) return null;
  const to = text.indexOf(end,from + start.length);
  if (to < 0) throw new Error('Incomplete managed block');
  return text.slice(from,to + end.length);
}

function entry({target, current, next}) {
  const row = { file:target.path, before:hash(current), after:hash(next.content), created:current === null };
  if (target.markers) {
    row.trailing = current?.match(/\n*$/)[0] ?? '';
    row.blocks = target.markers.map(({start,end}) => {
      const markers = {start,end};
      const prior = block(current ?? '',markers);
      if (prior) {
        let reduced = current;
        let offset = reduced.indexOf(start, reduced.indexOf(start) + prior.length);
        while (offset >= 0) {
          const extra = block(reduced.slice(offset), markers);
          const from = offset >= 2 && reduced.slice(offset - 2,offset) === '\n\n' ? offset - 2 : offset;
          row.duplicates ??= [];
          row.duplicates.push({from, text:reduced.slice(from,offset + extra.length)});
          reduced = reduced.slice(0,from) + reduced.slice(offset + extra.length);
          offset = reduced.indexOf(start,from);
        }
      }
      return {start,end, prior, expected:hash(block(next.content,markers))};
    });
  } else {
    const key = target.kind === 'mcp-opencode' ? 'mcp' : 'mcpServers';
    const old = JSON.parse(current?.trim() || '{}')[key];
    const updated = JSON.parse(next.content)[key];
    row.key = key;
    row.hadContainer = old !== undefined;
    row.servers = target.names.map(name => ({
      name, present:old != null && Object.hasOwn(old,name), prior:old?.[name], expected:hash(updated[name]),
    }));
  }
  return row;
}

function revert(row, current) {
  if (hash(current) === row.before) return current;
  if (current === null) throw new Error('Missing target');
  if (row.blocks) {
    if (row.duplicates && hash(current) !== row.after) throw new Error('Duplicate positions changed');
    let result = current;
    for (const item of [...row.blocks].reverse()) {
      const now = block(result,item);
      if (!now || hash(now) !== item.expected || result.split(item.start).length !== 2) throw new Error('Changed block');
      const offset = result.indexOf(now);
      let left = result.slice(0,offset);
      let right = result.slice(offset + now.length);
      if (item.prior === null) {
        if (left.endsWith('\n\n')) left = left.slice(0,-2) + row.trailing;
        if (right.startsWith('\n') && (!left || left.endsWith('\n') || right === '\n')) right = right.slice(1);
      }
      result = left + (item.prior ?? '') + right;
    }
    for (const {from,text} of [...(row.duplicates ?? [])].reverse()) {
      result = result.slice(0,from) + text + result.slice(from);
    }
    if (hash(current) === row.after) result = result.replace(/\n*$/,row.trailing);
    if (row.duplicates && hash(result) !== row.before) throw new Error('Cannot restore duplicate blocks');
    return row.created && !result ? null : result;
  }
  const obj = JSON.parse(current);
  const container = obj[row.key];
  for (const item of row.servers) {
    if (!container || hash(container[item.name]) !== item.expected) throw new Error('Changed server');
    if (item.present) container[item.name] = item.prior;
    else delete container[item.name];
  }
  if (!row.hadContainer && !Object.keys(container).length) delete obj[row.key];
  if (row.created && !Object.keys(obj).length) return null;
  return JSON.stringify(obj,null,2) + '\n';
}

function replace(file, expected, text) {
  if (fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Symbolic link target');
  if (hash(readIfExists(file)) !== expected) throw new Error('Target changed since planning');
  if (text === null) fs.unlinkSync(file);
  else {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    writeFileAtomic(file,text,{newFileMode:0o600});
  }
}

export function transaction(home, configPath, items, restore = false) {
  const dir = path.join(home,'.local','state','sync-harnesses');
  const journal = path.join(dir,hash(configPath) + '.json');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error('Recovery directory must be private');
  }
  const lock = journal + '.lock';
  if (restore && fs.existsSync(lock)) {
    const pid = Number(readIfExists(lock));
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); }
      catch (error) {
        if (error.code === 'ESRCH' && readIfExists(lock) === String(pid)) fs.unlinkSync(lock);
      }
    }
  }
  const fd = fs.openSync(lock,'wx',0o600);
  const done = [];
  try {
    fs.writeFileSync(fd, String(process.pid));
    const prior = readIfExists(journal);
    const previous = prior && JSON.parse(prior);
    const save = data => writeFileAtomic(journal,JSON.stringify(data),{newFileMode:0o600});
    if (!restore && previous?.pending) throw new Error('Pending recovery');
    const rows = restore ? previous?.rows : items.map(entry);
    if (!rows?.length) return 0;
    const changes = restore ? rows.map(row => {
      const current = readIfExists(row.file);
      return {file:row.file,current,content:revert(row,current)};
    }) : items.map(({target,current,next}) => ({file:target.path,current,content:next.content}));
    if (!restore) save({pending:true,rows});
    try {
      for (const change of changes) {
        if (change.content === change.current) continue;
        replace(change.file,hash(change.current),change.content);
        done.push(change);
      }
      if (restore) fs.unlinkSync(journal);
      else save({pending:false,rows});
      return done.length;
    } catch (error) {
      let conflict = false;
      for (const change of done.reverse()) {
        try { replace(change.file,hash(change.content),change.current); }
        catch { conflict = true; }
      }
      if (conflict) throw new Error('Incomplete rollback. Recovery required.');
      if (!restore) {
        if (prior) save(previous);
        else fs.unlinkSync(journal);
      }
      throw error;
    }
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
