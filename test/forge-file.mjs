// The document as a file (forge-file.js), over whichever kernel package is in ./pkg: text on
// 0.17.1, and compressed for a large document on a kernel that writes it. The compressed cases
// run only on such a kernel, and say so.
import assert from "node:assert";
import { gzipSync } from "node:zlib";
import { loadWasm } from "./package.mjs";
import { Model, openDocument } from "../forge-model.js";
import { command } from "../forge-commands.js";
import { convert, mostText, sizeWords, MOST_TEXT, MOST_TEXT_GZIP } from "../forge-cad.js";
import { partOf, deriveId, linkRows } from "../forge-links.js";
import { reserveForOp, reserveForLoad } from "../forge-memory.js";
import { fileOf as cadFile } from "./cad-files.mjs";
import { LARGE_DOCUMENT, hasGzip, willGzip, isGzip, charsOf, fileOf, readFile, highestId, nameFor } from "../forge-file.js";

const wasm = await loadWasm(), K = "cadaclysm_blacksmith_";
const k = (name, ...args) => wasm[K + name](...args);
const doc = k("document_new", "mm"), model = new Model(wasm, doc);
const run = (cmd) => { k("document_evaluate", doc, false); return command(wasm, model, doc, cmd); };
const apply = (op) => model.refresh(k("document_apply", doc, JSON.stringify(op), undefined), op);

// ---- small: text, on every kernel
apply({ op: "add", node: { id: "i12", kind: "value", value: 1 } });
apply({ op: "add", node: { id: "i40_src", kind: "value", value: 2 } });
model.refresh(k("document_undo", doc));
const text = k("document_save", doc);
assert.equal(fileOf(wasm, doc, 0), text);
assert.equal(fileOf(wasm, doc, LARGE_DOCUMENT - 1), text);
assert.equal(await highestId(text), 40, "an undone commit's id counts");
assert.equal(await highestId("{}"), 0);

// ---- a file read: by what it holds, not its name
const small = gzipSync(Buffer.from(text));
assert.equal(await readFile(new Blob([text])), text);
assert.deepStrictEqual([isGzip(await readFile(new Blob([small]))), isGzip(text), isGzip(new Uint8Array(0))], [true, false, false]);
assert.equal(await highestId(new Uint8Array(small)), 40);
{
    // A piece ends at a multiple of 16 KB: an id across each is found whole, and one near the end.
    for (let k = 1; k <= 8; k++) assert.equal(await highestId(new Uint8Array(gzipSync(Buffer.from(`${" ".repeat(16384 * k - 4)}"i777777_moved"${" ".repeat(50000)}`)))), 777777, `at ${16384 * k}`);
    const long = Array.from({ length: 200000 }, (_, n) => `"i${n}_moved"`).join(",");
    assert.equal(await highestId(new Uint8Array(gzipSync(Buffer.from(long)))), 199999);
}
assert.deepStrictEqual([charsOf("abc"), charsOf(new Uint8Array([0x1f, 0x8b, 0, 0]))], [3, 20]);
assert.deepStrictEqual([nameFor(false, "a.json"), nameFor(true, "a.json"), nameFor(true, "a.json.gz"), nameFor(false, "a.json.gz"), nameFor(true, "a")], ["a.json", "a.json.gz", "a.json.gz", "a.json", "a.json.gz"]);

// ---- a CAD part says what file it is of on its own node, and an update says the new one
const plate = (x) => cadFile(wasm, "step", [{ size: [x, 3, 0.5], name: "Plate" }]);
const made = convert(wasm, plate(4), { name: "p.step" });
const bodies = made.info.bodies.map((b) => ({ key: b.key, name: b.label }));
run({ op: "part", name: "p", path: "p.step", text: made.text, cad: true, info: made.info, bodies });
assert.deepStrictEqual(partOf(model, "p").cad, JSON.parse(JSON.stringify(made.info)));
const next = convert(wasm, plate(5), { name: "p.step", was: made.info });
const keys = { p: next.info.bodies.map((b) => b.key) };
run({ op: "part_update", parts: { p: next.text }, bodies: keys, infos: { p: next.info } });
assert.deepStrictEqual(partOf(model, "p").cad, JSON.parse(JSON.stringify(next.info)));
assert.equal(model.node(deriveId("p")).meta.forge.kind, "part");
model.refresh(k("document_undo", doc));
assert.deepStrictEqual(partOf(model, "p").cad.bodies[0].box, JSON.parse(JSON.stringify(made.info.bodies[0].box)), "undone with its copy");
run({ op: "part_update", parts: { p: next.text }, bodies: keys });
assert.equal(partOf(model, "p").cad, null, "a copy it was not told of: nothing, never the old one's");

// ---- a command after a part asks who reads its bodies only where something copies from them
{
    let asked = 0;
    const seen = new Proxy(wasm, { get: (t, name) => (name === `${K}document_readers` ? (...a) => { asked++; return t[name](...a); } : t[name]) });
    const d2 = k("document_new", "mm"), m2 = new Model(seen, d2);
    const go = (cmd) => { k("document_evaluate", d2, false); return command(seen, m2, d2, cmd); };
    go({ op: "part", name: "p", path: "p.step", text: made.text, cad: true, info: made.info, bodies });
    go({ op: "primitive", id: 50, kind: "box", plane: "top", dims: [3, 3, 3] });
    assert.equal(asked, 0);
    assert.equal(m2.items().filter((it) => it.of === undefined).length, 2, "the part's body has its own item, and the box");
    k("document_free", d2);
}

// ---- large: compressed where the kernel can
assert.equal(willGzip(wasm, LARGE_DOCUMENT), hasGzip(wasm));
assert.equal(mostText(wasm), hasGzip(wasm) ? MOST_TEXT_GZIP : MOST_TEXT);
assert.match(sizeWords(400e6, wasm), hasGzip(wasm) ? /about 80 MB.*about 28 s.*about 2\.2 GB/ : /about 800 MB.*about 48 s.*about 12\.8 GB/);
if (hasGzip(wasm)) {
    const file = fileOf(wasm, doc, LARGE_DOCUMENT);
    assert.ok(isGzip(file));
    const again = openDocument(wasm, file);
    assert.equal(k("document_save", again), k("document_save", doc), "the whole document, its history too");
    assert.deepStrictEqual(linkRows(wasm, again).map((r) => r.path), ["p.step"]);
    assert.equal(await highestId(file), 40);
    k("document_free", again);
    assert.throws(() => openDocument(wasm, new Uint8Array(gzipSync(Buffer.from("{}")))), /document|format/);
    assert.deepStrictEqual([reserveForOp(wasm, 1e8), reserveForLoad(wasm, 1e8)], [false, false], "it grows its own memory");
} else {
    assert.equal(fileOf(wasm, doc, 1e9), k("document_save", doc));
    assert.throws(() => openDocument(wasm, new Uint8Array(small)), /too old to open it/);
}
k("document_free", doc);
console.log(`forge-file: ok (${hasGzip(wasm) ? "compressed files too" : "this kernel writes text only"})`);
