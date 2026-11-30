// Angle fields (web/angle-field.js): stored radians, shown and typed in degrees by default,
// the unit one remembered choice, an expression the language's own. No DOM: the pure parts,
// the unit store over a stand-in localStorage, and the field over a few stand-in elements.
import assert from "node:assert";

// A window to hang events and storage on.
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.removeEventListener = events.removeEventListener.bind(events);
globalThis.dispatchEvent = events.dispatchEvent.bind(events);
const kept = new Map();
globalThis.localStorage = {
    getItem: (k) => (kept.has(k) ? kept.get(k) : null),
    setItem: (k, v) => kept.set(k, String(v)),
};

const A = await import("../angle-field.js");
const { RADIANS_PER_DEGREE: F } = A;

// The factor is the kernel's.
assert.strictEqual(F, Math.PI / 180);

// Degrees by default, and the choice is remembered.
A.resetAngleUnitForTests();
assert.strictEqual(A.angleUnit(), "deg");
let heard = [];
const stop = A.onAngleUnit((u) => heard.push(u));
A.setAngleUnit("rad");
assert.strictEqual(A.angleUnit(), "rad");
assert.strictEqual(kept.get("cadaclysm.angleUnit"), "rad");
A.resetAngleUnitForTests();
assert.strictEqual(A.angleUnit(), "rad", "read back from storage");
A.setAngleUnit("deg");
assert.deepStrictEqual(heard, ["rad", "deg"]);
stop();
assert.throws(() => A.setAngleUnit("grad"), /"deg" or "rad"/);
kept.set("cadaclysm.angleUnit", "nonsense");
A.resetAngleUnitForTests();
assert.strictEqual(A.angleUnit(), "deg", "an unknown stored unit falls back to degrees");

// Shown: radians as degrees, or as they are.
assert.strictEqual(A.toText(Math.PI / 6, "deg"), "30");
assert.strictEqual(A.toText(30 * F, "deg"), "30");
assert.strictEqual(A.toText(Math.PI / 2, "rad"), "1.570796327");
assert.strictEqual(A.toText(-0, "deg"), "0");
assert.strictEqual(A.toText(0.1 * F, "deg"), "0.1");
assert.strictEqual(A.toText("", "deg"), "");
assert.strictEqual(A.toText(null, "deg"), "");
assert.strictEqual(A.toText("0.5", "rad"), "0.5", "a number kept as text");
assert.strictEqual(A.toText("=deg(30) * 2", "deg"), "=deg(30) * 2", "an expression is shown as it is");

// A read-only angle, with its unit.
assert.strictEqual(A.angleText(Math.PI / 6, { unit: "deg" }), "30°");
assert.strictEqual(A.angleText(Math.PI / 6, { unit: "rad" }), "0.524 rad");
assert.strictEqual(A.angleText(0.5 * F, { decimals: 1, unit: "deg" }), "0.5°");
assert.strictEqual(A.angleText(Math.PI / 4, { decimals: 0, unit: "deg" }), "45°");
assert.strictEqual(A.angleText(Math.PI / 4, { decimals: 0, unit: "rad" }), "0.79 rad");
assert.strictEqual(A.angleText(-0.01 * F, { decimals: 1, unit: "deg" }), "0.0°", "no -0.0");
assert.strictEqual(A.angleText(null, { unit: "deg" }), "–");

