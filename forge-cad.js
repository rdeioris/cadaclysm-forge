// A CAD file as a linked part: its solid bodies converted into the text of a part document --
// what forge-links.js embeds -- and what the page needs to know of the file. No DOM: run by
// the conversion's worker (forge-cad-worker.js), importable by the page and node.
//
// # The converted part
//
// A cadaclysm-blacksmith document in the file's own unit (a unit no document counts in: its
// bodies scaled to mm), so `component.derive` brings it into the forge's mm at its true size:
//   - `cad`, a `value` node that builds nothing, whose `meta.forge.cad` says where the copy is
//     from (`CadInfo` below). It is in the copy, not beside it, so an update, an undo, a nested
//     part and a save all carry it;
//   - per body `b<n>`, `solid.body` (`sheet.body` for an open one): the kernel's own exact
//     B-rep and paint, as the file reads;
//   - per body `k<n>`, `part.body` under the body's key.
// It is written as text, not built up op by op: the bodies' JSON is large, and a document that
// grows by one body at a time costs far more than one read whole (see forge-memory.js).
//
// CadInfo: `{ version, format, sha256, bytes, units, declared, bodies: [Body], retired: [key] }`.
// `sha256` is of the file's bytes: a file is unchanged when its bytes are, whatever a newer
// kernel would make of it. `units` is the file's unit in words, `declared` false where the file
// names none (read as mm). Body: `{ key, name, label, sheet, faces, box, hash, colour? }`, `box`
// in mm, `colour` as `#rrggbb`.
//
// # Keys
//
// A body's key is what the document reads it by, and must outlive the file's next version.
// `matchKeys` gives a new version's bodies the keys of the ones they were: by the same exact
// body, the same name and place, the same name and count, the same place, then the nearest of
// the same name. A body left over takes a key never used before (`retired` keeps the gone ones').
//
//   cadFormat(name)               "step" | "iges" | "sat" | "3dm" | "parasolid" | "brep" of a file
//                                 name, or undefined
//   meshFormat(name)              its extension when it is a mesh file's, or undefined
//   ACCEPT                        the extensions a part can be read from, for a file input
//   declaredUnit(bytes, name)     metres per unit as the file's own header says, or null
//   unitOf(metres)                `{ units, scale, words }`: the document unit and the scale onto it
//   sha256(bytes)                 promise of the hex digest
//   convert(kernel, bytes, { name, sha256, was, report })
//                                 `{ text, info }`; `was` the CadInfo of the copy it replaces;
//                                 `report(stage, i, n)` stages "open", "bodies", "write"
//   matchKeys(bodies, was)        sets each body's `key`; returns the retired keys
//   cadOf(document)               the CadInfo of a component's state (its `document`), or null
//   sizeWords(chars, kernel)      what a converted part of that size costs, or null under `LARGE`
//   LARGE, mostText(kernel)       characters: warned about from, refused from (more on a kernel
//                                 that saves compressed)
//   bodiesOnly(text)              a conversion's units and nodes as a component takes them, in a
//                                 `Raw`: the file it is written as (`format`, `commits`, ...) is
//                                 what a nested part's update needs, and nothing an insert does;
//                                 as a file it costs the kernel three more copies. null for a
//                                 text that is no conversion
//   Raw                           JSON text carried in an op as it is: never parsed here (a
//                                 -0.0 would come back 0). `JSON.stringify` writes it as a
//                                 string, which the kernel reads too; `opText` as the JSON it is
//   opText(op)                    `op` as JSON with its `Raw`s in place
//   opOutline(op)                 `op` as JSON with null for each: what a replay of the op's
//                                 adds and removes reads (forge-model.js); undefined for an op
//                                 with none

import { hasGzip } from "./forge-file.js";

const K = "cadaclysm_blacksmith_";
const VERSION = 1;

