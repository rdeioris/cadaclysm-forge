// CAD files as linked parts (forge-cad.js): the file kinds; a file's unit read off its header,
// held against the kernel's own conversion to metres; a conversion's bodies, names, colours,
// solids told from surfaces; an inch file at its true size in the mm document; meshes, files
// without bodies and files too large refused in words; the part inserted, cut, exported,
// updated with its bodies' keys kept, undone, removed, saved and opened; nested in a part file.
// Every file is made here with the kernel. Files of your own can be held against the kernel's
// units too: FORGE_CAD_FILES="a.stp;b.sat" node test/forge-cad.mjs
//
// Run: node test/forge-cad.mjs   (after npm run setup)
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { createHash } from "node:crypto";
import { loadWasm } from "./package.mjs";
import { fileOf as write, METRE, MM, INCH } from "./cad-files.mjs";
import { Model, openDocument } from "../forge-model.js";
import { command, pageItems } from "../forge-commands.js";
import { hasLinks, hasCad, linkRows, rowKey, partOf, cadCopies, deepUpdate, bodyId, deriveId, components, partInfo } from "../forge-links.js";
import { cadFormat, meshFormat, declaredUnit, unitOf, sha256, sha256Slow, convert, matchKeys, sizeWords, cadOf, LARGE, Raw, bodiesOnly, opText, opOutline } from "../forge-cad.js";
import { reserve, reserveForOp } from "../forge-memory.js";

