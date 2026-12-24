// Linked parts: a part file kept as a document component with a link back to its file, and a
// `component.derive` node that brings the part's bodies in as held bodies. No DOM: importable
// by the page, the worker and node. The page reads files (forge.js); this file turns their
// text into what the kernel takes and the commands' ops.
//
// # The layout (forge-model.js's contract, this part of it)
//
// A linked part named `<c>` (a component name: see `nameOf`) is
//   - the document component `<c>` (`{ op: "component", name, document, link: { path,
//     auto_update } }`), the part file's state, with its link -- a path relative to the parts
//     folder (spec docs/superpowers/specs/2026-11-28-forge-linked-parts-design.md);
//   - `p_<c>`, `component.derive` `{ component: "<c>", bodies: [keys], configuration?,
//     params? }`, `meta.forge: { kind: "part", file }` -- not an item (not held);
//   - per body `p_<c>__<key>`, `value` `{ value: "=p_<c>.bodies.<key>" }`, named "<c> <body>",
//     `meta.show: true`: a held body (forge-model.js `heldOf`), placed, joined, cut as any.
// A body key is the part's `part.body` name or, in a part with none (a forge file), a
// visible body item's head id (`i3`). Keys are read with `.`, so they must be names.
//
// # CAD files
//
// A part may be a CAD file (STEP, IGES, SAT, .3dm, Parasolid, .brep). What is embedded is then its
// conversion (forge-cad.js), a part document as any other -- its own `part.body` keys, no
// parameters, no configurations -- which says inside itself what file it is of. The page
// converts it in a worker and hands the text in; its link names the CAD file, which the kernel
// cannot read as a source: a CAD part's row is judged by the page, the file's digest against
// the one in the copy (forge-links-panel.js), and only the conversion of a changed file is ever
// handed to the kernel as that source. A CAD file has no history to keep: its insert (and a top
// part's update) is one step holding the bodies alone (`bodiesOnly`), not the file they are
// written as.
//
// # Nested parts
//
// A part file may hold linked parts of its own (its `components`, each with its link): the
// kernel evaluates them inside the part's copy. `check_links_from` lists them after their host
// with `at` (the path of names from the top, `["asm", "pin"]`) and `resolved` (the link's path
// against the host's file's folder, relative to the parts folder: what is read for it). A row's
// key is `at` joined with `/` (`asm/pin`), a top row's its name; its source's key is `resolved`,
// a top row's its path. An update is deep: a part's copy is replaced by its file, then the
// parts inside it by theirs, bottom up, and the new copy goes in by `part_update` as any. Only
// the document's own parts are relinked, broken, edited or removed: a nested part is changed
// in its host's file (refused here, naming the host). A file that includes itself, at any
// depth, is refused when it is inserted or relinked to, and reads as `unreadable` in a check.
//
// # Here
//
//   hasLinks(kernel)                  the package has the link calls (else the UI hides)
//   nameOf(text)                      a component name off a file's stem: "puck (2).json" -> "puck_2"
//   isKey(s)                          a body key the derive can be read with: an identifier
//   partInfo(kernel, text, path?)     `{ bodies: [{ key, name, ok, why? }], params: {name: value},
//                                     configurations: [names], units }` of a part file's text;
//                                     refused (Error) for one that is not a document, or, given
//                                     the path it is linked at, one that includes itself
//   cycleOf(kernel, text, path)       the kernel's words when the part file `text`, linked at
//                                     `path`, includes itself at any depth; else null
//   componentInfo(kernel, doc, key)   `partInfo` of linked part `key`'s embedded copy (the
//                                     list's edit, with no file at hand); `a/b` a nested one
//   hasCad(kernel)                    the package reads CAD files
//   cadCopies(kernel, doc)            Map row key -> the CadInfo (forge-cad.js) of every copy, at
//                                     any depth, that is a CAD file's conversion. Reads the whole
//                                     document: keep what it says by the copies' hashes
//   linkRows(kernel, doc, sources?)   `check_links_from`'s rows (sources `{ path: text|null }`,
//                                     nested rows' by their `resolved`; none: every row
//                                     `missing`, which is how the page lists the links without
//                                     reading a file), nested ones after their host
//   rowKey(row), sourceOf(row)        a row's key (`asm/pin`) and its source's key (see above)
//   isNested(row)                     the row is a part inside a part
//   deepUpdate(kernel, doc, jobs, autoOnly?)
//                                     the deep update on a scratch copy of `doc`: `jobs`
//                                     `[{ sources }]`, each run in turn over every part
//                                     (`update_links_deep_from`), a part whose source is not
//                                     among a job's left as it is (so a job's sources pick
//                                     which parts it updates). Returns
//                                     `{ parts: { name: copy }, rows }`: the top parts whose copy
//                                     moved, for `part_update`, and the kernel's report rows
//   components(kernel, doc)           the document's component names (`document_save`'s
//                                     `components` keys), in name order
//   partOf(model, name)               `{ derive, bodies: [keys], configuration, params, file }`
//                                     of linked part `name` off its `p_<c>` node, or undefined
//   partOps(d, cmd, drop)             the ops of the part commands on a forge-commands.js draft
//                                     (`part`, `part_edit`, `part_update`, `relink`, `unlink`,
//                                     `part_remove`); false for any other command. `drop(ids)`
//                                     takes nodes out as the forge's delete does (the items
//                                     they are, their readers made stand-ins). `part` refuses a
//                                     file that includes itself (with `d.kernel`); `part_update`
//                                     takes a file's text or a copy (`deepUpdate`'s), and in
//                                     `bodies: { name: keys }` the keys a CAD part's new copy
//                                     has: the derive reads those of the part's bodies, and one
//                                     gone from the file fails alone. `part`'s bodies may give a
//                                     `colour` (`#rrggbb`), and `cad: true` is a conversion,
//                                     which links nothing (no cycle to look for). relink,
//                                     unlink, edit and remove refuse a nested key
//   deriveId(c), bodyId(c, key)       the node ids

