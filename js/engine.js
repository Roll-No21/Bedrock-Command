/**
 * engine.js
 * -----------------------------------------------------------------------------
 * Pure command engine: tokenizing, overload matching, validation and
 * autocomplete suggestions. Every rule derives from the normalized
 * mojang-commands database built by command-db.js — nothing is invented here.
 *
 * Suggestion model
 * ----------------
 * Each suggestion carries an insertion mode:
 *   'replace'  – overwrite the word at the cursor with the suggestion
 *   'append'   – the word at the cursor is already a complete argument,
 *                append " <suggestion>" after it (sequential command building)
 * ---------------------------------------------------------------------------
 */

import { lookupCommand, paramHint, typeLabel } from './command-db.js';

// ---------------------------------------------------------------------------
// Tokenizing & cursor helpers
// ---------------------------------------------------------------------------

/** Split into whitespace-delimited tokens with their [start, end) spans. */
export function tokenize(input) {
  const tokens = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(input)) !== null) {
    tokens.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }
  return tokens;
}

/**
 * Parse an input line into command tokens.
 * The leading '/' is stripped from the first token's text AND span so that
 * word replacement never eats the slash.
 */
export function parseLine(input) {
  const tokens = tokenize(input);
  if (input.startsWith('/') && tokens.length && tokens[0].start === 0) {
    const t0 = tokens[0];
    const text = t0.text.slice(1);
    if (text === '') tokens.shift();
    else tokens[0] = { text, start: t0.start + 1, end: t0.end };
  }
  return tokens;
}

/** Find the word being edited at `cursor` (may be an empty virtual word). */
export function activeWord(tokens, cursor) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (cursor > t.start && cursor <= t.end) {
      return { index: i, text: t.text, start: t.start, end: t.end, atEnd: cursor === t.end };
    }
    if (cursor <= t.start) {
      return { index: i, text: '', start: cursor, end: cursor, atEnd: true };
    }
  }
  return { index: tokens.length, text: '', start: cursor, end: cursor, atEnd: true };
}

// ---------------------------------------------------------------------------
// Value patterns for builtin (non-enum) types
// ---------------------------------------------------------------------------

const RE_INT = /^[-+]?\d+$/;
const RE_FLOAT = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const RE_RELATIVE = /^([~^]([-+]?(\d+\.?\d*|\.\d+))?|[-+]?(\d+\.?\d*|\.\d+))$/;
const RE_SELECTOR = /^@[a-z]+(\[[^\]]*\])?$/i;

function isIntToken(t) {
  return RE_INT.test(t);
}

function isFloatToken(t, relative) {
  return RE_FLOAT.test(t) || (relative && /^[~^]([-+]?(\d+\.?\d*|\.\d+))?$/.test(t));
}

function isCoordToken(t) {
  return RE_RELATIVE.test(t);
}

function isRangeToken(t) {
  if (RE_INT.test(t)) return true;
  const m = t.match(/^(\d*)\.\.(\d*)$/);
  return !!m && !!(m[1] || m[2]);
}

function isPostfixToken(t, suffix) {
  return new RegExp(`^[-+]?\\d+${suffix}$`, 'i').test(t);
}

function isSelectorToken(t, wildcard) {
  if (RE_SELECTOR.test(t)) return true;
  if (wildcard && t === '*') return true;
  // A bare player name: any single non-space token is accepted, exactly like
  // the in-game target argument (the file places no further constraints).
  return t.length > 0;
}

/** enum match: exact value, case-insensitive, ignoring a "minecraft:" prefix. */
function matchEnumToken(type, t) {
  const key = t.toLowerCase();
  if (type.valuesLower.includes(key)) return true;
  const bare = t.includes(':') ? t.slice(t.indexOf(':') + 1).toLowerCase() : key;
  return type.bareLower.includes(bare);
}

/**
 * Consume a balanced { … } / [ … ] group starting at tokens[ti].
 * Tokens may be raw strings or {text,...} token objects.
 * Returns the number of tokens consumed, or 0 when there is no match.
 */
function tokenText(t) {
  return typeof t === 'string' ? t : t.text;
}

function bracketGroupLength(type, tokens, ti, limit) {
  const first = tokenText(tokens[ti]);
  if (!first.startsWith(type.open)) return 0;
  let depth = 0;
  for (let i = ti; i < limit; i++) {
    for (const ch of tokenText(tokens[i])) {
      if (ch === type.open) depth++;
      else if (ch === type.close) {
        depth--;
        if (depth === 0) return i - ti + 1;
      }
    }
  }
  return 0; // unbalanced -> no match
}

