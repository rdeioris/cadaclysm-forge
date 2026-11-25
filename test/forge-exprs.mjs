// The page's expression text (forge-exprs.js): what a typed field holds, the parameter
// references in an expression, a rename, the names a parameter cannot take, and the
// values of texts under a document's parameters through a scratch document.
//
// Run: node test/forge-exprs.mjs   (after npm run setup)
import assert from "node:assert";
import { parseTyped, references, renameIn, badName, WORDS } from "../forge-exprs.js";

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

console.log("forge-exprs ok");
