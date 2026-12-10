/**
 * command-db.js
 * -----------------------------------------------------------------------------
 * Loads and normalizes `mojang-commands.json` — the single source of truth for
 * every command, alias, overload, argument and enum value used by the simulator.
 *
 * File shape (as shipped in this repository):
 *   {
 *     "name": "mojang-commands",
 *     "module_type": "commands",
 *     "command_enums": [ { "name": "Item", "values": [ { "value": "apple" }, ... ] }, ... ],
 *     "commands": [ {
 *         "name": "give",
 *         "aliases": [ { "name": "tp" }, ... ],
 *         "description": "Gives an item to a player.",
 *         "permission_level": 1,
 *         "requires_cheats": true,
 *         "overloads": [ { "name": "1", "params": [
 *             { "name": "player", "type": { "name": "SELECTION" }, "is_optional": false },
 *             ...
 *         ] } ]
 *     }, ... ]
 *   }
 *
 * A param whose `type.name` matches a `command_enums` name (case-insensitive)
 * is an enumerated literal; anything else resolves to a builtin type.
 * Nothing is ever invented: builtin handling only defines how free-form input
 * (numbers, coordinates, text ...) is tokenized — never which words are valid.
 * ---------------------------------------------------------------------------
 */

/** Strip the "minecraft:" namespace from an identifier for lenient matching. */
export function stripNamespace(value) {
  const s = String(value);
  const i = s.indexOf(':');
  return i >= 0 ? s.slice(i + 1) : s;
}

/**
 * Resolve a param type name to a descriptor.
 * @param {string} typeName raw `type.name` from the file
 * @param {Map<string,{name:string,values:string[]}>} enums normalized enums
 */
export function resolveType(typeName, enums) {
  const key = String(typeName).toLowerCase();
  const e = enums.get(key);
  if (e && e.values.length) {
    return {
      kind: 'enum',
      enumName: e.name,
      values: e.values,
      valuesLower: e.values.map((v) => v.toLowerCase()),
      bareLower: e.values.map((v) => stripNamespace(v).toLowerCase()),
    };
  }
  // Enums with no values (ScoreboardObjectives, GameTestName, GameTestTag,
  // TagValues ...) hold runtime-defined names. The file lists no values, so we
  // accept any single word and never invent suggestions for them.
  if (e) return { kind: 'word', subtype: 'enumfree', enumName: e.name };
  switch (key) {
    case 'selection':
      return { kind: 'selection', wildcard: false };
    case 'wildcardselection':
      return { kind: 'selection', wildcard: true };
    case 'int':
      return { kind: 'int', wildcard: false };
    case 'wildcardint':
      return { kind: 'int', wildcard: true };
    case 'fullintegerrange':
      return { kind: 'range' };
    case 'val':
      return { kind: 'float', relative: false };
    case 'rval':
      return { kind: 'float', relative: true };
    case 'position':
    case 'position_float':
      return { kind: 'position' };
    case 'json_object':
      return { kind: 'json', open: '{', close: '}' };
    case 'block_state_array':
      return { kind: 'blockstates', open: '[', close: ']' };
    case 'rawtext':
    case 'message_root':
      return { kind: 'text' };
    case 'operator':
      return {
        kind: 'operator',
        values: ['=', '+=', '-=', '*=', '/=', '%=', '><'],
        valuesLower: ['=', '+=', '-=', '*=', '/=', '%=', '><'],
        enumName: 'Operator',
      };
    case 'compareoperator':
      return {
        kind: 'operator',
        values: ['<', '<=', '=', '!=', '>=', '>'],
        valuesLower: ['<', '<=', '=', '!=', '>=', '>'],
        enumName: 'CompareOperator',
      };
    case 'executechainedoption_0':
      return { kind: 'chain' };
    case 'codebuilderargs':
      return { kind: 'cmdline' };
    case 'id':
      return { kind: 'word', subtype: 'id' };
    case 'pathcommand':
      return { kind: 'word', subtype: 'path' };
    case 'poi_type':
      return { kind: 'word', subtype: 'poi_type' };
    case 'poi_tag':
      return { kind: 'word', subtype: 'poi_tag' };
    case 'clock_timemarker_name':
      return { kind: 'word', subtype: 'timemarker' };
    default: {
      const m = key.match(/^postfix_([a-z])$/);
      if (m) return { kind: 'postfix', suffix: m[1] };
      // Unknown-but-present type: treat as a single free word so the simulator
      // degrades gracefully instead of rejecting data it does not understand.
      return { kind: 'word', subtype: 'value' };
    }
  }
}

/** Human-readable type label used in hints and error messages. */
export function typeLabel(type) {
  switch (type.kind) {
    case 'enum':
      return type.enumName;
    case 'selection':
      return type.wildcard ? 'target or *' : 'target';
    case 'int':
      return type.wildcard ? 'int or *' : 'int';
    case 'range':
      return 'int range';
    case 'float':
      return type.relative ? 'number or ~' : 'number';
    case 'coord':
      return 'coord';
    case 'json':
      return 'json';
    case 'blockstates':
      return 'block states';
    case 'text':
      return 'text';
    case 'operator':
      return 'operator';
    case 'chain':
    case 'cmdline':
      return 'command';
    case 'postfix':
      return `int+${type.suffix}`;
    case 'word':
    default:
      switch (type.subtype) {
        case 'id':
          return 'id';
        case 'path':
          return 'function path';
        case 'poi_type':
          return 'poi type';
        case 'poi_tag':
          return 'poi tag';
        case 'timemarker':
          return 'time marker';
        case 'enumfree':
          return type.enumName || 'value';
        default:
          return 'value';
      }
  }
}

