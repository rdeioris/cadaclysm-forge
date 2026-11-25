// forge-exprs.js
// The text of an expression field: what a typed field holds (a number, an expression, or
// `name = expr`, which makes a parameter), the parameter names an expression refers to, a
// parameter's rename in an expression, the names a parameter cannot take, a text's value on
// the document (`document_eval`), and references to bodies shown by their page names. No
// DOM: the page and the node tests share it.
//
// The lexer mirrors the blacksmith document's (`crates/cadaclysm-blacksmith-document/src/
// expr.rs`, `lex`): numbers with an exponent and a unit written after them, identifiers
// `[A-Za-z_][A-Za-z0-9_]*`, text in `"` or `'` (with `\` escapes), operators. It never
// refuses: what the kernel refuses, the kernel says when the text is evaluated.

/// The expression language's words, copied from the kernel: `FUNCTIONS` and `KEYWORDS` in
/// crates/cadaclysm-blacksmith-document/src/expr.rs (`pi` is the keyword phase 1 adds), the
/// units `Units::parse` takes in src/units.rs and the two angle units `lex` reads.
export const WORDS = Object.freeze({
    functions: Object.freeze(["min", "max", "clamp", "abs", "sqrt", "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "round", "floor",
        "ceil", "range", "repeat", "item", "slice", "merge", "flatten", "reverse", "len", "polar", "if", "zip",
        "text", "sum", "column"]),
    keywords: Object.freeze(["and", "or", "not", "true", "false", "pi"]),
    units: Object.freeze(["mm", "cm", "m", "in", "ft", "deg", "rad"]),
});

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const DEFINE = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.*)$/s;
const isDigit = (ch) => ch >= "0" && ch <= "9";
const isWord = (ch) => ch !== undefined && /[A-Za-z0-9_]/.test(ch);

/// The tokens of `text` (no leading `=`): `{ t: "num" | "id" | "str" | "op", s, at, end }`,
/// `s` the token's text. A unit after a number is the number's.
function lex(text) {
    const out = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (/\s/.test(ch)) {
            i++;
        } else if (isDigit(ch) || (ch === "." && isDigit(text[i + 1]))) {
            const at = i;
            while (isDigit(text[i])) i++;
            if (text[i] === ".") {
                i++;
                while (isDigit(text[i])) i++;
            }
            if (text[i] === "e" || text[i] === "E") {
                let j = i + 1;
                if (text[j] === "+" || text[j] === "-") j++;
                if (isDigit(text[j])) {
                    while (isDigit(text[j])) j++;
                    i = j;
                }
            }
            let j = i;
            while (j < text.length && /\s/.test(text[j])) j++;
            let k = j;
            while (isWord(text[k])) k++;
            if (WORDS.units.includes(text.slice(j, k))) i = k;
            out.push({ t: "num", s: text.slice(at, i), at, end: i });
        } else if (/[A-Za-z_]/.test(ch)) {
            const at = i;
            while (isWord(text[i])) i++;
            out.push({ t: "id", s: text.slice(at, i), at, end: i });
        } else if (ch === "\"" || ch === "'") {
            const at = i;
            i++;
            while (i < text.length && text[i] !== ch) i += text[i] === "\\" ? 2 : 1;
            i = Math.min(i + 1, text.length);
            out.push({ t: "str", s: text.slice(at, i), at, end: i });
        } else {
            const two = "<>=!".includes(ch) && text[i + 1] === "=";
            out.push({ t: "op", s: text.slice(i, i + (two ? 2 : 1)), at: i, end: i + (two ? 2 : 1) });
            i += two ? 2 : 1;
        }
    }
    return out;
}

const body = (expr) => {
    const s = String(expr ?? "");
    return s.startsWith("=") ? s.slice(1) : s;
};

/// The identifier tokens of `expr` that are parameter references (a path's first part
/// too): not a call (`name(`), not after `.`, not a record's key (`name:`), not a keyword,
/// a unit or a function.
function referenceTokens(text) {
    const toks = lex(text);
    return toks.filter((k, i) => {
        if (k.t !== "id") return false;
        const prev = toks[i - 1], next = toks[i + 1];
        if (prev?.t === "op" && prev.s === ".") return false;
        if (next?.t === "op" && (next.s === "(" || next.s === ":")) return false;
        k.head = next?.t === "op" && next.s === ".";   // a path's head: a node
        return !WORDS.keywords.includes(k.s) && !WORDS.units.includes(k.s) && !WORDS.functions.includes(k.s);
    });
}