// Typed: degrees into radians, an expression as it is.
assert.deepStrictEqual(A.fromText("30", "deg"), { value: 30 * F });
assert.deepStrictEqual(A.fromText("0.5", "rad"), { value: 0.5 });
assert.deepStrictEqual(A.fromText(" -45 ", "deg"), { value: -45 * F });
assert.deepStrictEqual(A.fromText("1e1", "deg"), { value: 10 * F });
assert.deepStrictEqual(A.fromText("", "deg"), { value: null });
assert.deepStrictEqual(A.fromText("=deg(30)", "deg"), { value: "=deg(30)" });
assert.deepStrictEqual(A.fromText("=0.5", "deg"), { value: "=0.5" }, "never converted, whatever the button");
// A unit typed by hand wins over the button.
assert.deepStrictEqual(A.fromText("30°", "rad"), { value: 30 * F });
assert.deepStrictEqual(A.fromText("30 deg", "rad"), { value: 30 * F });
assert.deepStrictEqual(A.fromText("0.5 rad", "deg"), { value: 0.5 });
assert.match(A.fromText("thirty", "deg").error, /not an angle/);

// Round trips: what is shown reads back to the same angle (to the 10 digits shown).
for (const r of [0, 1, -2.5, Math.PI, 1e-6, 123.456]) {
    for (const u of ["deg", "rad"]) {
        const back = A.fromText(A.toText(r, u), u).value;
        assert.ok(Math.abs(back - r) <= 1e-9 * Math.max(1, Math.abs(r)), `${r} in ${u}: ${back}`);
    }
}

// The button.
assert.deepStrictEqual(A.buttonState("30", "deg").label, "°");
assert.deepStrictEqual(A.buttonState("0.5", "rad").label, "rad");
const fx = A.buttonState("=a * 2", "deg");
assert.strictEqual(fx.label, "fx");
assert.strictEqual(fx.disabled, true);
assert.match(fx.title, /bare number is radians/);

// The field, over stand-in elements: degrees shown, radians stored, switching re-shows.
class El extends EventTarget {
    constructor(tag) {
        super();
        this.tag = tag;
        this.value = "";
        this.dataset = {};
        this.ownerDocument = doc;
        this.after = null;
    }
    insertAdjacentElement(_where, el) {
        this.after = el;
    }
    remove() {}
    click() {
        this.dispatchEvent(new Event("click"));
    }
}
const doc = { createElement: (tag) => new El(tag) };
A.setAngleUnit("deg");
let stored = Math.PI / 4;
const input = new El("input");
const f = A.angleField(input, { get: () => stored, set: (v) => (stored = v) });
assert.strictEqual(input.value, "45");
assert.strictEqual(f.button.textContent, "°");
assert.strictEqual(input.placeholder, "degrees");
input.value = "90";
input.dispatchEvent(new Event("change"));
assert.strictEqual(stored, 90 * F, "committed in radians");
// Switching shows the same angle in radians and does not touch the value.
f.button.click();
assert.strictEqual(A.angleUnit(), "rad");
assert.strictEqual(input.value, "1.570796327");
assert.strictEqual(stored, 90 * F);
assert.strictEqual(f.button.textContent, "rad");
// A second field on the page follows the one choice.
let other = 0.5;
const input2 = new El("input");
const g = A.angleField(input2, { get: () => other, set: (v) => (other = v) });
assert.strictEqual(input2.value, "0.5");
f.button.click();
assert.strictEqual(input2.value, "28.64788976", "switched with the first");
// An expression: stored as typed, the button off.
input2.value = "=deg(10) + a";
input2.dispatchEvent(new Event("input"));
assert.strictEqual(g.button.textContent, "fx");
assert.strictEqual(g.button.disabled, true);
input2.dispatchEvent(new Event("change"));
assert.strictEqual(other, "=deg(10) + a");
assert.strictEqual(input2.value, "=deg(10) + a");
// A bad entry: refused, the stored value kept, the field shown again.
let refused = null;
const input3 = new El("input");
let third = 1;
A.angleField(input3, { get: () => third, set: (v) => (third = v), onError: (e) => (refused = e) });
input3.value = "north";
input3.dispatchEvent(new Event("change"));
assert.match(refused, /not an angle/);
assert.strictEqual(third, 1);
assert.strictEqual(input3.value, A.toText(1, "deg"));
f.dispose();
g;

console.log("angle-field: ok");
