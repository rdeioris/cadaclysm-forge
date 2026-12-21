// The page's expression text (forge-exprs.js): what a typed field holds, the parameter
// references in an expression, a rename (byte for byte the kernel's `param_rename`), the
// names a parameter cannot take, the values of texts on a document (`document_eval`), and
// references to bodies shown by name.
//
// Run: node test/forge-exprs.mjs   (after npm run setup)
import assert from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTyped, references, renameIn, badName, WORDS, evalOn, evalAll, readsGeometry, toShown, fromShown, namesIn, overridesFor, geometryOf } from "../forge-exprs.js";
import { loadWasm } from "./package.mjs";

const wasm = await loadWasm();
const K = "cadaclysm_blacksmith_";
// A document in `units` holding parameters `params` (and nodes `nodes`).
function docWith(params = {}, units = "mm", nodes = []) {
    const doc = wasm[K + "document_new"](units);
    const ops = [...Object.entries(params).map(([name, value]) => ({ op: "param", name, value })), ...nodes.map((node) => ({ op: "add", node }))];
    if (ops.length) wasm[K + "document_apply"](doc, JSON.stringify({ op: "batch", ops }), undefined);
    return doc;
}
const freeDoc = (doc) => wasm[K + "document_free"](doc);

// parseTyped: what you type decides what is stored.
assert.deepStrictEqual(parseTyped("2.5"), { number: 2.5 });
assert.deepStrictEqual(parseTyped("-16"), { number: -16 });
assert.deepStrictEqual(parseTyped("1e-3"), { number: 1e-3 });
assert.deepStrictEqual(parseTyped(" 2.5 "), { number: 2.5 });
assert.deepStrictEqual(parseTyped("arm_r"), { expr: "=arm_r" });
assert.deepStrictEqual(parseTyped("=4.5 in"), { expr: "=4.5 in" });
assert.deepStrictEqual(parseTyped("a+b"), { expr: "=a+b" });
assert.deepStrictEqual(parseTyped("arm_r = 275"), { define: { name: "arm_r", expr: "=275" }, expr: "=arm_r" });
assert.deepStrictEqual(parseTyped(""), { empty: true });
assert.deepStrictEqual(parseTyped("   "), { empty: true });
assert.deepStrictEqual(parseTyped("2,5"), { expr: "=2,5" });
assert.deepStrictEqual(parseTyped("x = 3"), { define: { name: "x", expr: "=3" }, expr: "=x" });
assert.deepStrictEqual(parseTyped("x=top_z - 1"), { define: { name: "x", expr: "=top_z - 1" }, expr: "=x" });
assert.deepStrictEqual(parseTyped("x == 3"), { expr: "=x == 3" });
assert.deepStrictEqual(parseTyped("x <= 3"), { expr: "=x <= 3" });
assert.deepStrictEqual(parseTyped("= 3"), { expr: "=3" });

// references: parameter names, not calls, path members, keywords, units or text.
assert.deepStrictEqual(references("=a + max(b, c.d) + \"e\" + 3 mm"), ["a", "b", "c"]);
assert.deepStrictEqual(references("=2 * pi * r"), ["r"]);
assert.deepStrictEqual(references("=mm + 3mm + 4.5 in + 1 deg"), []);
assert.deepStrictEqual(references("=a + a * 'a' + {a: b}.a"), ["a", "b"]);
assert.deepStrictEqual(references("=if(x > 1, true, not y)"), ["x", "y"]);
// A unit after a number is the number's; the same word alone is a parameter's name.
assert.deepStrictEqual(references("=5 km + 2 kg / (1 kg) * a + 3h + 1 N"), ["a"]);
assert.deepStrictEqual(references("=h * t + 3 h"), ["h", "t"]);
// A function the kernel does not reserve: a call where `(` follows, a name elsewhere.
assert.deepStrictEqual(references("=mod(log, 2) * mod"), ["log", "mod"]);
assert.deepStrictEqual(references("=1e-3 * e"), ["e"]);
assert.deepStrictEqual(references("top_z - plate_t"), ["top_z", "plate_t"]);
assert.deepStrictEqual(references(""), []);