/**
 * How many tokens starting at `ti` this param can consume.
 * Returns an array of possible lengths (usually a single one).
 */
export function matchParamTokens(param, tokens, ti, limit) {
  const type = param.type;
  if (ti >= limit) return [];
  const t = tokenText(tokens[ti]);
  switch (type.kind) {
    case 'enum':
      return matchEnumToken(type, t) ? [1] : [];
    case 'selection':
      return isSelectorToken(t, type.wildcard) ? [1] : [];
    case 'int':
      return isIntToken(t) || (type.wildcard && t === '*') ? [1] : [];
    case 'range':
      return isRangeToken(t) ? [1] : [];
    case 'float':
      return isFloatToken(t, type.relative) ? [1] : [];
    case 'coord':
      return isCoordToken(t) ? [1] : [];
    case 'postfix':
      return isPostfixToken(t, type.suffix) ? [1] : [];
    case 'operator':
      return type.valuesLower.includes(t.toLowerCase()) ? [1] : [];
    case 'json':
    case 'blockstates': {
      const n = bracketGroupLength(type, tokens, ti, limit);
      return n > 0 ? [n] : [];
    }
    case 'text': {
      const n = limit - ti;
      return n > 0 ? [n] : [];
    }
    case 'word':
    default:
      return t.length > 0 ? [1] : [];
  }
}

// ---------------------------------------------------------------------------
// Overload walking
// ---------------------------------------------------------------------------

/**
 * Starting at params[pi], the list of param indices that may come next,
 * skipping any run of optional params. May include `params.length` (= "done").
 */
export function closureFrom(pi, params) {
  const out = [pi];
  let j = pi;
  while (j < params.length && params[j].optional) {
    j++;
    out.push(j);
  }
  return out;
}

const MAX_CHAIN_DEPTH = 10;

function isChainKind(kind) {
  return kind === 'chain' || kind === 'cmdline';
}

