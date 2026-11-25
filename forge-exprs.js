// forge-exprs.js
// The text of an expression field: what a typed field holds (a number, an expression, or
// `name = expr`, which makes a parameter), the parameter names an expression refers to, a
// parameter's rename in an expression, and the names a parameter cannot take. No DOM: the
// page and the node tests share it.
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

/// `expr` with every reference to `from` replaced by `to`; the rest of its text as it was.
export function renameIn(expr, from, to) {
    const s = String(expr ?? "");
    const lead = s.startsWith("=") ? 1 : 0;
    const text = s.slice(lead);
    let out = "", at = 0;
    for (const k of referenceTokens(text)) {
        if (k.s !== from) continue;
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

/// A kernel refusal in its own words: the export's `<what>: ` and a value node's
/// `<id>: `value`: ` taken off.
function message(e) {
    return String(e?.message ?? e).replace(/^document_[a-z_]+: /, "").replace(/^__forge_expr_\d+: /, "").replace(/^`value`:? /, "");
}

/// The values of `texts` under `params` (`{ name: literal or "=expr" }`), in `units`:
/// `[{ value: number } | { error: string }]`, one per text -- a length in `units`, an angle
/// in degrees, as the kernel gives them. Every text is a `value` node of a scratch document
/// holding only the parameters, added one by one (the kernel refuses a text it cannot read
/// or that names nothing at `apply`), then one evaluate answers them all. Parameters the
/// kernel refuses (a cycle, a name it does not know) give every text that message.
export function evaluate(kernel, units, params, texts) {
    const doc = kernel[K + "document_new"](units);
    try {
        const apply = (op) => kernel[K + "document_apply"](doc, JSON.stringify(op), undefined);
        const ops = Object.entries(params ?? {}).map(([name, value]) => ({ op: "param", name, value }));
        if (ops.length) {
            try {
                apply({ op: "batch", ops });
            } catch (e) {
                const error = message(e);
                return texts.map(() => ({ error }));
            }
        }
        const out = texts.map((text, k) => {
            try {
                apply({ op: "add", node: { id: `__forge_expr_${k}`, kind: "value", value: text } });
                return undefined;
            } catch (e) {
                return { error: message(e) };
            }
        });
        if (!texts.length) return out;
        const statuses = JSON.parse(kernel[K + "document_evaluate"](doc, false));
        return out.map((r, k) => {
            if (r) return r;
            const id = `__forge_expr_${k}`;
            const st = statuses.find((s) => s.id === id);
            if (st && st.state !== "ok") return { error: message(st.error ?? st.state) };
            let v;
            try {
                v = JSON.parse(kernel[K + "document_value"](doc, id));
            } catch (e) {
                return { error: message(e) };
            }
            return typeof v === "number" && Number.isFinite(v) ? { value: v } : { error: `not a number: ${JSON.stringify(v)}` };
        });
    } finally {
        kernel[K + "document_free"](doc);
    }
}