import { bodiesOnly, cadOf } from "./forge-cad.js";
import { reserveForLoad, reserveForOp } from "./forge-memory.js";

const K = "cadaclysm_blacksmith_";

export const hasLinks = (kernel) => typeof kernel?.[K + "document_check_links_from"] === "function";
export const hasCad = (kernel) => hasLinks(kernel) && typeof kernel?.[K + "open_file"] === "function" && typeof kernel?.[K + "document_solid_body"] === "function";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const isKey = (s) => typeof s === "string" && IDENT.test(s);

export const deriveId = (c) => `p_${c}`;
export const bodyId = (c, key) => `p_${c}__${key}`;

/// A component name off a file name: its stem, every run of other characters an `_`, a
/// leading digit prefixed, "part" for nothing left.
export function nameOf(file) {
    const stem = String(file ?? "").replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "");
    let s = stem.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
    if (!s) s = "part";
    if (/^[0-9]/.test(s)) s = `part_${s}`;
    return s;
}

function call(kernel, name, ...args) {
    const fn = kernel?.[K + name];
    if (typeof fn !== "function") throw new Error(`the kernel has no \`${K + name}\``);
    return fn(...args);
}

/// A row's key: `at` joined with `/` for a nested part, else its name.
export const rowKey = (r) => (Array.isArray(r?.at) && r.at.length ? r.at.join("/") : r?.name);
/// The key a row's source is handed in by: `resolved` for a nested part, else its path.
export const sourceOf = (r) => (typeof r?.resolved === "string" ? r.resolved : r?.path);
export const isNested = (r) => Array.isArray(r?.at) && r.at.length > 1;

const SELF = /includes itself/;

