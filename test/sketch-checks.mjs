// Checks on sketches the document solves, shared by forge-commands.mjs and private-models.mjs
// (not a test file of its own: run.mjs skips it).
//
//   sameBranch: a large change of parameters in one commit lands the sketches where small
//   steps do (no jump to another solution).
//   census: a document's sketches upgraded (`upgrade_sketches`) evaluate, draw as plain curves
//   of their read-back shapes do, and leave every body as it was.
import { Model } from "../forge-model.js";
import { command, pageItems, sketchesToUpgrade } from "../forge-commands.js";

const K = "cadaclysm_blacksmith_";
const IDENTITY = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);

/// Document `doc`'s statuses, fully evaluated: node id -> state.
export function statesOf(kernel, doc) {
    return new Map(JSON.parse(kernel[K + "document_evaluate"](doc, false)).map((x) => [x.id, x.state]));
}

/// Node `id`'s drawing as f32 (fully evaluated first by the caller).
export function drawingOf(kernel, doc, id) {
    return Array.from(Float32Array.from(kernel[K + "document_result_beziers"](doc, id, IDENTITY)));
}

/// Every body of `doc`: node id -> { kind, faces, edges, volume, area, bounds }.
export function bodiesOf(kernel, doc) {
    const states = statesOf(kernel, doc);
    const out = new Map();
    for (const [id, state] of states) {
        if (state !== "ok") continue;
        const kind = kernel[K + "document_result_kind"](doc, id);
        if (kind !== "solid" && kind !== "sheet") continue;
        const s = kernel[K + "document_result_solid"](doc, id);
        try {
            const m = kernel[K + "mass_properties"](s, 1e-9);
            out.set(id, { kind, faces: kernel[K + "face_count"](s), edges: kernel[K + "edge_count"](s), volume: m[0] ? m[6] : 0, area: m[4], bounds: Array.from(kernel[K + "bounds64"](s, 0.01)) });
        } finally {
            kernel[K + "solid_free"](s);
        }
    }
    return out;
}

/// Where two body lists differ (counts exact, figures within 1e-9 relative): words, or none.
export function bodiesDiffer(a, b) {
    const out = [];
    if (JSON.stringify([...a.keys()]) !== JSON.stringify([...b.keys()])) out.push(`bodies ${[...a.keys()]} vs ${[...b.keys()]}`);
    for (const [id, x] of a) {
        const y = b.get(id);
        if (!y) continue;
        const nx = [x.volume, x.area, ...x.bounds], ny = [y.volume, y.area, ...y.bounds];
        if (x.kind !== y.kind || x.faces !== y.faces || x.edges !== y.edges || nx.some((v, i) => Math.abs(v - ny[i]) > 1e-9 * Math.max(1, Math.abs(v)))) out.push(`${id}: ${JSON.stringify(x)} vs ${JSON.stringify(y)}`);
    }
    return out;
}

/// The sketches of `model` with records: ids.
export function sketchesWithRecords(model) {
    return model.items().filter((it) => it.of === undefined && model.node(`i${it.id}`)?.kind === "sketch" && Array.isArray(model.node(`i${it.id}`).forge_constraints) && model.node(`i${it.id}`).forge_constraints.length).map((it) => it.id);
}

/// The curves on sketch `s` as the page reads them (`pageItems`: the read-back shapes).
function curvesOn(model, s) {
    return pageItems(model).filter((c) => c.plane === s && c.kind !== "sketch" && c.shape !== undefined);
}

/// The numbers of a shape, in key order (nested lists flattened).
function numbersOf(v) {
    if (typeof v === "number") return [v];
    if (Array.isArray(v)) return v.flatMap(numbersOf);
    if (v && typeof v === "object") return Object.keys(v).sort().flatMap((k) => numbersOf(v[k]));
    return [];
}

/// A sketch's extent: the largest number its curves' shapes hold, at least 1.
function extentOf(curves) {
    return Math.max(1, ...curves.flatMap((c) => numbersOf(c.shape).map(Math.abs)));
}

