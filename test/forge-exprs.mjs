// The page's expression text (forge-exprs.js): what a typed field holds, the parameter
// references in an expression, a rename, the names a parameter cannot take, and the
// values of texts under a document's parameters through a scratch document.
//
// Run: node test/forge-exprs.mjs   (after npm run setup)
import assert from "node:assert";
import { parseTyped, references, renameIn, badName, WORDS, evaluate } from "../forge-exprs.js";
import { loadWasm } from "./package.mjs";

const wasm = await loadWasm();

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
assert.deepStrictEqual(references("=1e-3 * e"), ["e"]);
assert.deepStrictEqual(references("top_z - plate_t"), ["top_z", "plate_t"]);
assert.deepStrictEqual(references(""), []);

// renameIn: every reference, nothing else.
assert.strictEqual(renameIn("=a + ab + a.b + f(a)", "a", "z"), "=z + ab + z.b + f(z)");
assert.strictEqual(renameIn("=a + 'a' + \"a\" + {a: a}", "a", "z"), "=z + 'a' + \"a\" + {a: z}");
assert.strictEqual(renameIn("=b", "a", "z"), "=b");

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

// evaluate: every text a value node of a scratch document holding only the parameters; a
// quantity in document units, an angle in degrees, an error in the kernel's words.
{
    const one = (params, text, units = "mm") => evaluate(wasm, units, params, [text])[0];
    assert.deepStrictEqual(evaluate(wasm, "mm", { plate_t: 2.5, top_z: 36 }, ["=top_z - plate_t", "=top_z / 2 + plate_t / 2"]), [{ value: 33.5 }, { value: 19.25 }]);
    assert.deepStrictEqual(one({}, "=4.5 in"), { value: 114.3 });
    assert.deepStrictEqual(one({}, "=25.4 mm", "in"), { value: 1 });
    assert.deepStrictEqual(one({}, "=atan(1)"), { value: 45 });
    assert.deepStrictEqual(one({}, "=1 rad"), { value: 180 / Math.PI });
    assert.deepStrictEqual(one({}, "=2 * 3"), { value: 6 });
    assert.deepStrictEqual(one({}, 7), { value: 7 });
    const nope = one({ a: 1 }, "=nope");
    assert.ok(nope.error && nope.error.includes("nope") && nope.value === undefined, JSON.stringify(nope));
    assert.strictEqual(nope.error, "unknown name `nope`");
    assert.deepStrictEqual(one({}, "=2,5"), { error: "unexpected `,`" });
    assert.deepStrictEqual(one({ a: 0 }, "=1 / a"), { error: "division by zero" });
    assert.match(one({}, "=[1, 2]").error, /not a number/);
    // One bad text leaves the others their values.
    assert.deepStrictEqual(evaluate(wasm, "mm", { a: 2 }, ["=a", "=b", "=a * 2"]), [{ value: 2 }, { error: "unknown name `b`" }, { value: 4 }]);
    // Parameters that are expressions of each other, in any order.
    assert.deepStrictEqual(one({ a: 2, b: "=a * 3" }, "=b"), { value: 6 });
    assert.deepStrictEqual(one({ b: "=a * 3", a: 2 }, "=b"), { value: 6 });
    // A cycle: the kernel's message for every text, not a throw.
    const cyc = evaluate(wasm, "mm", { a: "=b", b: "=a" }, ["=a", "=1"]);
    assert.strictEqual(cyc.length, 2);
    for (const r of cyc) assert.match(r.error, /^cycle: /);
    assert.deepStrictEqual(evaluate(wasm, "mm", {}, []), []);
}

// WORDS against the kernel. The authoritative lists are `FUNCTIONS` and `KEYWORDS` in
// crates/cadaclysm-blacksmith-document/src/expr.rs (the monorepo); node cannot read Rust, so
// the kernel is asked through `evaluate`: every function the table names is one the kernel
// calls (`<name>(1)` is never "unknown function"), every keyword is one it does not take as
// a name, and every function and keyword is a name it refuses for a parameter (`is_reserved`),
// while a plain name is not. A word the kernel adds or drops shows here as a disagreement.
{
    const one = (params, text) => evaluate(wasm, "mm", params, [text])[0];
    // The probes behave: an unknown call and an unknown name, in the kernel's words.
    assert.match(one({}, "=nosuch(1)").error, /unknown function/);
    assert.match(one({}, "=nosuch").error, /unknown name/);
    assert.deepStrictEqual(one({ zz: 1 }, "=zz"), { value: 1 });
    for (const f of WORDS.functions) {
        const r = one({}, `=${f}(1)`);
        assert.ok(!/unknown function/.test(r.error ?? ""), `${f}: ${r.error}`);
        assert.ok(one({ [f]: 1 }, "=1").error, `the kernel takes \`${f}\` as a parameter's name`);
    }
    for (const k of WORDS.keywords) {
        const r = one({}, `=${k}`);
        assert.ok(!/unknown name/.test(r.error ?? ""), `${k}: ${r.error}`);
        assert.ok(one({ [k]: 1 }, "=1").error, `the kernel takes \`${k}\` as a parameter's name`);
    }
    for (const u of WORDS.units) assert.strictEqual(one({}, `=1 ${u}`).error, undefined, u);
    // pi: the double nearest pi, dimensionless.
    assert.deepStrictEqual(one({}, "=pi"), { value: Math.PI });
    assert.deepStrictEqual(one({}, "=2 * pi * 3"), { value: 2 * Math.PI * 3 });
    assert.match(one({}, "=pi()").error, /unknown function/);
}

console.log("forge-exprs ok");