const CAD = { step: "step", stp: "step", iges: "iges", igs: "iges", sat: "sat", "3dm": "3dm", x_t: "parasolid", x_b: "parasolid", xmt_txt: "parasolid", xmt_bin: "parasolid", brep: "brep", brp: "brep" };
const MESH = new Set(["stl", "obj", "ply", "3mf", "glb", "gltf", "off", "dae", "fbx", "amf", "msh"]);
const extOf = (name) => /\.([A-Za-z0-9_]+)$/.exec(String(name ?? ""))?.[1].toLowerCase();

export const cadFormat = (name) => { const e = extOf(name); return e !== undefined && Object.hasOwn(CAD, e) ? CAD[e] : undefined; };
export const meshFormat = (name) => { const e = extOf(name); return e !== undefined && MESH.has(e) ? e : undefined; };
export const ACCEPT = Object.keys(CAD).map((e) => `.${e}`);

/// A converted part of this many characters is warned about; of `MOST_TEXT`, refused:
/// one of 147 MB goes in, is undone, saved (295 MB) and opened again; one of 249 MB goes in, but
/// its undo holds the page for a minute and its saved document did not open in ten.
export const LARGE = 10e6;
export const MOST_TEXT = 150e6;
/// On a kernel that saves a document compressed, each body once: what one string holds (537e6
/// characters), with room for the insert's own nodes.
export const MOST_TEXT_GZIP = 500e6;
export const mostText = (kernel) => (hasGzip(kernel) ? MOST_TEXT_GZIP : MOST_TEXT);

/// What a converted part of `chars` characters costs, in words; null when it is not large.
/// Measured in Chrome, in the page and in its worker. On 0.17.1: 0.12 s of a still page a
/// megabyte, twice the text in the saved file (the part and the undo step that brought it), 16
/// bytes of memory a character. On a kernel that saves compressed (448 MB of text: 30 s, an 89 MB
/// file, 1.2 GB): 0.07 s, a fifth of the text, 2.7 bytes.
export function sizeWords(chars, kernel) {
    if (chars < LARGE) return null;
    const mb = chars / 1e6, [file, still, bytes] = hasGzip(kernel) ? [0.2, 0.07, 2.7] : [2, 0.12, 16];
    return `a large part: the saved document grows by about ${Math.round(file * mb)} MB, the page stands still for about ${Math.max(1, Math.round(still * mb))} s while it goes in (and again when the document is opened), and it takes about ${(2 * bytes * mb / 1000).toFixed(1)} GB of memory`;
}

// ---- the bodies in an op

export class Raw {
    constructor(text) { this.text = text; }
    toJSON() { return this.text; }
}

const HEAD = '{"format":"cadaclysm-blacksmith","version":7,', TAIL = ',"commits":[{"id":"c0","parents":[],"ops":[],"inverses":[]}]';

export function bodiesOnly(text) {
    const end = text.lastIndexOf(TAIL);
    return text.startsWith(HEAD) && end > 0 ? new Raw(`{${text.slice(HEAD.length, end)}}`) : null;
}

export function opOutline(op) {
    let raws = 0;
    const text = JSON.stringify(op, function (key, value) { return this[key] instanceof Raw ? (raws++, null) : value; });
    return raws ? text : undefined;
}

export function opText(op) {
    const raws = [], mark = `raw ${Math.random()} `;
    const text = JSON.stringify(op, function (key, value) { return this[key] instanceof Raw ? `${mark}${raws.push(this[key].text) - 1}` : value; });
    if (!raws.length) return text;
    return text.split(`"${mark}`).map((s, i) => (i ? raws[i - 1] + s.slice(s.indexOf('"') + 1) : s)).join("");
}

// ---- units

// A document's units, in metres; anything else is scaled to mm.
const UNITS = [["mm", 0.001, "millimetres"], ["cm", 0.01, "centimetres"], ["m", 1, "metres"], ["in", 0.0254, "inches"], ["ft", 0.3048, "feet"]];
const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.abs(b);

export function unitOf(metres) {
    for (const [units, m, words] of UNITS) if (near(metres, m)) return { units, scale: 1, words };
    return { units: "mm", scale: metres / 0.001, words: `units of ${Number((metres * 1000).toPrecision(6))} mm` };
}