/** Value-based hint for small enumerations: `<mode: add|set|query>`. */
export function paramValueHint(type) {
  if ((type.kind === 'enum' || type.kind === 'operator') && type.values.length && type.values.length <= 8) {
    return type.values.join('|');
  }
  return typeLabel(type);
}

/** `<player: target>` style hint for one param. */
export function paramHint(param) {
  return `<${param.name}: ${paramValueHint(param.type)}>`;
}

function normalizeEnumValues(rawValues) {
  const out = [];
  if (!Array.isArray(rawValues)) return out;
  for (const v of rawValues) {
    if (v && typeof v === 'object' && typeof v.value === 'string') out.push(v.value);
    else if (typeof v === 'string') out.push(v);
  }
  return out;
}

function normalizeAliases(rawAliases) {
  const out = [];
  if (!Array.isArray(rawAliases)) return out;
  for (const a of rawAliases) {
    if (a && typeof a === 'object' && typeof a.name === 'string') out.push(a.name);
    else if (typeof a === 'string') out.push(a);
  }
  return out;
}

/**
 * Validate and normalize the parsed JSON into the runtime database.
 * Malformed entries are skipped so a partially damaged file still works.
 * @param {object} raw parsed mojang-commands JSON
 */
export function normalizeDatabase(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('mojang-commands: the file must contain a JSON object at the top level.');
  }

  // ---- enums -------------------------------------------------------------
  const enums = new Map(); // lower(name) -> { name, values[] }
  for (const e of Array.isArray(raw.command_enums) ? raw.command_enums : []) {
    if (!e || typeof e.name !== 'string') continue;
    const values = normalizeEnumValues(e.values);
    const key = e.name.toLowerCase();
    const found = enums.get(key);
    if (found) {
      for (const v of values) if (!found.values.includes(v)) found.values.push(v);
    } else {
      enums.set(key, { name: e.name, values });
    }
  }

  // ---- commands ----------------------------------------------------------
  const commands = [];
  const lookupMap = new Map(); // lower(name or alias) -> command
  for (const c of Array.isArray(raw.commands) ? raw.commands : []) {
    if (!c || typeof c.name !== 'string') continue;
    const overloads = [];
    for (const o of Array.isArray(c.overloads) ? c.overloads : []) {
      if (!o || !Array.isArray(o.params)) continue;
      const params = [];
      for (const p of o.params) {
        if (!p || typeof p.name !== 'string' || !p.type || typeof p.type.name !== 'string') continue;
        const type = resolveType(p.type.name, enums);
        const optional = !!p.is_optional;
        if (type.kind === 'position') {
          // Positions are exactly three coordinate tokens; flatten so that
          // matching, suggestions and cursor-accurate insertion treat each
          // coordinate as its own argument slot (x, then y, then z).
          for (const axis of ['x', 'y', 'z']) {
            params.push({
              name: `${p.name} ${axis}`,
              baseName: p.name,
              axis,
              optional,
              type: { kind: 'coord' },
              rawType: p.type.name,
            });
          }
        } else {
          params.push({ name: p.name, optional, type, rawType: p.type.name });
        }
      }
      overloads.push({ id: String(o.name != null ? o.name : overloads.length + 1), params });
    }
    commands.push({
      name: c.name,
      nameLower: c.name.toLowerCase(),
      aliases: normalizeAliases(c.aliases),
      description: typeof c.description === 'string' ? c.description : '',
      permissionLevel: typeof c.permission_level === 'number' ? c.permission_level : null,
      requiresCheats: !!c.requires_cheats,
      overloads,
    });
  }

  if (!commands.length) {
    throw new Error('mojang-commands: no usable commands were found in the file.');
  }

  for (const cmd of commands) {
    if (!lookupMap.has(cmd.nameLower)) lookupMap.set(cmd.nameLower, cmd);
    for (const alias of cmd.aliases) {
      const key = alias.toLowerCase();
      if (!lookupMap.has(key)) lookupMap.set(key, cmd);
    }
  }

  return {
    commands,
    lookupMap,
    enums,
    stats: {
      commands: commands.length,
      aliases: [...lookupMap.keys()].length - commands.length,
      enums: enums.size,
      enumValues: [...enums.values()].reduce((n, e) => n + e.values.length, 0),
    },
  };
}

/** Look up a command by name or alias (case-insensitive). */
export function lookupCommand(db, word) {
  if (!word) return null;
  return db.lookupMap.get(String(word).toLowerCase()) || null;
}

/**
 * Fetch and normalize mojang-commands.json.
 * Throws an Error with a user-readable message when anything is wrong.
 */
export async function loadCommandDatabase(url = 'mojang-commands.json') {
  let res;
  try {
    res = await fetch(url, { cache: 'no-cache' });
  } catch (err) {
    throw new Error(
      `Could not fetch "${url}" (${err.message}). ` +
        'Serve the page over HTTP(S) — for example via GitHub Pages or a local static server.'
    );
  }
  if (!res.ok) {
    throw new Error(`Could not fetch "${url}" (HTTP ${res.status} ${res.statusText}).`);
  }
  let raw;
  try {
    raw = JSON.parse(await res.text());
  } catch (err) {
    throw new Error(`"${url}" is not valid JSON (${err.message}).`);
  }
  return normalizeDatabase(raw);
}