/** Strip an optional literal "run" from the head of a chained command line. */
function stripRun(tokens) {
  if (tokens.length && tokenText(tokens[0]).toLowerCase() === 'run') return tokens.slice(1);
  return tokens;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Tracks the furthest point any overload reached so failures can report the
 * most useful "expected ..." message (arguments merged across overloads).
 */
function makeProgress() {
  return {
    maxTi: 0,
    expectedParams: [],
    unknownCommand: null,
    note(ti, param) {
      if (ti > this.maxTi) {
        this.maxTi = ti;
        this.expectedParams = param ? [param] : [];
      } else if (ti === this.maxTi && param && !this.expectedParams.includes(param)) {
        this.expectedParams.push(param);
      }
    },
    noteUnknown(index, name) {
      if (index > this.maxTi) {
        this.maxTi = index;
        this.expectedParams = [];
        this.unknownCommand = name;
      }
    },
    expectedText() {
      // Merge params that share a name (e.g. "mode" across overloads) into
      // one hint with all their accepted values.
      const byName = new Map();
      for (const p of this.expectedParams) {
        const hint = paramHint(p);
        const name = p.name;
        if (!byName.has(name)) byName.set(name, new Set());
        const set = byName.get(name);
        const inner = hint.slice(hint.indexOf(': ') + 2, -1);
        for (const part of inner.split('|')) set.add(part);
        if (set.size > 10) {
          // Too many alternatives to print — fall back to the type label.
          byName.set(name, new Set([typeLabel(p.type)]));
        }
      }
      return [...byName.entries()].map(([name, set]) => `<${name}: ${[...set].join('|')}>`).join(' | ');
    },
  };
}

/**
 * Does `params` accept exactly tokens[ti..] ?  Token indices are absolute
 * into the full token array so error reporting stays accurate inside nested
 * chained commands (`execute … run …`).
 */
function matchFull(db, params, tokens, ti, pi, depth, progress) {
  if (ti >= tokens.length) {
    // Trailing optional params may be omitted.
    if (closureFrom(pi, params).includes(params.length)) return true;
    const next = closureFrom(pi, params).find((j) => j < params.length);
    if (next != null) progress.note(ti, params[next]);
    return false;
  }
  if (pi >= params.length) {
    progress.note(ti, null);
    return false;
  }
  for (const j of closureFrom(pi, params)) {
    if (j >= params.length) {
      progress.note(ti, null);
      continue;
    }
    const p = params[j];
    if (isChainKind(p.type.kind)) {
      if (depth >= MAX_CHAIN_DEPTH) continue;
      let r = ti;
      if (p.type.kind === 'chain' && tokenText(tokens[r]).toLowerCase() === 'run') r++;
      if (r < tokens.length && validateTokens(db, tokens, r, depth + 1, progress)) return true;
      progress.note(r < tokens.length ? r : tokens.length, p);
      continue;
    }
    let matched = false;
    for (const k of matchParamTokens(p, tokens, ti, tokens.length)) {
      matched = true;
      if (matchFull(db, params, tokens, ti + k, j + 1, depth, progress)) return true;
    }
    if (!matched) progress.note(ti, p);
  }
  return false;
}

/** Validate a command line whose name sits at tokens[from] (absolute). */
function validateTokens(db, tokens, from, depth, progress) {
  const cmd = lookupCommand(db, tokenText(tokens[from]));
  if (!cmd) {
    progress.noteUnknown(from, tokenText(tokens[from]));
    return false;
  }
  for (const ov of cmd.overloads) {
    if (matchFull(db, ov.params, tokens, from + 1, 0, depth, progress)) return true;
  }
  return false;
}

/**
 * Validate a full input line.
 * @returns {{ok:true, command:object} | {ok:false, error:{message:string, detail:string}}}
 */
export function validateCommand(db, input) {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) {
    return { ok: false, error: { message: 'Commands must start with "/".', detail: 'Example: /help' } };
  }
  const tokens = parseLine(trimmed);
  if (!tokens.length) {
    return {
      ok: false,
      error: { message: 'Incomplete command: expected a command name.', detail: 'Example: /help' },
    };
  }
  const cmd = lookupCommand(db, tokenText(tokens[0]));
  if (!cmd) {
    return {
      ok: false,
      error: {
        message: `Unknown command: "${tokenText(tokens[0])}"`,
        detail: 'Use /help to see the commands available in mojang-commands.',
      },
    };
  }
  const progress = makeProgress();
  if (validateTokens(db, tokens, 0, 0, progress)) {
    return { ok: true, command: cmd };
  }
  // Build the most helpful error from the furthest progress any overload made.
  let message;
  if (progress.unknownCommand != null && progress.maxTi < tokens.length) {
    message = `Unknown command: "${progress.unknownCommand}"`;
  } else if (progress.maxTi >= tokens.length) {
    message = `Incomplete command: expected ${progress.expectedText() || 'more arguments'}.`;
  } else {
    message = `Syntax error at "${tokenText(tokens[progress.maxTi])}": expected ${
      progress.expectedText() || 'a valid argument'
    }.`;
  }
  return {
    ok: false,
    error: {
      message,
      detail: `Usage: /${cmd.name} ${usageOf(cmd).trim()}`,
    },
  };
}

/** Compact usage string built from the first overload of a command. */
export function usageOf(cmd, overload = null) {
  const ov = overload || cmd.overloads[0];
  if (!ov) return '';
  const parts = [];
  for (const p of ov.params) {
    if (p.axis && p.axis !== 'x') continue; // collapse flattened x/y/z groups
    if (p.axis === 'x') {
      parts.push(p.optional ? `[${p.baseName}]` : `<${p.baseName}>`);
      continue;
    }
    parts.push(p.optional ? `[${p.name}]` : `<${p.name}>`);
  }
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

const MAX_SUGGESTIONS = 60;
const SELECTOR_VALUES = ['@p', '@a', '@s', '@e', '@r'];
const COORD_VALUES = ['~', '^'];

function dedupe(items) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    const key = it.text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  return out;
}

function commandCandidates(db) {
  const items = [];
  for (const cmd of db.commands) {
    items.push({
      text: cmd.name,
      label: cmd.description ? cmd.description.slice(0, 40) : 'command',
      kind: 'command',
    });
    for (const alias of cmd.aliases) {
      items.push({ text: alias, label: `alias of ${cmd.name}`, kind: 'alias' });
    }
  }
  items.sort((a, b) => (a.kind === b.kind ? a.text.localeCompare(b.text) : a.kind === 'command' ? -1 : 1));
  return items;
}