const NAMED = { IN: 0.0254, INCH: 0.0254, INCHES: 0.0254, MM: 0.001, FT: 0.3048, FEET: 0.3048, MI: 1609.344, MILES: 1609.344, M: 1, METERS: 1, METRES: 1, KM: 1000, MIL: 2.54e-5, MILS: 2.54e-5, UM: 1e-6, MICRONS: 1e-6, CM: 0.01, UIN: 2.54e-8 };
const latin1 = (bytes) => new TextDecoder("latin1").decode(bytes);

/// Metres per unit as the file's own header says it (what the kernel's readers go by); null
/// where it says none. The kernel hands a file's bodies over in the file's unit and does not
/// say which that is: test/forge-cad.mjs holds this against the kernel's own conversion.
export function declaredUnit(bytes, name) {
    switch (cadFormat(name)) {
        case "step": return stepUnit(latin1(bytes));
        case "iges": return igesUnit(latin1(bytes.subarray(0, 65536)));
        case "sat": return satUnit(latin1(bytes.subarray(0, 4096)));
        case "3dm": return threedmUnit(bytes);
        case "parasolid": return 1;   // always metres
        default: return null;         // .brep holds no unit
    }
}

const SI = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10, DECI: 0.1, CENTI: 0.01, MILLI: 0.001, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18 };

// The length unit the first unit context that has one assigns -- a file declares more units
// than it uses (an inch is defined by a millimetre) -- else the first length unit there is.
function stepUnit(text) {
    const body = (id) => {
        const m = new RegExp(`(?:^|[;\\s/])#${id}\\s*=([^;]*);`).exec(text);
        return m ? m[1] : null;
    };
    const factor = (unit, depth = 0) => {
        if (unit === null || depth > 8) return null;
        const si = /\bSI_UNIT\s*\(([^)]*)\)/i.exec(unit);
        if (si) {
            const args = si[1].split(",").map((a) => a.trim().toUpperCase());
            if (args.at(-1) !== ".METRE." && !/\bLENGTH_UNIT\b/i.test(unit)) return null;
            const prefix = /^\.(\w+)\.$/.exec(args.at(-2) ?? "");
            return prefix ? SI[prefix[1]] ?? 1 : 1;
        }
        const by = /\bCONVERSION_BASED_UNIT\s*\(\s*'(?:[^']|'')*'\s*,\s*#(\d+)/i.exec(unit);
        if (!by) return null;
        const measure = body(by[1]);
        const m = /\(\s*(?:\w+\s*\(\s*)?([-+0-9.Ee]+)\s*\)?\s*,\s*#(\d+)/.exec(measure ?? "");
        const base = m ? factor(body(m[2]), depth + 1) : null;
        return base === null ? null : Number(m[1]) * base;
    };
    const contexts = /\bGLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*(?:'(?:[^']|'')*'\s*,\s*'(?:[^']|'')*'\s*,\s*[^,]*,\s*)?\(([^)]*)\)/gi;
    for (let m, i = 0; i < 64 && (m = contexts.exec(text)); i++) {
        for (const ref of m[1].matchAll(/#(\d+)/g)) {
            const f = factor(body(ref[1]));
            if (f !== null && f > 0) return f;
        }
    }
    const first = /#\d+\s*=([^;]*\bLENGTH_UNIT\b[^;]*);/i.exec(text);
    const f = first ? factor(first[1]) : null;
    return f !== null && f > 0 ? f : null;
}