// renameIn: every reference, nothing else. A name followed by `.` is a path head -- always a
// node, never the parameter (the kernel's `expr::deps`) -- so `a.b` stays, as the kernel's
// `param_rename` leaves it (phase 1 renamed it too).
assert.strictEqual(renameIn("=a + ab + a.b + max(a, 1)", "a", "z"), "=z + ab + a.b + max(z, 1)");
assert.strictEqual(renameIn("=a + ab + a.b + f(a)", "a", "z"), "=z + ab + a.b + f(z)");
assert.strictEqual(renameIn("=a[0] + i3.a", "a", "z"), "=z[0] + i3.a");
assert.strictEqual(renameIn("=a + 'a' + \"a\" + {a: a}", "a", "z"), "=z + 'a' + \"a\" + {a: z}");
assert.strictEqual(renameIn("=b", "a", "z"), "=b");
assert.strictEqual(renameIn("=3 h / (1 h) * h", "h", "z"), "=3 h / (1 h) * z");

// badName: units, functions, keywords, the forge's node ids, taken names.
for (const bad of ["in", "mm", "deg", "rad", "pi", "true", "and", "max", "atan2", "i12", "i3_frame", "2x", "a-b", "", "a b"]) {
    assert.strictEqual(typeof badName(bad, []), "string", `\`${bad}\` is refused`);
}
assert.match(badName("in", []), /unit/);
assert.match(badName("max", []), /function/);
assert.match(badName("i12", []), /node/);
assert.match(badName("arm_r", ["arm_r"]), /already/);
assert.match(badName("arm_r", new Set(["arm_r"])), /already/);
assert.match(badName("arm_r", { arm_r: 3 }), /already/);
assert.strictEqual(badName("arm_r", []), null);
assert.strictEqual(badName("arm_r"), null);
assert.strictEqual(badName("item_r", ["x"]), null);
assert.strictEqual(badName("_x2", []), null);
// The table names its words.
assert.ok(WORDS.keywords.includes("pi"));
assert.ok(WORDS.functions.includes("atan2"));
assert.ok(WORDS.units.includes("ft"));