function paramCandidates(param) {
  const t = param.type;
  const label = `${param.name} · ${typeLabel(t)}`;
  switch (t.kind) {
    case 'enum': {
      const items = t.values.map((v) => ({ text: v, label, kind: 'value' }));
      // Large value sets (items, blocks, entities ...) are far easier to
      // browse alphabetically; small keyword sets keep the file's own order.
      if (t.values.length > 32) {
        const key = (it) => it.text.toLowerCase().replace(/^minecraft:/, '');
        items.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.text.length - b.text.length));
      }
      return items;
    }
    case 'selection': {
      const list = SELECTOR_VALUES.map((v) => ({ text: v, label, kind: 'target' }));
      if (t.wildcard) list.push({ text: '*', label, kind: 'target' });
      return list;
    }
    case 'operator':
      return t.values.map((v) => ({ text: v, label, kind: 'value' }));
    case 'coord':
      return COORD_VALUES.map((v) => ({ text: v, label, kind: 'coord' }));
    default:
      // Free-form builtin (numbers, ids, text ...): the file defines no
      // values, so we never fabricure any — the hint row explains the slot.
      return [];
  }
}

/**
 * What can come next after `lineTokens` (complete tokens of one command line,
 * where tokens[0] is the command name)? Returns unfiltered candidates + hints.
 */
export function positionInfo(db, lineTokens) {
  if (!lineTokens.length) {
    return { candidates: commandCandidates(db), hints: ['<command>'], ghost: ' <command>' };
  }
  const cmd = lookupCommand(db, tokenText(lineTokens[0]));
  if (!cmd) return { candidates: [], hints: [], ghost: '' };
  return paramsInfo(db, cmd, lineTokens.slice(1));
}