// The global section's fifteenth parameter, the unit's name; its fourteenth, a number, where
// the name is left out.
function igesUnit(text) {
    let g = "";
    for (const line of text.split(/\r?\n/)) if (line[72] === "G") g += line.slice(0, 72);
    if (!g) return null;
    let at = 0, sep = ",", end = ";";
    const values = [];
    const take = () => {
        while (g[at] === " ") at++;
        const h = /^(\d+)H/.exec(g.slice(at, at + 12));
        let v;
        if (h) { at += h[0].length; v = g.slice(at, at + Number(h[1])); at += Number(h[1]); while (at < g.length && g[at] !== sep && g[at] !== end) at++; }
        else { const from = at; while (at < g.length && g[at] !== sep && g[at] !== end) at++; v = g.slice(from, at).trim(); }
        return v;
    };
    // The delimiters come first, each itself a string that may be left out.
    if (g[at] !== sep) sep = take() || ",";
    at++;
    if (g[at] !== sep) end = take() || ";";
    at++;
    while (values.length < 13 && at < g.length) { values.push(take()); if (g[at] === end) break; at++; }
    const named = NAMED[(values[12] ?? "").trim().toUpperCase()];
    if (named !== undefined) return named;
    return { 1: 0.0254, 2: 0.001, 4: 0.3048, 5: 1609.344, 6: 1, 7: 1000, 8: 2.54e-5, 9: 1e-6, 10: 0.01, 11: 2.54e-8 }[values[11]] ?? null;
}

// The header's third line gives millimetres per unit first; an old file has no such line.
function satUnit(text) {
    const lines = text.split(/\r?\n/);
    if (/^\s*[A-Za-z]/.test(lines[1] ?? "")) return null;
    const three = (s) => /^\s*([-+0-9.eE]+)\s+[-+0-9.eE]+\s+[-+0-9.eE]+/.exec(s ?? "");
    // The tolerance line, or what follows the date on the line before it.
    let m = three(lines[2]);
    const tail = /(?:\d{4}|_)\s+([-+0-9.eE]+\s+[-+0-9.eE]+\s+[-+0-9.eE]+)\s*$/.exec(lines[1] ?? "");
    if (tail) m = three(tail[1]);
    const mm = m ? Number(m[1]) : NaN;
    return mm > 0 && Number.isFinite(mm) ? mm / 1000 : null;
}

// The settings table's units record. The file is chunks: a code, a length (four bytes in files
// before version 50, eight since), the content; a code with the top bit set has no content.
function threedmUnit(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const wide = Number(latin1(bytes.subarray(24, 32)).trim()) >= 50;
    const find = (at, end, wanted) => {
        while (at + (wide ? 12 : 8) <= end) {
            const code = v.getUint32(at, true);
            const length = wide ? Number(v.getBigInt64(at + 4, true)) : v.getInt32(at + 4, true);
            const from = at + (wide ? 12 : 8);
            const to = code >= 0x80000000 || length < 0 ? from : from + length;
            if (to > end) return null;
            if (code === wanted) return [from, to];
            at = to;
        }
        return null;
    };
    const table = find(32, bytes.length, 0x10000015);
    const record = table && find(table[0], table[1], 0x20008031);
    if (!record || record[1] - record[0] < 8) return null;
    const version = v.getInt32(record[0], true);
    if (version < 100 || version >= 200) return null;
    return { 1: 1e-6, 2: 1e-3, 3: 1e-2, 4: 1, 5: 1e3, 6: 2.54e-8, 7: 2.54e-5, 8: 0.0254, 9: 0.3048, 10: 1609.344 }[v.getUint32(record[0] + 4, true)] ?? null;
}

// ---- the file's digest