/// The kernel's words when part file `text`, linked at `path`, includes itself (see the
/// header); else null. Its copies' links are what is followed: the files they name are not read.
export function cycleOf(kernel, text, path) {
    if (!hasLinks(kernel) || typeof path !== "string" || !path) return null;
    const scratch = call(kernel, "document_new", "mm");
    try {
        try {
            call(kernel, "document_apply", scratch, JSON.stringify({ op: "component", name: "part", document: text, link: { path } }), undefined);
        } catch {
            return null;   // not a document: partInfo says so
        }
        const hit = linkRows(kernel, scratch, { [path]: text }).find((r) => r.status === "unreadable" && SELF.test(r.message ?? ""));
        return hit ? hit.message.replace(/`/g, "") : null;
    } finally {
        call(kernel, "document_free", scratch);
    }
}

/// What a part file offers (see the header).
export function partInfo(kernel, text, path) {
    let lit;
    try { lit = JSON.parse(text); } catch { throw new Error("not a cadaclysm-blacksmith document (it is not JSON)"); }
    if (lit?.format !== "cadaclysm-blacksmith") throw new Error("not a cadaclysm-blacksmith document");
    const self = path ? cycleOf(kernel, text, path) : null;
    if (self) throw new Error(`the part includes itself: ${self}`);
    let doc;
    try { doc = call(kernel, "document_load", text); } catch (e) { throw new Error(String(e?.message ?? e).replace(/^document_load: /, "")); }
    try {
        return infoOf(kernel, doc, lit);
    } finally {
        call(kernel, "document_free", doc);
    }
}

/// `partInfo` of linked part `key`'s embedded copy in `doc` (its file not read): the copy's
/// state built again in a scratch document, its parameters, its own parts (with their links)
/// and its nodes added in order. `key` `a/b` is part `b` inside part `a`.
export function componentInfo(kernel, doc, key) {
    const saved = JSON.parse(call(kernel, "document_save_state", doc));
    let st = saved;
    for (const n of String(key).split("/")) st = st?.components?.[n]?.document;
    if (!st || typeof st !== "object") throw new Error(`no part \`${key}\``);
    const scratch = call(kernel, "document_new", st.units ?? "mm");
    try {
        const apply = (op) => { const text = JSON.stringify(op); reserveForOp(kernel, text.length); return call(kernel, "document_apply", scratch, text, undefined); };
        for (const [n, v] of Object.entries(st.params ?? {})) apply({ op: "param", name: n, value: v });
        for (const [n, c] of Object.entries(st.components ?? {})) apply({ op: "component", name: n, document: c.document, ...(c.link ? { link: c.link } : {}) });
        for (const node of st.nodes ?? []) apply({ op: "add", node });
        const info = infoOf(kernel, scratch, st);
        const named = st.configurations && typeof st.configurations === "object" ? Object.keys(st.configurations) : [];
        if (!info.configurations.length && named.length) info.configurations = named;
        return info;
    } finally {
        call(kernel, "document_free", scratch);
    }
}

// What a part document handle offers (`partInfo`'s answer); `lit` its file form.
function infoOf(kernel, doc, lit) {
    {
        const nodes = JSON.parse(call(kernel, "document_nodes", doc, null));
        const params = JSON.parse(call(kernel, "document_params", doc) ?? "{}");
        let configurations = [];
        try { configurations = JSON.parse(call(kernel, "document_configurations", doc)).map((c) => c.name ?? c).filter((n) => typeof n === "string"); } catch { configurations = []; }
        const marked = nodes.filter((n) => n.kind === "part.body" && typeof n.body === "string");
        let bodies;
        if (marked.length) {
            bodies = [...new Set(marked.map((n) => n.body))].map((name) => ({ key: name, name }));
        } else {
            // A forge file: its visible body items, by head id.
            const solid = new Set(["solid", "sheet"]);
            const status = JSON.parse(call(kernel, "document_evaluate", doc, true));
            const typeOf = new Map(status.map((s) => [s.id, s.type]));
            bodies = nodes
                .filter((n) => /^i(0|[1-9][0-9]*)$/.test(n.id) && !n.hidden && (solid.has(typeOf.get(n.id)) || /^(solid|sheet)\./.test(n.kind)))
                .map((n) => ({ key: n.id, name: typeof n.name === "string" ? n.name : n.id }));
        }
        bodies = bodies.map((b) => (isKey(b.key) ? { ...b, ok: true } : { ...b, ok: false, why: `\`${b.key}\` is not a name the forge can read a body by` }));
        return { bodies, params: plainParams(params), configurations, units: lit.units ?? "mm" };
    }
}

// `document_params`' JSON as `{ name: value }`: a parameter given as a record keeps its
// `value` (or its expression's text).
function plainParams(p) {
    const out = {};
    const entries = Array.isArray(p) ? p.map((x) => [x.name, x]) : Object.entries(p ?? {});
    for (const [name, v] of entries) {
        if (typeof name !== "string") continue;
        out[name] = v !== null && typeof v === "object" && !Array.isArray(v) ? (v.value ?? v.expr ?? v.text ?? JSON.stringify(v)) : v;
    }
    return out;
}

/// `check_links_from`'s rows (see the header).
export function linkRows(kernel, doc, sources = {}) {
    if (!hasLinks(kernel)) return [];
    return JSON.parse(call(kernel, "document_check_links_from", doc, JSON.stringify(sources)));
}

/// The CAD conversions the document holds (see the header).
export function cadCopies(kernel, doc) {
    const out = new Map();
    const walk = (components, at) => {
        for (const [n, c] of Object.entries(components ?? {})) {
            const key = at ? `${at}/${n}` : n;
            const cad = cadOf(c?.document);
            if (cad) out.set(key, cad);
            walk(c?.document?.components, key);
        }
    };
    walk(JSON.parse(call(kernel, "document_save_state", doc)).components, "");
    return out;
}

/// The deep update on a scratch copy of `doc` (see the header). A job's sources not handed in
/// read as missing, and those parts are left as they are.
export function deepUpdate(kernel, doc, jobs, autoOnly = false) {
    const text = call(kernel, "document_save_state", doc);
    const was = JSON.parse(text).components ?? {};
    reserveForLoad(kernel, text.length);
    const scratch = call(kernel, "document_load", text);
    try {
        const rows = [];
        for (const { sources = {} } of jobs) {
            // No name: a named part whose own file is not handed in is refused, and a nested
            // part's update hands in only its own files.
            const got = JSON.parse(call(kernel, "document_update_links_deep_from", scratch, JSON.stringify(sources), null, autoOnly, true, "update links"));
            rows.push(...(got.links ?? []));
        }
        const after = call(kernel, "document_save_state", scratch);
        const now = JSON.parse(after).components ?? {};
        const moved = Object.keys(now).filter((n) => was[n] && was[n].hash !== now[n].hash);
        const texts = moved.length ? copyTexts(after) : new Map();
        const parts = Object.fromEntries(moved.map((n) => [n, texts.get(n)]));
        return { parts, rows };
    } finally {
        call(kernel, "document_free", scratch);
    }
}

// Each component's copy in a saved document as the kernel wrote it, name -> text. Never through
// JSON.parse and back: a -0.0 comes back as 0, and a nested part's hash no longer holds.
function copyTexts(text) {
    const marks = /["{}[\]]/g;
    // Past the string at `i`.
    const pastString = (i) => {
        for (let j = i + 1; ; j++) {
            j = text.indexOf('"', j);
            let back = 0;
            while (text[j - 1 - back] === "\\") back++;
            if (back % 2 === 0) return j + 1;
        }
    };
    // Past the value at `i`.
    const past = (i) => {
        if (text[i] === '"') return pastString(i);
        if (text[i] !== "{" && text[i] !== "[") { while (!/[,}\]\s]/.test(text[i])) i++; return i; }
        let depth = 0;
        for (marks.lastIndex = i; ;) {
            const m = marks.exec(text);
            if (m[0] === '"') marks.lastIndex = pastString(m.index);
            else if (m[0] === "{" || m[0] === "[") depth++;
            else if (--depth === 0) return m.index + 1;
        }
    };
    const space = (i) => { while (/\s/.test(text[i])) i++; return i; };
    // The object at `i`: key -> [from, to] of its value.
    const members = (i) => {
        const out = new Map();
        for (i = space(i + 1); text[i] === '"'; i = space(i)) {
            const e = pastString(i), key = JSON.parse(text.slice(i, e));
            const from = space(space(e) + 1), to = past(from);
            out.set(key, [from, to]);
            i = space(to);
            if (text[i] === ",") i++;
        }
        return out;
    };
    const out = new Map(), components = members(space(0)).get("components");
    if (!components) return out;
    for (const [n, [from]] of members(components[0])) {
        const document = members(from).get("document");
        if (document) out.set(n, text.slice(...document));
    }
    return out;
}