/// evalOn / evalAll: a text on a document (`document_eval`), its parameters laid under
// `overrides`; a quantity in document units, an angle in radians, an error in the kernel's
// words (the `document_eval: ` prefix off).
{
    const doc = docWith({ w: 10, plate_t: 2.5, top_z: 36 });
    assert.deepStrictEqual(evalOn(wasm, doc, "=w / 2"), { value: 5 });
    assert.deepStrictEqual(evalOn(wasm, doc, "=w / 2", { w: 20 }), { value: 10 });
    assert.deepStrictEqual(JSON.parse(wasm[K + "document_params"](doc)).w, 10);
    assert.deepStrictEqual(evalOn(wasm, doc, "=nope"), { error: "unknown name `nope`" });
    assert.deepStrictEqual(evalAll(wasm, doc, ["=top_z - plate_t", "=top_z / 2 + plate_t / 2"]), [{ value: 33.5 }, { value: 19.25 }]);
    freeDoc(doc);
    // The phase 1 cases, each on a document holding the parameters as overrides.
    const empty = docWith(), inches = docWith({}, "in");
    const one = (params, text, d = empty) => evalAll(wasm, d, [text], params)[0];
    assert.deepStrictEqual(one({}, "=4.5 in"), { value: 114.3 });
    assert.deepStrictEqual(one({}, "=25.4 mm", inches), { value: 1 });
    assert.deepStrictEqual(one({}, "=atan(1)"), { value: Math.atan(1) });
    assert.ok(Math.abs(one({}, "=30 deg").value - Math.PI / 6) < 1e-15);
    assert.deepStrictEqual(one({}, "=1 rad"), { value: 1 });
    assert.deepStrictEqual(one({}, "=2 * 3"), { value: 6 });
    assert.deepStrictEqual(one({}, "2.5"), { value: 2.5 });
    assert.deepStrictEqual(one({}, 7), { value: 7 });
    assert.deepStrictEqual(one({ a: 1 }, "=nope"), { error: "unknown name `nope`" });
    assert.deepStrictEqual(one({}, "=2,5"), { error: "unexpected `,`" });
    assert.deepStrictEqual(one({ a: 0 }, "=1 / a"), { error: "division by zero" });
    assert.match(one({}, "=[1, 2]").error, /not a number/);
    // One bad text leaves the others their values.
    assert.deepStrictEqual(evalAll(wasm, empty, ["=a", "=b", "=a * 2"], { a: 2 }), [{ value: 2 }, { error: "unknown name `b`" }, { value: 4 }]);
    // Parameters that are expressions of each other, in any order; a new one in the overrides.
    assert.deepStrictEqual(one({ a: 2, b: "=a * 3" }, "=b"), { value: 6 });
    assert.deepStrictEqual(one({ b: "=a * 3", a: 2 }, "=b"), { value: 6 });
    // A cycle: the kernel's message for every text that reads it, not a throw. (A text that
    // reads none of it evaluates: only the parameters a text reads are evaluated.)
    const cyc = evalAll(wasm, empty, ["=a", "=b"], { a: "=b", b: "=a" });
    assert.strictEqual(cyc.length, 2);
    for (const r of cyc) assert.match(r.error, /^cycle: /);
    assert.deepStrictEqual(evalAll(wasm, empty, ["=1"], { a: "=b", b: "=a" }), [{ value: 1 }]);
    assert.deepStrictEqual(evalAll(wasm, empty, []), []);
    // The overrides a change of parameters is: what differs, a name gone as null.
    assert.deepStrictEqual(overridesFor({ a: 1, b: "=a", c: 3 }, { a: 2, b: "=a", d: 4 }), { a: 2, d: 4, c: null });
    // A body's bounds and centroid, once the document has built it.
    const box = docWith({}, "mm", [{ id: "i1", kind: "solid.cuboid", x: 10, y: 20, z: 30, anchor: "base" }]);
    assert.match(evalOn(wasm, box, "=i1.max.z").error, /not been evaluated/);
    wasm[K + "document_evaluate"](box, false);
    assert.deepStrictEqual(evalAll(wasm, box, ["=i1.max.z", "=i1.min.x * 2"]), [{ value: 30 }, { value: -10 }]);
    freeDoc(box);
    freeDoc(empty);
    freeDoc(inches);
}

// WORDS against the kernel. The authoritative lists are `FUNCTIONS` and `KEYWORDS` in
// crates/cadaclysm-expr/src/lib.rs, `WORDS` in its units.rs (the monorepo); node cannot read Rust, so
// the kernel is asked: every function the table names is one it calls (`<name>(1)` is never
// "unknown function"), every keyword is one it does not take as a name, and every function
// and keyword is a name it refuses for a parameter (a `param` op), while a plain name is not.
// A word the kernel adds or drops shows here as a disagreement.
{
    const doc = docWith();
    const one = (text, params) => evalOn(wasm, doc, text, params);
    const takes = (name) => {
        const d = wasm[K + "document_new"]("mm");
        try {
            wasm[K + "document_apply"](d, JSON.stringify({ op: "param", name, value: 1 }), undefined);
            return true;
        } catch {
            return false;
        } finally {
            freeDoc(d);
        }
    };
    // The probes behave: an unknown call and an unknown name, in the kernel's words.
    assert.match(one("=nosuch(1)").error, /unknown function/);
    assert.match(one("=nosuch").error, /unknown name/);
    assert.deepStrictEqual(one("=zz", { zz: 1 }), { value: 1 });
    assert.ok(takes("zz"));
    for (const f of WORDS.functions) {
        const r = one(`=${f}(1)`);
        assert.ok(!/unknown function/.test(r.error ?? ""), `${f}: ${r.error}`);
        assert.ok(!takes(f), `the kernel takes \`${f}\` as a parameter's name`);
    }
    for (const k of WORDS.keywords) {
        const r = one(`=${k}`);
        assert.ok(!/unknown name/.test(r.error ?? ""), `${k}: ${r.error}`);
        assert.ok(!takes(k), `the kernel takes \`${k}\` as a parameter's name`);
    }
    for (const u of WORDS.units) {
        assert.strictEqual(one(`=1 ${u}`).error, undefined, u);
        assert.ok(!takes(u), `the kernel takes \`${u}\` as a parameter's name`);
    }
    for (const u of WORDS.moreUnits) {
        assert.strictEqual(one(`=1 ${u}`).error, undefined, u);
        if (u === "min") continue;   // a function too, so no parameter's name
        assert.ok(takes(u), `the kernel refuses \`${u}\` as a parameter's name`);
        assert.strictEqual(badName(u), null, u);
    }
    // The functions the kernel added without reserving their names (not in the table).
    for (const f of ["mod", "sign", "pow", "gyroid", "schwarz_p", "diamond", "smin", "smax", "metaballs", "exp", "ln", "log", "filter"]) {
        assert.ok(!/unknown function/.test(one(`=${f}(1)`).error ?? ""), f);
        assert.ok(takes(f) && badName(f) === null, `${f}: a parameter's name too`);
    }
    // pi: the double nearest pi, dimensionless.
    assert.deepStrictEqual(one("=pi"), { value: Math.PI });
    assert.deepStrictEqual(one("=2 * pi * 3"), { value: 2 * Math.PI * 3 });
    assert.match(one("=pi()").error, /unknown function/);
    freeDoc(doc);
}