export async function sha256(bytes) {
    // Only a secure page has the browser's; the same digest either way.
    const subtle = globalThis.crypto?.subtle;
    const digest = subtle ? new Uint8Array(await subtle.digest("SHA-256", bytes)) : sha256Slow(bytes);
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function sha256Slow(bytes) {
    const primes = [];
    for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
    const frac = (x) => ((x - Math.floor(x)) * 2 ** 32) | 0;
    const k = primes.map((p) => frac(Math.cbrt(p)));
    const h = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)));
    const n = bytes.length, total = Math.ceil((n + 9) / 64) * 64;
    const tail = new Uint8Array(total - Math.floor(n / 64) * 64);
    tail.set(bytes.subarray(Math.floor(n / 64) * 64));
    tail[n % 64] = 0x80;
    const tv = new DataView(tail.buffer);
    tv.setUint32(tail.length - 8, Math.floor(n / 2 ** 29));
    tv.setUint32(tail.length - 4, (n * 8) >>> 0);
    const body = new DataView(bytes.buffer, bytes.byteOffset, n);
    const w = new Int32Array(64);
    const rot = (x, r) => (x >>> r) | (x << (32 - r));
    for (let at = 0; at < total; at += 64) {
        const inBody = at + 64 <= n;
        const v = inBody ? body : tv, from = inBody ? at : at - (total - tail.length);
        for (let i = 0; i < 16; i++) w[i] = v.getInt32(from + 4 * i);
        for (let i = 16; i < 64; i++) {
            const a = w[i - 15], b = w[i - 2];
            w[i] = (w[i - 16] + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7] + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10))) | 0;
        }
        const s = h.slice();
        for (let i = 0; i < 64; i++) {
            const t1 = (s[7] + (rot(s[4], 6) ^ rot(s[4], 11) ^ rot(s[4], 25)) + ((s[4] & s[5]) ^ (~s[4] & s[6])) + k[i] + w[i]) | 0;
            const t2 = ((rot(s[0], 2) ^ rot(s[0], 13) ^ rot(s[0], 22)) + ((s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]))) | 0;
            s.pop();
            s.unshift((t1 + t2) | 0);
            s[4] = (s[4] + t1) | 0;
        }
        for (let i = 0; i < 8; i++) h[i] = (h[i] + s[i]) | 0;
    }
    const out = new Uint8Array(32), ov = new DataView(out.buffer);
    h.forEach((x, i) => ov.setInt32(4 * i, x));
    return out;
}

// ---- the conversion