/// What a typed field holds:
///   "2.5", "-16", "1e-3"      -> { number: 2.5 }
///   "arm_r", "=4.5 in", "a+b" -> { expr: "=arm_r" }          (the leading "=" added when missing)
///   "arm_r = 275"             -> { define: { name: "arm_r", expr: "=275" }, expr: "=arm_r" }
///   ""                        -> { empty: true }
/// `x == 3` is a comparison, not a definition.
export function parseTyped(text) {
    const s = String(text ?? "").trim();
    if (!s) return { empty: true };
    if (NUMBER.test(s)) return { number: Number(s) };
    if (s.startsWith("=")) return { expr: `=${s.slice(1).trim()}` };
    const m = DEFINE.exec(s);
    if (m && m[2].trim()) {
        const rhs = m[2].trim();
        return { define: { name: m[1], expr: `=${rhs.startsWith("=") ? rhs.slice(1).trim() : rhs}` }, expr: `=${m[1]}` };
    }
    return { expr: `=${s}` };
}

/// The parameter names `expr` refers to, in order of first occurrence, without repeats.
export function references(expr) {
    const out = [];
    for (const k of referenceTokens(body(expr))) if (!out.includes(k.s)) out.push(k.s);
    return out;
}

/// `expr` with every reference to parameter `from` replaced by `to`; the rest of its text as
/// it was. A name followed by `.` is a path's head, which is always a node (the kernel's
/// `expr::deps`): it stays, as the kernel's `param_rename` leaves it.
export function renameIn(expr, from, to) {
    const s = String(expr ?? "");
    const lead = s.startsWith("=") ? 1 : 0;
    const text = s.slice(lead);
    let out = "", at = 0;
    for (const k of referenceTokens(text)) {
        if (k.s !== from || k.head) continue;
        out += text.slice(at, k.at) + to;
        at = k.end;
    }
    return s.slice(0, lead) + out + text.slice(at);
}

/// Why `name` cannot be a parameter's, or null: not an identifier, a unit, a function, a
/// keyword, the forge's node ids (`i<digits>...`, which a node path would shadow), or one of
/// `taken` (a list, a Set, or a map of the parameters).
export function badName(name, taken = []) {
    const s = String(name ?? "");
    if (!NAME.test(s)) return `\`${s}\` is not a name: a letter or _ first, then letters, digits or _`;
    if (WORDS.units.includes(s)) return `\`${s}\` is a unit`;
    if (WORDS.functions.includes(s)) return `\`${s}\` is a function`;
    if (WORDS.keywords.includes(s)) return `\`${s}\` is a keyword`;
    if (/^i\d/.test(s)) return `\`${s}\` looks like a node id (i<number>...)`;
    const has = taken instanceof Set ? taken.has(s) : Array.isArray(taken) ? taken.includes(s) : taken && typeof taken === "object" ? Object.hasOwn(taken, s) : false;
    if (has) return `${s} is already a parameter: type ${s} to use it`;
    return null;
}

const K = "cadaclysm_blacksmith_";

//// A kernel refusal in its own words: the export's `<what>: ` taken off.
function message(e) {
    return String(e?.message ?? e).replace(/^document_[a-z_]+: /, "");
}

/// `text` (an expression, its `=` optional, or a number) evaluated on document `doc` as it is
/// (`document_eval`): its parameters from their literals with `overrides` (`{ name: literal,
/// "=expr", or null to take one away }`) laid over them, a node read as the last evaluate
/// left it, and only while it is current. `{ value: number }` -- a length in the document's
/// units, an angle in degrees -- or `{ error }` in the kernel's words. Changes nothing.
export function evalOn(kernel, doc, text, overrides) {
    const params = overrides && Object.keys(overrides).length ? JSON.stringify(overrides) : undefined;
    let v;
    try {
        v = JSON.parse(kernel[K + "document_eval"](doc, String(text), params));
    } catch (e) {
        return { error: message(e) };
    }
    return typeof v === "number" && Number.isFinite(v) ? { value: v } : { error: `not a number: ${JSON.stringify(v)}` };
}

/// The overrides that turn parameters `now` into `next` (both `{ name: literal or "=expr" }`):
/// each name whose literal differs, and each name `next` lacks as null.
export function overridesFor(now, next) {
    const out = {};
    for (const [name, v] of Object.entries(next ?? {})) if (JSON.stringify(now?.[name]) !== JSON.stringify(v)) out[name] = v;
    for (const name of Object.keys(now ?? {})) if (!Object.hasOwn(next ?? {}, name)) out[name] = null;
    return out;
}

/// `evalOn` for each of `texts`: one result per text, in order.
export function evalAll(kernel, doc, texts, overrides) {
    return texts.map((text) => evalOn(kernel, doc, text, overrides));
}

/// The path heads of `text` (no leading `=`): the names followed by `.`, each a node.
function pathHeads(text) {
    return referenceTokens(text).filter((k) => k.head);
}

