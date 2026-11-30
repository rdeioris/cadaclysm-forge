// Angles in radians (document format version 7), without the kernel: the old-text rewrite
// (`degreesToRadians`, the kernel's cases), an old file's forge-only angles
// (`anglesToRadians`), a body's turns (`Q`, `eulerOf`), the circular pattern's numbers, and
// the page's angle fields -- forge.js's own `angleInput` / `typedText` code, lifted out and
// run over stand-in elements -- plus a check that every angle input of index.html is wired.
import assert from "node:assert";
import { readFileSync } from "node:fs";

// A window to hang the unit's events and storage on (angle-field.js reads them).
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.removeEventListener = events.removeEventListener.bind(events);
globalThis.dispatchEvent = events.dispatchEvent.bind(events);
const kept = new Map();
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)) };

const AF = await import("../angle-field.js");
const { degreesToRadians, parseTyped, fromShown, badName } = await import("../forge-exprs.js");
const { anglesToRadians, RADIANS_VERSION } = await import("../forge-model.js");
const { Q, RADIANS_PER_DEGREE: RPD } = await import("../forge-curves.js");
await import("../forge-commands.js");   // first: forge-constraints reaches it through forge-sketch
const { fullTurn, angleText, patternArgs, dimensionValue } = await import("../forge-constraints.js");
const { eulerOf } = await import("../forge-move.js").catch(() => ({}));

const close = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };

// The factor is the kernel's, the same in every module that has one.
eq(RPD, Math.PI / 180);
eq(AF.RADIANS_PER_DEGREE, RPD);
eq(RADIANS_VERSION, 7);

// degreesToRadians: the kernel's cases (cadaclysm-expr tests/angles.rs), as "=" texts.
{
    const r = (t, angle = false) => degreesToRadians(`=${t}`, angle).slice(1);
    for (const [t, angle, want] of [
        ["r * cos(180 * t)", false, "r * cos(deg(180 * t))"],
        ["sin(cos(x))", false, "sin(deg(cos(deg(x))))"],
        ["sin()", false, "sin(deg())"],
        ["2 * a + 1", false, "2 * a + 1"],
        ["a / 2", true, "deg(a / 2)"],
        ["30 deg + 5", true, "deg(30 deg + 5 deg)"],
        ["5 + 30 deg", true, "deg(5 deg + 30 deg)"],
        ["asin(x) > 30", false, "asin(x) > 30 deg"],
        ["30 < atan2(y, x)", false, "30 deg < atan2(y, x)"],
        ["sin(30 deg + 5)", false, "sin(deg(30 deg + 5 deg))"],
        ["1 rad - 2", false, "1 rad - 2 deg"],
        ["30 deg + 0", false, "30 deg + 0"],
        ["30 deg + 2 * a", false, "30 deg + 2 * a"],
        ["x / 30 deg + 5", false, "x / 30 deg + 5"],
        ["a + 5", true, "deg(a + 5)"],
    ]) eq(r(t, angle), want, `${t} (angle ${angle})`);
    eq(degreesToRadians(7), 7, "a number is given back");
}

// anglesToRadians: an old file's forge-only angles, in place; node fields left to the kernel.
{
    const lit = {
        version: 2,
        nodes: [
            { id: "i1", kind: "solid.revolve_open_in_plane", angle: 270,   // the kernel's to rewrite
                meta: { forge: { kind: "revolution", angle: 270, taper: "=t / 2", place: { offset: [0, 0, 0], turn: [0, 90, 0] },
                    transform: { tx: 0, ty: 0, angle: 0.5, scale: 1 },
                    exprs: { angle: "=a", "place.turn.2": "=b + 5", "dims.0": "=r * sin(30)" } } } },
            { id: "i2", kind: "sketch.constraints",
                forge_constraints: [{ id: 1, kind: "angle", expr: "=a * 2" }, { id: 2, kind: "distance", expr: "=a * 2" }],
                meta: { forge: { kind: "sketch", tilt: 30, constraints: [{ id: 3, kind: "angle", value: "=q", driving: true }] } } },
            { id: "i3", kind: "curve.polygon", meta: { forge: { kind: "polygon", shape: { angle: 30 } } } },
            { id: "i4", kind: "x", meta: { forge: { kind: "held", was: { kind: "frame.tilted", tilt: 45, hinge: "i9" } } } },
            { id: "i5", kind: "x", meta: { forge: { kind: "airfoil", airfoil: { angle: 90 } } } },
            { id: "i6", kind: "solid.pmi", meta: { forge: { kind: "pmi" } } },
        ],
    };
    const back = anglesToRadians(lit);
    ok(back === lit, "in place");
    const [n1, n2, n3, n4, n5] = lit.nodes;
    const f1 = n1.meta.forge;
    eq(n1.angle, 270, "a node's own field: the kernel's");
    ok(close(f1.angle, 1.5 * Math.PI), "a page angle scaled");
    eq(f1.taper, "=deg(t / 2)", "a page angle's expression read as degrees");
    ok(close(f1.place.turn[1], Math.PI / 2), "a place's turn scaled");
    eq(f1.transform.angle, 0.5, "the in-plane turn was always radians");
    eq(f1.exprs, { angle: "=deg(a)", "place.turn.2": "=deg(b + 5)", "dims.0": "=r * sin(deg(30))" });
    eq(n2.forge_constraints.map((k) => k.expr), ["=deg(a * 2)", "=a * 2"], "forge_constraints: the angle's expression, not a distance's");
    ok(close(n2.meta.forge.tilt, Math.PI / 6));
    eq(n2.meta.forge.constraints[0].value, "=deg(q)");
    ok(close(n3.meta.forge.shape.angle, Math.PI / 6));
    ok(close(n4.meta.forge.was.tilt, Math.PI / 4) && n4.meta.forge.was.hinge === "i9", "a stand-in's node fields");
    ok(close(n5.meta.forge.airfoil.angle, Math.PI / 2));
}