// renameIn against the kernel's `param_rename`: every `=` text in the golden recordings and
// in the command tests' documents (the hexacopter's among them), and each parameter it names,
// renamed both ways -- the kernel's through a `value` node holding the text. Byte for byte.
{
    const texts = new Set();
    const collect = (s) => { for (const m of s.matchAll(/"(=(?:[^"\\]|\\.)*)"/g)) texts.add(JSON.parse(`"${m[1]}"`)); };
    const walk = (dir) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const p = join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name.endsWith(".json")) collect(readFileSync(p, "utf8"));
        }
    };
    walk(fileURLToPath(new URL("./fixtures/golden", import.meta.url)));
    collect(readFileSync(new URL("./forge-commands.mjs", import.meta.url), "utf8"));
    for (const t of ["=top_z - plate_t", "=top_z / 2 + plate_t / 2", "=arm_r", "=tube_r", "=-min(atan(pitch / (2 * pi * r)), 34 deg)", "=4.5 in", "=44 mm",
        "=plate_r", "=hole_d", "=hole_ring", "=plate_t", "=i12.min.z - i10.max.z", "=a + ab + a.b + max(a, 1)", "=\"a\" + a", "={a: a}.a", "=a[0] * 2", "=  a*2  "]) texts.add(t);
    let compared = 0, skipped = 0;
    for (const text of texts) {
        const heads = new Set([...text.slice(1).matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\./g)].map((m) => m[1]));
        const refs = references(text);
        const names = refs.filter((n) => !heads.has(n));
        const nodes = refs.filter((n) => heads.has(n)).map((id) => ({ id, kind: "value", value: 1 }));
        for (const name of names) {
            const doc = wasm[K + "document_new"]("mm");
            try {
                try {
                    wasm[K + "document_apply"](doc, JSON.stringify({ op: "batch", ops: [...names.map((n) => ({ op: "param", name: n, value: 1 })), ...nodes.map((node) => ({ op: "add", node })),
                        { op: "add", node: { id: "parity", kind: "value", value: text } }] }), undefined);
                } catch {
                    skipped++;   // a text the kernel does not take (a refusal test's): nothing to compare
                    break;
                }
                wasm[K + "document_apply"](doc, JSON.stringify({ op: "param_rename", from: name, to: `${name}_r` }), undefined);
                const kernel = JSON.parse(wasm[K + "document_nodes"](doc, null)).find((n) => n.id === "parity").value;
                assert.strictEqual(renameIn(text, name, `${name}_r`), kernel, `${JSON.stringify(text)}: ${name}`);
                compared++;
            } finally {
                freeDoc(doc);
            }
        }
    }
    assert.ok(compared >= 40, `only ${compared} renames compared`);
    console.log(`renameIn = param_rename: ${compared} renames over ${texts.size} texts (${skipped} the kernel does not take)`);
}