/// The document's component names, in name order.
export function components(kernel, doc) {
    const saved = JSON.parse(call(kernel, "document_save_state", doc));
    return Object.keys(saved.components ?? {}).sort();
}

/// Linked part `name` off its derive node (see the header).
export function partOf(model, name) {
    const derive = model.node(deriveId(name));
    if (!derive || derive.kind !== "component.derive") return undefined;
    return {
        derive,
        bodies: Array.isArray(derive.bodies) ? derive.bodies.slice() : [],
        configuration: typeof derive.configuration === "string" ? derive.configuration : null,
        params: derive.params && typeof derive.params === "object" ? { ...derive.params } : {},
        file: derive.meta?.forge?.file ?? null,
        cad: Array.isArray(derive.meta?.forge?.cad?.bodies) ? derive.meta.forge.cad : null,
    };
}

const fail = (m) => { throw new Error(m); };

function checkName(op, name) {
    if (!isKey(name)) fail(`${op}: \`${name}\` is not a part name (letters, digits and _)`);
}

// A nested key (`asm/pin`) refused: that part is its host's file's to change.
function topOnly(op, name) {
    if (typeof name !== "string" || !name.includes("/")) return;
    const at = name.split("/");
    fail(`${op}: \`${at[at.length - 1]}\` is a part inside \`${at.slice(0, -1).join("/")}\`: change it in that part's file, then update \`${at[0]}\``);
}