/// One commit of `target` (parameter -> number) on a copy of `doc`, against `steps` commits in
/// even steps from the document's values on another copy: each sketch with records reads the
/// same shapes on both, within 1e-6 of its extent, and every node of the jump evaluates `ok`.
/// `{ failures, jump }`: words for what differs, and the jump's copy (its document and model,
/// freed by `free()`).
export function sameBranch(kernel, doc, target, steps = 10) {
    const text = kernel[K + "document_save"](doc);
    const open = () => {
        const d = kernel[K + "document_load"](text);
        return { doc: d, model: new Model(kernel, d) };
    };
    const run = (t, cmd) => {
        kernel[K + "document_evaluate"](t.doc, false);
        return command(kernel, t.model, t.doc, cmd);
    };
    const jump = open(), walk = open();
    const failures = [];
    try {
        const from = JSON.parse(kernel[K + "document_params"](doc));
        run(jump, { op: "params", set: target });
        for (let k = 1; k <= steps; k++) {
            run(walk, { op: "params", set: Object.fromEntries(Object.entries(target).map(([name, v]) => [name, k === steps ? v : from[name] + (v - from[name]) * k / steps])) });
        }
        const states = statesOf(kernel, jump.doc);
        for (const [id, state] of states) if (state !== "ok") failures.push(`${id} is ${state} after the jump`);
        for (const s of sketchesWithRecords(jump.model)) {
            const a = curvesOn(jump.model, s), b = curvesOn(walk.model, s);
            const tol = 1e-6 * extentOf(a);
            for (const c of a) {
                const o = b.find((x) => x.id === c.id);
                const na = numbersOf(c.shape), nb = o ? numbersOf(o.shape) : [];
                if (!o || na.length !== nb.length || na.some((v, i) => Math.abs(v - nb[i]) > tol)) failures.push(`#${c.id} on Sketch #${s}: ${JSON.stringify(c.shape)} after the jump, ${JSON.stringify(o?.shape)} after ${steps} steps`);
            }
        }
    } catch (e) {
        failures.push(String(e?.message ?? e));
    } finally {
        kernel[K + "document_free"](walk.doc);
    }
    return { failures, jump: { ...jump, free: () => kernel[K + "document_free"](jump.doc) } };
}

/// The census of one document (its text): opened, upgraded, every sketch with records
/// evaluates `ok`, every switched curve draws as a plain curve of its read-back shape does (as
/// f32, the plain one added beside it on a copy), and every body is as before the upgrade.
/// `{ sketches, curves, failures }`.
export function census(kernel, text) {
    const doc = kernel[K + "document_load"](text);
    const failures = [];
    let sketches = 0, curves = 0;
    try {
        const model = new Model(kernel, doc);
        const before = bodiesOf(kernel, doc);
        if (sketchesToUpgrade(model).length) {
            kernel[K + "document_evaluate"](doc, false);
            command(kernel, model, doc, { op: "upgrade_sketches" });
        }
        failures.push(...bodiesDiffer(before, bodiesOf(kernel, doc)));
        const states = statesOf(kernel, doc);
        const switched = [];
        for (const s of sketchesWithRecords(model)) {
            sketches++;
            if (states.get(`i${s}`) !== "ok") failures.push(`Sketch #${s} is ${states.get(`i${s}`)}`);
            for (const c of curvesOn(model, s)) if (String(model.node(`i${c.id}`)?.kind).startsWith("curve.from_sketch")) switched.push(c);
        }
        if (switched.length) {
            // the plain curves on a copy: each added on its sketch, nothing naming it
            const copy = kernel[K + "document_load"](kernel[K + "document_save"](doc));
            try {
                const m = new Model(kernel, copy);
                let next = Math.max(0, ...m.items().map((it) => it.id)) + 1;
                const plain = new Map();
                for (const c of switched) {
                    kernel[K + "document_evaluate"](copy, false);
                    command(kernel, m, copy, { op: "add", id: next, kind: c.kind, plane: c.plane, shape: c.shape });
                    plain.set(c.id, next++);
                }
                const copyStates = statesOf(kernel, copy);
                for (const c of switched) {
                    curves++;
                    const id = `i${c.id}`, p = `i${plain.get(c.id)}`;
                    if (String(m.node(p)?.kind).startsWith("curve.from_sketch")) failures.push(`${p} is not plain`);
                    if (states.get(id) !== "ok" || copyStates.get(p) !== "ok") { failures.push(`${id} ${states.get(id)}, its plain copy ${copyStates.get(p)}`); continue; }
                    if (JSON.stringify(drawingOf(kernel, doc, id)) !== JSON.stringify(drawingOf(kernel, copy, p))) failures.push(`${id} (${c.kind}) draws otherwise than a plain ${c.kind} of ${JSON.stringify(c.shape)}`);
                }
            } finally {
                kernel[K + "document_free"](copy);
            }
        }
    } catch (e) {
        failures.push(String(e?.message ?? e));
    } finally {
        kernel[K + "document_free"](doc);
    }
    return { sketches, curves, failures };
}