/// The paths into nodes `expr` reads (`i3.max.z`, as written), its own first, then those of
/// the parameters of `params` (`{ name: literal or "=expr" }`) it reads, however deep; each once.
export function geometryOf(expr, params = {}, seen = new Set(), out = []) {
    if (typeof expr !== "string") return out;
    const text = body(expr);
    const toks = lex(text);
    for (const k of pathHeads(text)) {
        const at = toks.findIndex((x) => x.at === k.at);
        let path = k.s;
        for (let i = at + 1; toks[i]?.s === "." && toks[i + 1]?.t === "id"; i += 2) path += `.${toks[i + 1].s}`;
        if (!out.includes(path)) out.push(path);
    }
    for (const name of references(expr)) {
        if (seen.has(name) || !Object.hasOwn(params ?? {}, name)) continue;
        seen.add(name);
        geometryOf(params[name], params, seen, out);
    }
    return out;
}

/// Whether `expr` reads geometry: a path into a node, or a parameter that reads one
/// (`geometryOf`).
export function readsGeometry(expr, params = {}) {
    return geometryOf(expr, params).length > 0;
}

/// What a body offers a path: `min`, `max`, `centroid` (each a point).
const BODY_PATHS = ["min", "max", "centroid"];

/// `names` (`{ id: name }` or a Map) as a Map of number -> name.
const namesMap = (names) => (names instanceof Map ? new Map([...names].map(([k, v]) => [Number(k), String(v)])) : new Map(Object.entries(names ?? {}).map(([k, v]) => [Number(k), String(v)])));

/// `expr` as a field shows it: each path head `i<n>` followed by `.min`, `.max` or
/// `.centroid` written as body `n`'s page name (`names`: id -> name), where that name is one
/// body's only. Anything else -- a bare `i<n>`, a name two bodies share, text in quotes --
/// keeps the id.
export function toShown(expr, names) {
    const s = String(expr ?? "");
    const lead = s.startsWith("=") ? 1 : 0;
    const text = s.slice(lead);
    const map = namesMap(names);
    const count = new Map();
    for (const v of map.values()) count.set(v, (count.get(v) ?? 0) + 1);
    const toks = lex(text);
    let out = "", at = 0;
    toks.forEach((k, i) => {
        const m = /^i(\d+)$/.exec(k.s);
        if (k.t !== "id" || !m || toks[i - 1]?.s === ".") return;
        if (toks[i + 1]?.s !== "." || !BODY_PATHS.includes(toks[i + 2]?.s)) return;
        const name = map.get(Number(m[1]));
        if (name === undefined || count.get(name) !== 1) return;
        out += text.slice(at, k.at) + name;
        at = k.end;
    });
    return s.slice(0, lead) + out + text.slice(at);
}

/// A field's text as typed or shown, back to what is stored: `{ text }`, each body name
/// (`names`: id -> name; the longest first) followed by `.min`, `.max` or `.centroid`, at a
/// token boundary and outside quotes, written as its id `i<n>`; or `{ error }` where the name
/// is two bodies'. An id is taken as it is.
export function fromShown(typed, names) {
    const s = String(typed ?? "");
    const map = namesMap(names);
    const ids = new Map();   // name -> [ids]
    for (const [id, name] of map) if (name) ids.set(name, [...(ids.get(name) ?? []), id]);
    const byLength = [...ids.keys()].sort((a, b) => b.length - a.length);
    let out = "", i = 0;
    while (i < s.length) {
        const ch = s[i];
        if (ch === "\"" || ch === "'") {
            let j = i + 1;
            while (j < s.length && s[j] !== ch) j += s[j] === "\\" ? 2 : 1;
            j = Math.min(j + 1, s.length);
            out += s.slice(i, j);
            i = j;
            continue;
        }
        const boundary = i === 0 || !(isWord(s[i - 1]) || s[i - 1] === ".");
        let hit = null;
        if (boundary) {
            for (const name of byLength) {
                if (!s.startsWith(name, i)) continue;
                const rest = /^\.(min|max|centroid)(?![A-Za-z0-9_])/.exec(s.slice(i + name.length));
                if (rest) { hit = name; break; }
            }
        }
        if (hit === null) {
            out += ch;
            i++;
            continue;
        }
        const of = ids.get(hit);
        if (of.length > 1) return { error: `\`${hit}\` names two bodies: Alt-click the one you mean` };
        out += `i${of[0]}`;
        i += hit.length;
    }
    return { text: out };
}

/// A kernel message with its node ids as page names (`names`: id -> name): `i<n>` as body
/// `n`'s name, a helper `i<n>_<role>` as "<name> (<role>)"; an id no item has stays.
export function namesIn(text, names) {
    const map = namesMap(names);
    return String(text ?? "").replace(/(?<![A-Za-z0-9_])i(\d+)(?:_([A-Za-z0-9_]+))?(?![A-Za-z0-9_])/g, (all, n, role) => {
        const name = map.get(Number(n));
        if (name === undefined) return all;
        return role ? `${name} (${role})` : name;
    });
}