// The derive node's fields from a command's.
function deriveFields(cmd) {
    const out = {};
    if (typeof cmd.configuration === "string" && cmd.configuration) out.configuration = cmd.configuration;
    const params = {};
    for (const [k, v] of Object.entries(cmd.params ?? {})) {
        if (v === null || v === undefined || v === "") continue;
        params[k] = typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
    }
    if (Object.keys(params).length) out.params = params;
    return out;
}

function bodyNode(c, key, { name, colour } = {}) {
    return { id: bodyId(c, key), kind: "value", name: `${c} ${name ?? key}`, value: `=${deriveId(c)}.bodies.${key}`, meta: { show: true, ...(typeof colour === "string" ? { colour } : {}) } };
}

function keysOf(op, bodies) {
    if (!Array.isArray(bodies) || !bodies.length) fail(`${op}: no body to bring in`);
    const keys = bodies.map((b) => (typeof b === "string" ? b : b?.key));
    for (const k of keys) if (!isKey(k)) fail(`${op}: \`${k}\` is not a name the forge can read a body by`);
    return keys;
}

// The labels (and colours) of a command's bodies: `[{ key, name, colour? }]` or keys.
const labelsOf = (bodies) => new Map((bodies ?? []).map((b) => (typeof b === "string" ? [b, { name: b }] : [b.key, { name: b.name ?? b.key, colour: b.colour }])));