function paramsInfo(db, cmd, argTokens) {
  const candidates = [];
  const hints = [];
  const seen = new Set();
  const queue = [];
  for (const ov of cmd.overloads) {
    for (const pi of closureFrom(0, ov.params)) queue.push({ ov, pi, ti: 0 });
  }
  let ghostState = null;

  while (queue.length) {
    const s = queue.pop();
    const key = `${s.ov.id}|${s.pi}|${s.ti}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const params = s.ov.params;

    if (s.ti >= argTokens.length) {
      // All complete tokens consumed — this state offers the next slot(s).
      if (!ghostState || s.pi < ghostState.pi) ghostState = s;
      for (const j of closureFrom(s.pi, params)) {
        if (j >= params.length) continue;
        const p = params[j];
        if (isChainKind(p.type.kind)) {
          const sub = chainCandidates(db, [], p.type.kind);
          for (const c of sub.candidates) candidates.push({ ...c, label: `${p.name} · command` });
          hints.push(paramHint(p));
        } else {
          for (const c of paramCandidates(p)) candidates.push(c);
          hints.push(paramHint(p));
        }
      }
      continue;
    }

    // Consume the next complete token(s) with any viable param.
    for (const j of closureFrom(s.pi, params)) {
      if (j >= params.length) continue;
      const p = params[j];
      if (isChainKind(p.type.kind)) {
        // Everything from here on is a nested command line.
        const sub = chainCandidates(db, argTokens.slice(s.ti), p.type.kind);
        for (const c of sub.candidates) candidates.push({ ...c, label: `${p.name} · command` });
        hints.push(...sub.hints);
        continue;
      }
      for (const k of matchParamTokens(p, argTokens, s.ti, argTokens.length)) {
        // A trailing free-text param stays "open": the active word may still
        // belong to it, so keep the param as a candidate (for its hint).
        const nextPi =
          p.type.kind === 'text' && s.ti + k >= argTokens.length ? j : j + 1;
        queue.push({ ov: s.ov, pi: nextPi, ti: s.ti + k });
      }
    }
  }

  return {
    candidates: dedupe(candidates),
    hints: [...new Set(hints)],
    ghost: ghostText(ghostState),
  };
}

/** Grey "template" continuation shown behind the input, like Bedrock does. */
function ghostText(state) {
  if (!state) return '';
  const params = state.ov.params;
  const parts = [];
  let lastBase = null;
  for (let j = state.pi; j < params.length && parts.length < 6; j++) {
    const p = params[j];
    if (p.axis) {
      if (p.axis !== 'x' || lastBase === p.baseName) continue;
      lastBase = p.baseName;
      parts.push(p.optional ? `[${p.baseName}]` : `<${p.baseName}>`);
      continue;
    }
    parts.push(p.optional ? `[${p.name}]` : `<${p.name}>`);
  }
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/**
 * Candidates inside a chained command (`execute … run <command>`).
 * The literal `run` is offered first — its value comes from the file's own
 * Option_Run enum — then every command name, and the nested line may also be
 * given without `run` (the file's chained type is opaque, so we stay lenient).
 */
function chainCandidates(db, nestedTokens, kind) {
  const items = [];
  const hints = [];
  if (!nestedTokens.length) {
    if (kind === 'chain') {
      items.push({ text: 'run', label: 'keyword · run', kind: 'keyword' });
    }
    const sub = positionInfo(db, []);
    items.push(...sub.candidates);
    hints.push('<command>');
    return { candidates: dedupe(items), hints };
  }
  const variants = [nestedTokens];
  if (tokenText(nestedTokens[0]).toLowerCase() === 'run') variants.push(stripRun(nestedTokens));
  for (const v of variants) {
    if (!v.length) {
      const sub = positionInfo(db, []);
      items.push(...sub.candidates);
      hints.push('<command>');
      continue;
    }
    const sub = positionInfo(db, v);
    items.push(...sub.candidates);
    hints.push(...sub.hints);
  }
  return { candidates: dedupe(items), hints: [...new Set(hints)] };
}

function filterByPrefix(items, prefix) {
  if (!prefix) return items;
  const scored = [];
  for (const it of items) {
    const rank = candidateMatchRank(it.text, prefix);
    if (rank >= 0) scored.push({ it, rank });
  }
  // Direct prefixes first, then word-start matches (like the in-game suggestion
  // box: "eg" also matches spawn_egg, "skele" also matches wither_skeleton).
  // Inside a rank, shorter identifiers first so core values (spawn_egg) surface
  // before their compounds (allay_spawn_egg); stable within equal keys.
  const bareKey = (text) => text.toLowerCase().replace(/^minecraft:/, '');
  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const ka = bareKey(a.it.text);
    const kb = bareKey(b.it.text);
    if (ka.length !== kb.length) return ka.length - kb.length;
    if (ka !== kb) return ka < kb ? -1 : 1;
    return a.it.text.length - b.it.text.length;
  });
  return scored.map((s) => s.it);
}

const WORD_SPLIT = /[_:\-.]+/;

/**
 * Rank one suggestion against the word being typed:
 *   0 = value starts with the prefix (or its bare name after "minecraft:")
 *   1 = a word inside the value starts with the prefix (after _ : . -)
 *  -1 = no match
 */
function candidateMatchRank(text, prefix) {
  if (!prefix) return 0;
  const p = prefix.toLowerCase();
  const t = text.toLowerCase();
  if (t.startsWith(p)) return 0;
  const colon = t.indexOf(':');
  if (colon >= 0 && t.slice(colon + 1).startsWith(p)) return 0;
  for (const w of t.split(WORD_SPLIT)) {
    if (w && w.startsWith(p)) return 1;
  }
  return -1;
}

function exactMatch(items, word) {
  const w = word.toLowerCase();
  return items.some((it) => {
    const t = it.text.toLowerCase();
    return t === w || (t.includes(':') && t.slice(t.indexOf(':') + 1) === w) || (!t.includes(':') && `minecraft:${t}` === w);
  });
}

/**
 * Compute suggestions for the word at `cursor`.
 * @returns {null | {items, hints, ghost}} null when the input is not command mode
 */
export function getSuggestions(db, input, cursor) {
  if (!input.startsWith('/')) return null;
  const tokens = parseLine(input);
  const active = activeWord(tokens, cursor);
  const before = tokens.slice(0, active.index);

  const here = positionInfo(db, before);
  let replaceItems = filterByPrefix(here.candidates, active.text);
  let appendItems = [];
  let hints = here.hints;
  let ghost = here.ghost;

  // Sequential building: when the word at the cursor is already a complete
  // argument, also offer the NEXT argument's values, appended after the word.
  if (active.text && active.atEnd) {
    const after = positionInfo(db, [...before, { text: active.text, start: active.end, end: active.end }]);
    const consumed = after.candidates.length > 0 || after.hints.length > 0 || !!after.ghost;
    if (consumed) {
      appendItems = after.candidates;
      hints = after.hints;
      ghost = after.ghost;
      if (exactMatch(replaceItems, active.text)) {
        // The word itself is complete — drop its own duplicate entry.
        const w = active.text.toLowerCase();
        replaceItems = replaceItems.filter((it) => {
          const t = it.text.toLowerCase();
          return !(t === w || (t.includes(':') && t.slice(t.indexOf(':') + 1) === w) || `minecraft:${t}` === w);
        });
      }
    }
  }

  const items = [
    ...replaceItems.map((it) => ({ ...it, mode: 'replace' })),
    ...appendItems.map((it) => ({ ...it, mode: 'append' })),
  ];

  return { items: dedupe(items), hints: [...new Set(hints)], ghost, active };
}

export const _internals = { matchFull, paramsInfo, chainCandidates, MAX_SUGGESTIONS };