// readsGeometry: a path into a node (a body's min / max / centroid), directly or through a
// parameter that reads one.
{
    const params = { h: "=i3.min.z", g: "=h * 2", a: 2, c1: "=c2", c2: "=c1" };
    assert.strictEqual(readsGeometry("=i3.max.z", params), true);
    assert.strictEqual(readsGeometry("=h", params), true);
    assert.strictEqual(readsGeometry("=g + 1", params), true);
    assert.strictEqual(readsGeometry("=a * 2", params), false);
    assert.strictEqual(readsGeometry("=c1", params), false);   // a cycle ends
    assert.strictEqual(readsGeometry("=\"i3.max\"", params), false);
    assert.strictEqual(readsGeometry(5, params), false);
    // geometryOf: the paths, as written, the text's own first, each once.
    assert.deepStrictEqual(geometryOf("=g + i4.centroid.x - i3.min.z", params), ["i4.centroid.x", "i3.min.z"]);
    assert.deepStrictEqual(geometryOf("=a", params), []);
}

// toShown / fromShown: a body's path head shown by its page name, stored by its id.
{
    const names = { 3: "Top plate", 4: "Bottom plate", 5: "Plate", 6: "Plate 2", 7: "Twin", 8: "Twin", 9: "1" };
    assert.strictEqual(toShown("=i3.max.z - i4.min.z + i3", names), "=Top plate.max.z - Bottom plate.min.z + i3");
    assert.strictEqual(toShown("=i7.max.z + i3.centroid.y", names), "=i7.max.z + Top plate.centroid.y");   // a name two bodies share keeps the id
    assert.strictEqual(toShown("=\"i3.max.z\" + i3.max", names), "=\"i3.max.z\" + Top plate.max");
    assert.strictEqual(toShown("=i3.size + i99.max.z", names), "=i3.size + i99.max.z");
    assert.strictEqual(toShown(undefined, names), "");
    const back = (s) => fromShown(s, names);
    assert.deepStrictEqual(back("=Top plate.max.z - Bottom plate.min.z + i3"), { text: "=i3.max.z - i4.min.z + i3" });
    assert.deepStrictEqual(back("Plate 2.max.z - Plate.min.z"), { text: "i6.max.z - i5.min.z" });
    assert.deepStrictEqual(back("Twin.max.z"), { error: "`Twin` names two bodies: Alt-click the one you mean" });
    assert.deepStrictEqual(back("i7.max.z"), { text: "i7.max.z" });
    assert.deepStrictEqual(back("1.5 + 1.max.x"), { text: "1.5 + i9.max.x" });
    assert.deepStrictEqual(back("=\"Top plate.max.z\""), { text: "=\"Top plate.max.z\"" });
    assert.deepStrictEqual(back("xTop plate.max.z"), { text: "xTop plate.max.z" });
    for (const e of ["=i3.max.z - i4.min.z + i3", "=i6.centroid.x * 2", "=(i5.max.z)"]) assert.deepStrictEqual(back(toShown(e, names)), { text: e });
    // A Map works as well as an object.
    assert.strictEqual(toShown("=i3.max.z", new Map([[3, "Lid"]])), "=Lid.max.z");
}

// namesIn: a kernel message's node ids as page names; a helper as its item's name and role.
{
    const names = { 3: "Top plate" };
    assert.strictEqual(namesIn("cycle: i3 -> i3_at -> i3", names), "cycle: Top plate -> Top plate (at) -> Top plate");
    assert.strictEqual(namesIn("`i44` is blocked by `i3`", names), "`i44` is blocked by `Top plate`");
    assert.strictEqual(namesIn("pi3 and i3x", names), "pi3 and i3x");
}

console.log("forge-exprs ok");