// A body's turns: Euler radians through a quaternion and back, a quarter turn exact.
{
    for (const d of [[0, 0, 0], [30, 0, 0], [0, 45, 0], [10, 20, 30], [-60, 15, 100]]) {
        const turn = d.map((x) => x * RPD);
        const back = Q.toEuler(Q.fromEuler(turn));
        ok(back.every((v, i) => close(v, turn[i], 1e-10)), `${d} -> ${back}`);
    }
    const quarter = Q.toEuler(Q.fromAxisAngle([0, 0, 1], Math.PI / 2));
    eq(quarter[2], Math.PI / 2, "a quarter turn reads back bit for bit");
    if (typeof eulerOf === "function") {
        const e = eulerOf(Q.fromAxisAngle([0, 0, 1], Math.PI / 2));
        eq(e[2], Math.PI / 2, "eulerOf: radians");
    }
}

// The circular pattern: a full turn shares 2 pi out among `count`, a part turn among the gaps;
// the step's expression the radian language's.
{
    ok(fullTurn(2 * Math.PI) && fullTurn(360 * RPD) && !fullTurn(Math.PI) && !fullTurn(360));
    eq(angleText(Math.PI / 6), "deg(30)");
    eq(angleText(0.5), "0.5");
    ok(close(patternArgs({ kind: "circular", count: 6, angle: 2 * Math.PI }).step, Math.PI / 3));
    ok(close(patternArgs({ kind: "circular", count: 3, angle: Math.PI }).step, Math.PI / 2));
    eq(dimensionValue("angle", Math.PI / 6), Math.PI / 6, "in range: as it is");
    ok(close(dimensionValue("angle", 3 * Math.PI / 2), -Math.PI / 2), "wrapped into (-pi, pi]");
    ok(close(dimensionValue("angle", -Math.PI), Math.PI));
    eq(dimensionValue("length", -3), -3);
}