const wasm = await loadWasm();
const K = "cadaclysm_blacksmith_";
const k = (name, ...args) => wasm[K + name](...args);
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} != ${b}`);
const enc = (s) => new TextEncoder().encode(s);
if (!hasCad(wasm)) {
    console.log("skip: this package reads no CAD files");
    process.exit(0);
}

const fileOf = (...a) => write(wasm, ...a);
const digestOf = (bytes) => createHash("sha256").update(bytes).digest("hex");
const convertOf = (bytes, name, was) => convert(wasm, bytes, { name, sha256: digestOf(bytes), was });

function over(doc) {
    const model = new Model(wasm, doc);
    const run = (cmd) => { k("document_evaluate", doc, false); return command(wasm, model, doc, cmd); };
    const status = (id) => JSON.parse(k("document_evaluate", doc, false)).find((s) => s.id === id);
    const solid = (id) => { const st = status(id); assert.ok(st && !st.error, `${id}: ${JSON.stringify(st)}`); return k("document_result_solid", doc, id); };
    const mass = (id) => { const s = solid(id); try { return k("mass_properties", s, 0); } finally { k("solid_free", s); } };
    return { doc, model, run, status, solid, volume: (id) => mass(id)[6], item: (node) => model.items().find((it) => it.node === node || model.node(`i${it.id}`)?.meta?.forge?.node === node) };
}
const insertOf = (t, name, path, made, keys = null) => t.run({
    op: "part", name, path, text: made.text, cad: true,
    bodies: made.info.bodies.filter((b) => !keys || keys.includes(b.key)).map((b) => ({ key: b.key, name: b.label, colour: b.colour })),
});
const updateOf = (t, parts) => t.run({
    op: "part_update", parts: Object.fromEntries(Object.entries(parts).map(([n, m]) => [n, m.text])),
    bodies: Object.fromEntries(Object.entries(parts).map(([n, m]) => [n, m.info.bodies.map((b) => b.key)])),
});

// ---- the kinds of file
assert.deepStrictEqual(["a.STEP", "b.stp", "c.iges", "d.IGS", "e.sat", "f.3dm", "g.x_t", "h.X_B", "i.brep"].map(cadFormat), ["step", "step", "iges", "iges", "sat", "3dm", "parasolid", "parasolid", "brep"]);
assert.deepStrictEqual(["a.json", "a.stl", "step", "constructor", "x.constructor", undefined].map(cadFormat), [undefined, undefined, undefined, undefined, undefined, undefined]);
assert.equal(meshFormat("a.STL"), "stl");
assert.equal(meshFormat("a.step"), undefined);

// ---- the digest where the browser has none
for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255);
    assert.equal(Buffer.from(sha256Slow(bytes)).toString("hex"), digestOf(bytes), `${n} bytes`);
    assert.equal(await sha256(bytes), digestOf(bytes));
}

// ---- units: the header read as the kernel reads it (its metres over the file's numbers)
function kernelUnit(bytes, ext) {
    const plain = wasm.open(bytes, ext), metres = wasm.open(bytes, ext, null, "blender");
    try { const a = plain.bounds(), b = metres.bounds(); return (b[3] - b[0]) / (a[3] - a[0]); } finally { plain.free(); metres.free(); }
}
const plate = [{ size: [40, 30, 5], name: "Plate" }];
for (const ext of ["step", "sat", "3dm"]) for (const [unit, metres] of [[METRE, 1], [MM, 0.001], [INCH, 0.0254]]) {
    const bytes = fileOf(ext, plate, unit);
    near(declaredUnit(bytes, `a.${ext}`), metres);
    near(kernelUnit(bytes, ext), metres);
}
{
    const text = new TextDecoder().decode(fileOf("step", plate));
    for (const [prefix, metres] of [[".CENTI.", 0.01], [".MICRO.", 1e-6], ["$", 1]]) {
        const bytes = enc(text.replace(/\.MILLI\.(\s*,\s*\.METRE\.)/g, (_, rest) => prefix + rest));
        near(declaredUnit(bytes, "a.step"), metres);
        near(kernelUnit(bytes, "step"), metres);
    }
    assert.equal(declaredUnit(enc("ISO-10303-21;"), "a.step"), null);
}
// No IGES or Parasolid is written here: their headers alone.
const iges = (unit) => enc(`${"a file".padEnd(72)}S      1\n${`1H,,1H;,4Hpart,8Hpart.igs,2Hme,,32,38,6,308,15,4Hpart,1.0,${unit},1,`.slice(0, 72).padEnd(72)}G      1\n${"0.01,15H20200101.000000;".padEnd(72)}G      2\n`);
for (const [unit, metres] of [["1,2HIN", 0.0254], ["2,2HMM", 0.001], ["1,", 0.0254], ["10,2HCM", 0.01], ["3,2HMM", 0.001], ["6,", 1]]) near(declaredUnit(iges(unit), "a.igs"), metres);
assert.equal(declaredUnit(enc(""), "a.x_t"), 1);
assert.equal(declaredUnit(fileOf("brep", plate), "a.brep"), null);
assert.deepStrictEqual([unitOf(0.0254).units, unitOf(0.001).scale, unitOf(2.54e-5).units], ["in", 1, "mm"]);
near(unitOf(2.54e-5).scale, 0.0254);

// Files of one's own.
for (const f of (process.env.FORGE_CAD_FILES ?? "").split(";").filter(Boolean)) {
    const bytes = new Uint8Array(readFileSync(f)), at = Date.now();
    const said = declaredUnit(bytes, f);
    const made = convertOf(bytes, basename(f));
    const took = Date.now() - at;
    const real = kernelUnit(bytes, f.split(".").pop().toLowerCase());
    console.log(`${basename(f)}: ${made.info.bodies.length} bodies (${made.info.bodies.filter((b) => b.sheet).length} open), ${made.info.units}${said === null ? " (none named)" : ""}, ${(made.text.length / 1e6).toFixed(1)} MB in ${(took / 1000).toFixed(1)} s`);
    if (said !== null) near(said, real, 1e-5);
    const t = over(k("document_new", "mm"));
    insertOf(t, "own", basename(f), made);
    const bad = JSON.parse(k("document_evaluate", t.doc, false)).filter((s) => s.error);
    assert.deepStrictEqual(bad, [], f);
    k("document_free", t.doc);
}

// ---- a conversion: the bodies, their names and colours, a part document with no parameters
const three = [{ size: [40, 30, 5], name: "Plate", colour: [1, 0, 0] }, { r: 4, at: [60, 0, 0], name: "Ball" }, { size: [2, 2, 20], at: [0, 50, 0], name: "Ball" }];
const v1 = fileOf("step", three);
const m1 = convertOf(v1, "bracket.step");
assert.deepStrictEqual(m1.info.bodies.map((b) => [b.key, b.label, b.sheet, b.colour]), [["Plate", "Plate", false, "#ff0000"], ["Ball", "Ball 1", false, undefined], ["Ball_2", "Ball 2", false, undefined]]);
assert.equal(m1.info.sha256, digestOf(v1));
assert.equal(m1.info.units, "millimetres");
{
    const info = partInfo(wasm, m1.text);
    assert.deepStrictEqual(info.bodies.map((b) => [b.key, b.ok]), [["Plate", true], ["Ball", true], ["Ball_2", true]]);
    assert.deepStrictEqual([info.params, info.configurations], [{}, []]);
    assert.deepStrictEqual(cadOf(JSON.parse(m1.text)), JSON.parse(JSON.stringify(m1.info)));
    assert.equal(cadOf({ nodes: [] }), null);
    const stages = [];
    convert(wasm, v1, { name: "bracket.step", report: (s, i, n) => stages.push(`${s} ${i}/${n}`) });
    assert.deepStrictEqual(stages, ["open 0/1", "bodies 0/3", "bodies 1/3", "bodies 2/3", "write 0/1"]);
}

// ---- the insert is a step holding the bodies alone, not a document with a history of its own
{
    const raw = bodiesOnly(m1.text), whole = JSON.parse(m1.text);
    assert.deepStrictEqual(JSON.parse(raw.text), { units: whole.units, params: {}, nodes: whole.nodes });
    assert.equal(bodiesOnly('{"format":"cadaclysm-blacksmith","version":7}'), null);
    const op = { op: "batch", ops: [{ op: "component", name: "a", document: new Raw('{"x":-0.0,"s":"$& \\" raw"}') }, { op: "component", name: "b", document: new Raw("[1]") }], message: 'say "raw"' };
    assert.equal(opText(op), '{"op":"batch","ops":[{"op":"component","name":"a","document":{"x":-0.0,"s":"$& \\" raw"}},{"op":"component","name":"b","document":[1]}],"message":"say \\"raw\\""}');
    assert.deepStrictEqual(JSON.parse(opOutline(op)).ops.map((o) => o.document), [null, null]);
    assert.equal(opOutline({ op: "batch", ops: [] }), undefined);
    const one = over(k("document_new", "mm")), two = k("document_new", "mm");
    const out = insertOf(one, "bracket", "bracket.step", m1);
    assert.ok(!/"commits"|"format":"cadaclysm/.test(out.text) && out.text.includes('"document":{"units":"mm"'), out.text.slice(0, 200));
    // The part is the one the file itself makes.
    k("document_apply", two, JSON.stringify({ op: "component", name: "bracket", document: m1.text }), undefined);
    const hash = (d) => JSON.parse(k("document_save", d)).components.bracket.hash;
    assert.equal(hash(one.doc), hash(two));
    // An update is the same: the new version's bodies alone.
    const next = convertOf(fileOf("step", [{ ...three[0], size: [41, 30, 5] }]), "bracket.step", m1.info);
    const up = one.run({ op: "part_update", parts: { bracket: next.text }, bodies: { bracket: next.info.bodies.map((b) => b.key) } });
    assert.ok(!/"commits"|"format":"cadaclysm/.test(up.text) && up.text.includes('"document":{"units":"mm"'), up.text.slice(0, 200));
    for (const d of [one.doc, two]) k("document_free", d);
}

// ---- true size: every format, inch and metre files in the mm document
for (const ext of ["step", "sat", "3dm"]) for (const [unit, mm] of [[MM, 1], [INCH, 25.4], [METRE, 1000]]) {
    const made = convertOf(fileOf(ext, [{ size: [4, 3, 0.5], name: "Plate" }], unit), `p.${ext}`);
    assert.ok(made.info.declared);
    const t = over(k("document_new", "mm"));
    insertOf(t, "p", `p.${ext}`, made);
    const [b] = made.info.bodies;
    near(t.volume(bodyId("p", b.key)), 6 * mm ** 3);
    near(b.box[3] - b.box[0], 4 * mm);
    k("document_free", t.doc);
}
{
    // A unit no document counts in is scaled; a .brep names none and is read as mm.
    const mil = enc(new TextDecoder().decode(fileOf("step", [{ size: [4000, 3000, 500] }])).replace(/\.MILLI\.(\s*,\s*\.METRE\.)/g, ".MICRO.$1"));
    for (const [bytes, name, volume, declared] of [[mil, "p.stp", 6, true], [fileOf("brep", [{ size: [4, 3, 0.5] }]), "p.brep", 6, false]]) {
        const made = convertOf(bytes, name);
        assert.equal(made.info.declared, declared);
        const t = over(k("document_new", "mm"));
        insertOf(t, "p", name, made);
        near(t.volume(bodyId("p", made.info.bodies[0].key)), volume);
        k("document_free", t.doc);
    }
}

// ---- refused, in words
assert.throws(() => convertOf(enc("solid x\nendsolid x\n"), "a.stl"), /a \.stl file is a mesh/);
assert.throws(() => convertOf(enc("x"), "a.txt"), /not a CAD file the forge reads/);
// The kernel's own file with everything after its header left out, for one compound of nothing.
const head = new TextDecoder().decode(fileOf("brep", plate)).split("\n").slice(0, 3).join("\n");
const bare = `${head}\nLocations 0\nCurve2ds 0\nCurves 0\nPolygon3D 0\nPolygonOnTriangulations 0\nSurfaces 0\nTriangulations 0\n\nTShapes 1\nCo\n\n1100000\n*\n\n+1 0\n`;
assert.throws(() => convertOf(enc(bare), "empty.brep"), /the file holds no solid bodies/);
assert.throws(() => convertOf(enc("not a step file"), "a.step"));

// ---- how large
assert.equal(sizeWords(LARGE - 1), null);
assert.match(sizeWords(30e6), /grows by about 60 MB.*about 4 s/);
assert.equal(reserveForOp(wasm, 1000), false, "a small op asks for no room");
{
    // The room is asked for in one piece that the kernel refuses (and so gives back), capped.
    const sizes = [], kernel = { loadFont: (b) => { sizes.push(b.length); throw new Error("refused"); } };
    assert.equal(reserveForOp(kernel, 2 * 1048576), true);
    assert.equal(reserve(kernel, 4000 * 1048576), true);
    assert.deepStrictEqual(sizes, [16 * 1048576, 900 * 1048576]);
    assert.throws(() => wasm.loadFont(new Uint8Array(1048576)));
    assert.equal(reserve(wasm, 64 * 1048576), true);
}

// ---- insert: linked, held bodies, the file's names and colours
const t = over(k("document_new", "mm"));
const out = insertOf(t, "bracket", "cad/bracket.step", m1);
assert.deepStrictEqual([out.changed.components, out.changed.links], [["bracket"], ["bracket"]]);
assert.deepStrictEqual(linkRows(wasm, t.doc).map((r) => [r.name, r.path]), [["bracket", "cad/bracket.step"]]);
assert.deepStrictEqual(t.model.items().map((it) => [it.kind, it.name]), [["held", "bracket Plate"], ["held", "bracket Ball 1"], ["held", "bracket Ball 2"]]);
assert.equal(pageItems(t.model)[0].look?.colour ?? t.model.node(bodyId("bracket", "Plate")).meta.colour, "#ff0000");
near(t.volume(bodyId("bracket", "Plate")), 6000);
assert.equal([...cadCopies(wasm, t.doc)].map(([key, c]) => `${key} ${c.sha256}`).join(), `bracket ${digestOf(v1)}`);

// They are bodies: cut, joined, filleted, moved, written to STEP.
const id = (node) => t.item(node).id;
t.run({ op: "primitive", id: 50, kind: "box", plane: "top", dims: [10, 10, 40] });
const boxNode = "i50";
const boxVolume = t.volume(boxNode);
t.run({ op: "cut", id: 51, parts: [id(bodyId("bracket", "Plate")), 50] });
const cut1 = t.volume("i51");
assert.ok(cut1 > 0 && cut1 < 6000 - 1, `cut ${cut1}`);
t.run({ op: "primitive", id: 52, kind: "box", plane: "top", dims: [1, 1, 60] });
t.run({ op: "join", id: 53, parts: [51, 52] });
assert.ok(t.volume("i53") > cut1);
t.run({ op: "fillet", id: 54, source: id(bodyId("bracket", "Ball_2")), radius: 0.25, style: "round" });
t.run({ op: "set", id: 54, edges: [0] });
assert.ok(t.volume("i54") < 80 - 1e-3, `fillet ${t.volume("i54")}`);
{
    const moved = id(bodyId("bracket", "Ball")), at = () => { const s = t.solid(`i${moved}`); try { return k("bounds", s)[0]; } finally { k("solid_free", s); } };
    const from = at();
    t.run({ op: "move", ids: [moved], pivot: [0, 0, 0], by: [7, 0, 0], turn: [0, 0, 0] });
    near(at(), from + 7);
}
{
    const s = t.solid("i53");
    assert.match(k("step", new Uint32Array([s]), undefined, MM), /MANIFOLD_SOLID_BREP/);
    k("solid_free", s);
}

// ---- update: bodies keep their keys through a new version of the file
const v2list = [
    { size: [2, 2, 20], at: [0, 50, 0], name: "Ball" },                       // the order changed
    { size: [40, 30, 9], name: "Plate", colour: [1, 0, 0] },                  // thicker
    { r: 4, at: [60, 0, 0], name: "Ball" },
    { size: [1, 1, 1], at: [90, 0, 0], name: "New one" },
];
const v2 = fileOf("step", v2list);
const m2 = convertOf(v2, "bracket.step", m1.info);
assert.deepStrictEqual(m2.info.bodies.map((b) => [b.key, b.label]), [["Ball_2", "Ball 1"], ["Plate", "Plate"], ["Ball", "Ball 2"], ["New_one", "New one"]]);
const revision = k("document_revision", t.doc);
updateOf(t, { bracket: m2 });
assert.equal(k("document_revision", t.doc), revision + 1, "one commit");
near(t.volume(bodyId("bracket", "Plate")), 40 * 30 * 9);
near(t.volume(bodyId("bracket", "Ball_2")), 80);
assert.ok(t.volume("i51") > cut1 + 1, "the cut follows the new plate");
assert.equal(cadCopies(wasm, t.doc).get("bracket").sha256, digestOf(v2));
t.model.refresh(k("document_undo", t.doc));
near(t.volume("i51"), cut1);
assert.equal(cadCopies(wasm, t.doc).get("bracket").sha256, digestOf(v1));
t.model.refresh(k("document_redo", t.doc));
near(t.volume(bodyId("bracket", "Plate")), 40 * 30 * 9);

// A body gone from the file fails alone, its key is not given to another, and it comes back.
const m3 = convertOf(fileOf("step", [{ size: [40, 30, 9], name: "Plate" }, { r: 1, at: [0, -70, 0], name: "Other" }]), "bracket.step", m2.info);
assert.deepStrictEqual(m3.info.bodies.map((b) => b.key), ["Plate", "Other"]);
assert.deepStrictEqual(m3.info.retired, ["Ball", "Ball_2", "New_one"]);
updateOf(t, { bracket: m3 });
near(t.volume(bodyId("bracket", "Plate")), 40 * 30 * 9);
assert.match(t.status(bodyId("bracket", "Ball")).error ?? "", /no field `Ball`/);
assert.ok(!t.status(deriveId("bracket")).error, "the others stand");
{
    const m4 = convertOf(fileOf("step", [{ size: [3, 3, 3], at: [0, 200, 0], name: "Ball" }]), "bracket.step", m3.info);
    assert.equal(m4.info.bodies[0].key, "Ball_3", "a gone body's key is never another's");
    updateOf(t, { bracket: { text: m1.text, info: m1.info } });
    near(t.volume(bodyId("bracket", "Ball")), 4 / 3 * Math.PI * 64);
}

// Bodies without names are matched by what and where they are.
{
    const body = (o) => ({ name: "", sheet: false, faces: 6, hash: "x", box: [0, 0, 0, 1, 1, 1], ...o });
    const was = [body({ hash: "a" }), body({ hash: "b", box: [10, 0, 0, 11, 1, 1] })];
    matchKeys(was, null);
    assert.deepStrictEqual(was.map((b) => b.key), ["body_1", "body_2"]);
    const now = [body({ hash: "c", box: [10, 0, 0, 11.5, 1, 1] }), body({ hash: "a" }), body({ hash: "d", box: [50, 0, 0, 51, 1, 1] })];
    matchKeys(now, { bodies: was, retired: [] });
    assert.deepStrictEqual(now.map((b) => b.key), ["body_2", "body_1", "body_3"]);
}

// The same bytes read by another kernel, its bodies written a little differently: the link's
// file has not changed, whatever its conversion would be.
{
    const other = { ...m1, text: m1.text.replace(/"version":7/, '"version":7 ') };
    assert.notEqual(other.text, m1.text);
    assert.equal(cadCopies(wasm, t.doc).get("bracket").sha256, digestOf(v1));
    const again = convertOf(v1, "bracket.step", m1.info);
    assert.deepStrictEqual(again.info.bodies.map((b) => b.key), m1.info.bodies.map((b) => b.key));
}

// ---- edit, relink, break, remove
t.run({ op: "part_edit", name: "bracket", bodies: [{ key: "Plate", name: "Plate" }, { key: "Ball_2", name: "Ball 2", colour: "#00ff00" }] });
assert.deepStrictEqual(partOf(t.model, "bracket").bodies, ["Plate", "Ball_2"]);
t.run({ op: "relink", name: "bracket", path: "other/bracket.stp", auto: true });
assert.deepStrictEqual(linkRows(wasm, t.doc).map((r) => [r.path, r.auto_update]), [["other/bracket.stp", true]]);

// ---- saved and opened: the part, its copy and its bodies are there
{
    const again = over(openDocument(wasm, k("document_save", t.doc)));
    near(again.volume(bodyId("bracket", "Plate")), 6000);
    assert.equal(cadCopies(wasm, again.doc).get("bracket").sha256, digestOf(v1));
    k("document_free", again.doc);
}
t.run({ op: "unlink", name: "bracket" });
assert.deepStrictEqual(linkRows(wasm, t.doc), []);
near(t.volume(bodyId("bracket", "Plate")), 6000);
{
    const r = over(k("document_new", "mm"));
    insertOf(r, "bracket", "bracket.step", m1, ["Ball"]);
    assert.deepStrictEqual(r.model.items().map((it) => it.name), ["bracket Ball 1"]);
    r.run({ op: "part_remove", name: "bracket" });
    assert.deepStrictEqual([r.model.items(), components(wasm, r.doc)], [[], []]);
    r.model.refresh(k("document_undo", r.doc));
    assert.equal(r.model.items().length, 1);
    k("document_free", r.doc);
}

// ---- nested: a part file that holds a CAD part of its own, updated deep
{
    const inner = over(k("document_new", "mm"));
    insertOf(inner, "bracket", "bracket.step", m1, ["Plate"]);
    k("document_apply", inner.doc, JSON.stringify({ op: "add", node: { id: "b1", kind: "part.body", body: "plate", solids: [bodyId("bracket", "Plate")] } }), undefined);
    const host = k("document_save", inner.doc);
    k("document_free", inner.doc);
    const n = over(k("document_new", "mm"));
    n.run({ op: "part", name: "host", path: "sub/host.json", text: host, bodies: ["plate"] });
    near(n.volume(bodyId("host", "plate")), 6000);
    const row = linkRows(wasm, n.doc).find((r) => rowKey(r) === "host/bracket");
    assert.ok(row, "the CAD part inside is listed");
    assert.equal(cadCopies(wasm, n.doc).get("host/bracket").sha256, digestOf(v1));
    const job = deepUpdate(wasm, n.doc, [{ sources: { "sub/bracket.step": m2.text } }]);
    assert.deepStrictEqual(Object.keys(job.parts), ["host"]);
    n.run({ op: "part_update", parts: job.parts });
    near(n.volume(bodyId("host", "plate")), 40 * 30 * 9);
    assert.equal(cadCopies(wasm, n.doc).get("host/bracket").sha256, digestOf(v2));
    k("document_free", n.doc);
}
console.log("forge-cad: ok");