// A 53-bit digest of a body's text: whether it is the very same body.
function digest(s) {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        a = Math.imul(a ^ c, 2654435761);
        b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// A name the reader made up where the file gives none: its class, or its record's number,
// which the next save of the file renumbers.
const MADE_UP = /^(?:brep|solid|lump|body|shell|surface|sheet|trimmed (?:parametric )?surface|bounded surface|manifold solid|extrusion|)(?:[ _]?#?\d+)?$/i;

// Those that say nothing even to read: a record's number, or the bare class.
const NO_NAME = /^(?:(?:brep|solid|lump|body|shell|surface|sheet)?[ _]?#\d+|brep|lump|trimmed (?:parametric )?surface|bounded surface)$/i;

const hex = (c) => `#${c.slice(0, 3).map((x) => Math.round(Math.min(Math.max(x, 0), 1) * 255).toString(16).padStart(2, "0")).join("")}`;

// One colour for the body: its own, else the one most of its faces have (the forge draws a body
// in one colour).
function colourOf(b) {
    if (Array.isArray(b.colour)) return hex(b.colour);
    const n = new Map();
    for (const c of b.face_colours ?? []) if (Array.isArray(c)) n.set(hex(c), (n.get(hex(c)) ?? 0) + 1);
    return [...n].sort((x, y) => y[1] - x[1])[0]?.[0];
}

// What is told of a body off its JSON: whether it is open (an edge not shared by two trims),
// its faces and its box in mm -- of its edges' points, or its curves' where it has none.
function describe(json, name, mm) {
    const b = JSON.parse(json);
    const uses = new Map();
    let open = !b.trims?.length && (b.faces?.length ?? 0) === 0;
    for (const t of b.trims ?? []) {
        if (t.edge === undefined) open = true;
        else uses.set(t.edge, (uses.get(t.edge) ?? 0) + 1);
    }
    for (const n of uses.values()) if (n !== 2) open = true;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const see = (p) => { for (let i = 0; i < 3; i++) { if (p[i] < lo[i]) lo[i] = p[i]; if (p[i] > hi[i]) hi[i] = p[i]; } };
    const isPoint = (p) => Array.isArray(p) && p.length === 3 && typeof p[0] === "number";
    for (const e of b.edges3d ?? []) for (const p of e) see(p);
    if (lo[0] === Infinity) {
        const walk = (v) => { if (isPoint(v)) see(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { for (const k of ["from", "to", "points", "basis"]) if (v[k]) walk(v[k]); if (v.frame?.origin) see(v.frame.origin); } };
        walk(b.curves3d ?? []);
        if (lo[0] === Infinity) for (const s of b.surfaces ?? []) walk(s);
    }
    const round = (x) => (Number.isFinite(x) ? Number((x * mm).toPrecision(9)) : 0);
    return { name: NO_NAME.test(name.trim()) ? "" : name.trim(), sheet: open, faces: b.faces?.length ?? 0, box: [...lo.map(round), ...hi.map(round)], hash: digest(json), colour: colourOf(b) };
}

/// See the header.
export function convert(kernel, bytes, { name, sha256: sha, was = null, report = () => {} }) {
    const format = cadFormat(name);
    const mesh = meshFormat(name);
    if (mesh) throw new Error(`a .${mesh} file is a mesh: it has no exact bodies to bring in as a part`);
    if (!format) throw new Error("not a CAD file the forge reads (STEP, IGES, SAT, .3dm, Parasolid, .brep)");
    if (typeof kernel[`${K}open_file`] !== "function") throw new Error("this kernel package reads no CAD files");
    const most = mostText(kernel);
    report("open", 0, 1);
    const metres = declaredUnit(bytes, name);
    const unit = unitOf(metres ?? 0.001);
    const mm = metres === null ? 1 : metres * 1000;
    let solids;
    try {
        solids = Array.from(kernel[`${K}open_file`](bytes, extOf(name)));
    } catch (e) {
        const why = String(e?.message ?? e).replace(/^open: /, "");
        if (/draws no B-rep body/.test(why)) throw new Error("the file holds no solid bodies (a mesh, curves or a drawing cannot be a part)");
        throw new Error(why);
    }
    const texts = [], bodies = [];
    let size = 0;
    for (let i = 0; i < solids.length; i++) {
        report("bodies", i, solids.length);
        let s = solids[i];
        const label = kernel[`${K}solid_name`](s) ?? "";
        if (unit.scale !== 1) {
            const scaled = kernel[`${K}scaled`](s, unit.scale);
            kernel[`${K}solid_free`](s);
            s = scaled;
        }
        let json;
        try { json = kernel[`${K}document_solid_body`](s); } catch (e) { throw new Error(`body ${i + 1}${label ? ` (${label})` : ""}: ${String(e?.message ?? e).replace(/^document_solid_body: /, "")}`); }
        kernel[`${K}solid_free`](s);
        size += json.length;
        if (size > most) throw new Error(`the file is too large to keep in a document: its bodies come to more than ${Math.round(most / 1e6)} MB${i + 1 < solids.length ? ` (${i + 1} of ${solids.length} read)` : ""}`);
        texts.push(json);
        bodies.push(describe(json, label, unit.scale !== 1 ? 1 : mm));
    }
    report("write", 0, 1);
    const retired = matchKeys(bodies, was);
    const info = { version: VERSION, format, sha256: sha ?? null, bytes: bytes.length, units: unit.words, declared: metres !== null, bodies, retired };
    const nodes = [JSON.stringify({ id: "cad", kind: "value", name: "CAD file", meta: { forge: { cad: info } }, value: 0 })];
    bodies.forEach((b, i) => {
        nodes.push(`{"id":"b${i + 1}","kind":"${b.sheet ? "sheet.body" : "solid.body"}","name":${JSON.stringify(b.label)},"body":${texts[i]}}`);
        nodes.push(JSON.stringify({ id: `k${i + 1}`, kind: "part.body", body: b.key, solids: [`b${i + 1}`] }));
    });
    const text = `${HEAD}"units":"${unit.units}","params":{},"nodes":[\n${nodes.join(",\n")}\n]${TAIL},"branches":{"main":"c0"},"branch":"main","head":"c0"}\n`;
    return { text, info };
}

// ---- the bodies' keys

const centre = (b) => [0, 1, 2].map((i) => (b.box[i] + b.box[i + 3]) / 2);
const span = (b) => Math.max(1e-9, ...[0, 1, 2].map((i) => b.box[i + 3] - b.box[i]));
const apart = (a, b) => Math.hypot(...centre(a).map((x, i) => x - centre(b)[i]));
const samePlace = (a, b) => a.faces === b.faces && a.box.every((x, i) => Math.abs(x - b.box[i]) <= 1e-6 * Math.max(span(a), span(b)));
const named = (b) => !MADE_UP.test(b.name);

/// See the header. Labels too: the body's name, numbered where several share it.
export function matchKeys(bodies, was) {
    // A body the file does not name is stored as "body": the same as no name.
    for (const b of bodies) b.name = b.name || "body";
    const old = was?.bodies ?? [];
    const left = new Set(old), news = new Set(bodies);
    const pair = (n, o) => { n.key = o.key; news.delete(n); left.delete(o); };
    // Pairs the bodies alike by `key` that `fits` accepts, the likeliest first where `by` ranks them.
    const pass = (key, fits, by) => {
        const olds = new Map();
        for (const o of left) { const k = key(o); if (!olds.has(k)) olds.set(k, []); olds.get(k).push(o); }
        const found = [];
        for (const n of news) for (const o of olds.get(key(n)) ?? []) if (fits(n, o)) found.push([by ? by(n, o) : 0, n, o]);
        if (by) found.sort((a, b) => a[0] - b[0]);
        for (const [, n, o] of found) if (news.has(n) && left.has(o)) pair(n, o);
    };
    const any = () => true, byName = (b) => b.name, byFaces = (b) => b.faces;
    pass((b) => `${b.hash} ${b.name}`, any);
    pass((b) => b.hash, any);
    pass(byName, (n, o) => named(n) && samePlace(n, o));
    pass(byFaces, samePlace);
    pass(byName, named, apart);
    // Bodies the file does not name, one of each left: the same one, edited.
    if (news.size === 1 && left.size === 1) { const [n] = news, [o] = left; if (!named(n) && !named(o)) pair(n, o); }
    // Several: the ones that still overlap where they were.
    const overlap = (a, b) => [0, 1, 2].every((i) => Math.min(a.box[i + 3], b.box[i + 3]) - Math.max(a.box[i], b.box[i]) >= 0);
    pass(() => 0, (n, o) => !named(n) && !named(o) && overlap(n, o), (n, o) => apart(n, o) / span(o) + Math.abs(n.faces - o.faces));
    const retired = new Set([...(was?.retired ?? []), ...Array.from(left, (o) => o.key)]);
    const taken = new Set([...old.map((o) => o.key), ...retired]);
    const count = new Map(), seen = new Map();
    for (const b of bodies) count.set(b.name, (count.get(b.name) ?? 0) + 1);
    for (const b of bodies) {
        seen.set(b.name, (seen.get(b.name) ?? 0) + 1);
        b.label = count.get(b.name) > 1 ? `${b.name} ${seen.get(b.name)}` : b.name;
    }
    for (const b of bodies) {
        if (!news.has(b)) continue;
        const base = named(b) ? identifier(b.name) : "body";
        let key = base;
        for (let i = base === "body" ? 1 : 2; key === "body" || taken.has(key); i++) key = `${base}_${i}`;
        taken.add(key);
        b.key = key;
    }
    return [...retired].sort();
}

function identifier(name) {
    let s = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
    if (!s) return "body";
    return /^[0-9]/.test(s) ? `b_${s}` : s;
}

/// See the header.
export function cadOf(document) {
    const cad = document?.nodes?.find?.((n) => n.id === "cad" && n.kind === "value")?.meta?.forge?.cad;
    return cad && typeof cad === "object" && Array.isArray(cad.bodies) ? cad : null;
}