// The page's angle fields: forge.js's angles block and typedText/bounded, lifted out as they
// are and run over stand-in elements.
const src = readFileSync(new URL("../forge.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const cut = (from, to) => {
    const a = src.indexOf(from), b = src.indexOf(to, a);
    assert.ok(a >= 0 && b > a, `forge.js: ${from}`);
    return src.slice(a, b);
};
const block = cut("const isAngleEl", "// A switch of unit") + cut("function typedText(", "// `typedText`, a text that reads a body");
const params = {};
const evalText = (text, extra) => {
    // A stand-in evaluator for the plain texts these checks type: `=30 deg`, `=deg(x)`, `=a`.
    const body = text.slice(1).replace(/(\d+(?:\.\d+)?)\s*deg\b/g, `($1 * ${RPD})`).replace(/\bdeg\(/g, `(${RPD}) * (`).replace(/\bpi\b/g, "Math.PI");
    const scope = { ...params, ...extra };
    for (const [k, v] of Object.entries(scope)) if (typeof v === "string") scope[k] = evalText(v).value;
    try { return { value: Function(...Object.keys(scope), `return (${body});`)(...Object.values(scope)) }; } catch (e) { return { error: e.message }; }
};
const doc = { activeElement: null, createElement: (tag) => new El(tag) };
class El extends EventTarget {
    constructor(tag) { super(); this.tag = tag; this.value = ""; this.dataset = {}; this.ownerDocument = doc; this.after = null; this.attrs = {}; }
    insertAdjacentElement(_where, el) { this.after = el; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    remove() {}
    click() { this.dispatchEvent(new Event("click")); }
}
const page = Function("angleField", "angleToText", "angleFromText", "angleUnit", "RADIANS_PER_DEGREE", "round", "fmt", "parseTyped",
    "fromShown", "badName", "bodyNames", "docParams", "evalText", "namesIn",
    `${block}\nreturn { isAngleEl, numberText, putNumber, plainNumber, angleLabel, tenthOfDegree, angleInput, defaultNumber, typedText, bounded };`)(
    AF.angleField, AF.toText, AF.fromText, AF.angleUnit, RPD, (v) => Math.round(v * 1000) / 1000, (v) => String(Math.round(v * 100) / 100), parseTyped,
    fromShown, badName, () => new Map(), () => JSON.stringify(params), evalText, (e) => e);
{
    AF.resetAngleUnitForTests();
    kept.clear();
    eq(AF.angleUnit(), "deg", "degrees by default");
    // A dialog's field: its HTML value read as degrees, shown in degrees, the button after it.
    const angle = new El("input");
    angle.attrs.value = "360";
    angle.value = "360";
    angle.dataset.min = "1";
    angle.dataset.max = "360";
    const f = page.angleInput(angle);
    ok(page.isAngleEl(angle), "wired: data-angle");
    eq(angle.after, f.button, "the unit button after the field");
    eq(f.button.textContent, "°");
    eq(angle._angleValue, 2 * Math.PI);
    eq(page.defaultNumber(angle), 2 * Math.PI, "the dialog's default: radians");
    eq(angle.value, "360");
    // Typed in degrees: the page's reader gives radians, within the degree bounds.
    angle.value = "90";
    eq(page.typedText(angle.value, angle.dataset), { value: Math.PI / 2 });
    ok(close(page.plainNumber(angle), Math.PI / 2));
    eq(page.typedText("400", angle.dataset).error, "400° is not within 1° .. 360°");
    ok(page.typedText("0.5 rad", angle.dataset).value === 0.5, "a unit typed after the number wins");
    // The field's own commit (change) while it is being edited puts back what is typed.
    doc.activeElement = angle;
    angle.dispatchEvent(new Event("change"));
    eq(angle.value, "90");
    doc.activeElement = null;
    page.putNumber(angle, Math.PI / 2);
    eq(angle.value, "90");
    // The button: radians on every field, the same angle; the choice remembered.
    f.button.click();
    eq(AF.angleUnit(), "rad");
    eq(kept.get("cadaclysm.angleUnit"), "rad");
    eq(angle.value, "1.570796327");
    eq(f.button.textContent, "rad");
    eq(page.typedText("1", angle.dataset), { value: 1 }, "a bare number is radians now");
    eq(page.typedText("0.01", angle.dataset).error, "0.01 rad is not within 0.0175 rad .. 6.2832 rad");
    eq(page.angleLabel(Math.PI / 6), "0.5236 rad");
    f.button.click();
    eq(AF.angleUnit(), "deg");
    eq(page.angleLabel(Math.PI / 6), "30°");
    eq(angle.value, "90");
    // An expression: the language's (radians), the button ƒx and off.
    angle.value = "=deg(45)";
    angle.dispatchEvent(new Event("input"));
    eq([f.button.textContent, f.button.disabled], ["fx", true]);
    ok(close(page.typedText(angle.value, angle.dataset).value, Math.PI / 4));
    eq(page.typedText("=deg(45)", angle.dataset).expr, "=deg(45)", "the text is kept, never converted");
    ok(close(page.typedText("=pi / 2", angle.dataset).value, Math.PI / 2));
    // `name = 30` in degrees makes the parameter `30 deg`.
    eq(page.typedText("a = 30", { angle: true }).define, { name: "a", value: "=30 deg" });
    f.button.click();
    eq(page.typedText("a = 0.5", { angle: true }).define, { name: "a", value: 0.5 }, "in radians: the number itself");
    f.button.click();
    // A field without a value attribute: the radians given; a plain field is untouched.
    const turn = new El("input");
    page.angleInput(turn, Math.PI);
    eq(turn.value, "180");
    const plain = new El("input");
    ok(!page.isAngleEl(plain));
    page.putNumber(plain, 1.23456);
    eq(plain.value, 1.235);
    eq(page.typedText("30", {}), { value: 30 }, "a length field: no unit");
    eq(page.tenthOfDegree(30.04 * RPD), 30 * RPD);
}

// Every angle input of index.html is an angle field: a text input, wired by `angleInput`.
{
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const wired = {
        angle: "angleEl", taper: "taperEl", tilt: "tiltEl", "airfoil-angle": "airfoilAngleEl", "image-angle": "imageAngleEl",
        "pattern-angle": "patternAngleEl", "solid-angle": "solidAngleEl", "sketch-move-angle": "sketchMoveAngleEl",
    };
    for (const [id, v] of Object.entries(wired)) {
        const tag = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0];
        ok(tag && /type="text"/.test(tag), `#${id}: a text input (${tag})`);
        ok(new RegExp(`\\bangleInput\\(${v}\\)`).test(src), `#${id}: angleInput(${v})`);
    }
    for (const k of ["rx", "ry", "rz"]) ok(/type="text"/.test(html.match(new RegExp(`<input[^>]*id="move-${k}"[^>]*>`))?.[0] ?? ""), `#move-${k}`);
    ok(/for \(const el of moveTurnEls\) angleInput\(el\)/.test(src), "the move dialog's turns");
    ok(/if \(f\.angle\) angleInput\(input, f\.get\(\)\)/.test(src), "the properties' angle rows");
    ok(/if \(k\.kind === "angle"\) angleInput\(input, shownValue\(k\)\)/.test(src), "the dimension dialog's angle");
    ok(!/°\s*<input/.test(html), "no label says degrees: the button does");
}

console.log(`forge-angles.mjs: ok (${checks} checks)`);