/// The ops of a part command on draft `d` (see the header); false for another command.
export function partOps(d, cmd, drop) {
    const op = cmd?.op;
    switch (op) {
        case "part": {
            const c = cmd.name;
            checkName(op, c);
            if (d.has(deriveId(c))) fail(`part: there is a part \`${c}\` already`);
            if (typeof cmd.text !== "string") fail("part: no part file");
            const self = !cmd.cad && d.kernel && typeof cmd.path === "string" ? cycleOf(d.kernel, cmd.text, cmd.path) : null;
            if (self) fail(`part: the part includes itself: ${self}`);
            const keys = keysOf(op, cmd.bodies);
            const labels = labelsOf(cmd.bodies);
            const link = typeof cmd.path === "string" && cmd.path ? { path: cmd.path, ...(cmd.auto ? { auto_update: true } : {}) } : undefined;
            d.raw({ op: "component", name: c, document: (cmd.cad && bodiesOnly(cmd.text)) || cmd.text, ...(link ? { link } : {}) });
            d.add({ id: deriveId(c), kind: "component.derive", component: c, bodies: keys, ...deriveFields(cmd), meta: { forge: { kind: "part", file: cmd.file ?? cmd.path ?? null, ...(cmd.info ? { cad: cmd.info } : {}) } } });
            for (const k of keys) d.add(bodyNode(c, k, labels.get(k)));
            return true;
        }
        case "part_edit": {
            const c = cmd.name;
            topOnly(op, c);
            const derive = d.node(deriveId(c)) ?? fail(`part_edit: no part \`${c}\``);
            const keys = keysOf(op, cmd.bodies);
            const labels = labelsOf(cmd.bodies);
            const fields = deriveFields(cmd);
            d.set(deriveId(c), { bodies: keys, configuration: fields.configuration ?? null, params: fields.params ?? null });
            const had = Array.isArray(derive.bodies) ? derive.bodies : [];
            const gone = had.filter((k) => !keys.includes(k) && d.has(bodyId(c, k))).map((k) => bodyId(c, k));
            if (gone.length) drop(gone);
            const at = d.index(deriveId(c)) + 1;
            let next = at;
            for (const k of keys) {
                if (d.has(bodyId(c, k))) { next = d.index(bodyId(c, k)) + 1; continue; }
                d.add(bodyNode(c, k, labels.get(k)), next++);
            }
            return true;
        }
        case "part_update": {
            const parts = cmd.parts ?? {};
            const names = Object.keys(parts).sort();
            if (!names.length) fail("part_update: nothing to update");
            for (const c of names) {
                topOnly(op, c);
                const v = parts[c];
                if (typeof v !== "string" && (v === null || typeof v !== "object" || Array.isArray(v))) fail(`part_update: no file for \`${c}\``);
                d.raw({ op: "component", name: c, document: (typeof v === "string" && cmd.bodies?.[c] && bodiesOnly(v)) || v });
                const offered = cmd.bodies?.[c];
                const derive = d.node(deriveId(c));
                if (!derive) continue;
                // What the node says of the copy goes with the copy.
                const forge = derive.meta?.forge, info = cmd.infos?.[c];
                if (forge && (info || forge.cad)) {
                    const { cad, ...rest } = forge;
                    d.set(deriveId(c), { meta: { ...derive.meta, forge: info ? { ...rest, cad: info } : rest } });
                }
                if (!Array.isArray(offered)) continue;
                // The part's bodies as its nodes are, in the order they were read by; a body back in
                // the file is read again.
                const prefix = bodyId(c, "");
                const had = [...new Set([...(Array.isArray(derive.bodies) ? derive.bodies : []), ...d.order.filter((id) => id.startsWith(prefix) && d.node(id)?.value === `=${deriveId(c)}.bodies.${id.slice(prefix.length)}`).map((id) => id.slice(prefix.length))])];
                const keys = had.filter((k) => offered.includes(k));
                if (JSON.stringify(keys) !== JSON.stringify(derive.bodies)) d.set(deriveId(c), { bodies: keys });
            }
            return true;
        }
        case "relink": {
            const c = cmd.name;
            topOnly(op, c);
            if (typeof cmd.path !== "string" || !cmd.path) fail("relink: no path");
            d.raw({ op: "link", name: c, path: cmd.path, auto_update: Boolean(cmd.auto) });
            return true;
        }
        case "unlink": {
            topOnly(op, cmd.name);
            d.raw({ op: "link", name: cmd.name, path: null });
            return true;
        }
        case "part_remove": {
            const c = cmd.name;
            topOnly(op, c);
            const derive = d.node(deriveId(c));
            if (derive) drop([...(Array.isArray(derive.bodies) ? derive.bodies : []).map((k) => bodyId(c, k)).filter((id) => d.has(id)), deriveId(c)]);
            d.raw({ op: "component", name: c, document: null });
            return true;
        }
        default:
            return false;
    }
}
