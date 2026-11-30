// Copied from the cadaclysm repository's web/angle-field.js (keep the two the same; the spec
// named below is in that repository).
//
// Angle fields: the value is always radians (the kernel's and the document's unit), while
// the person typing sees and types degrees unless they switch. Every angle input in the web
// apps goes through here (docs/superpowers/specs/2026-11-30-angles-in-radians-design.md,
// ruling 14):
//
// - a unit button beside the field, `°` or `rad`, degrees by default;
// - in degrees the field shows the radians as degrees and a number typed is degrees, turned
//   into radians when it is committed; switching shows the same angle in the other unit and
//   never changes the value;
// - an `=expression` is the expression language's, whatever the button says: it is kept as
//   typed, a bare number in it is radians, and degrees are written `30 deg` or `deg(30)`. While
//   the field holds one, the button reads `fx` and is off, and its title says so;
// - the unit is one choice for every angle field on the site, remembered in localStorage
//   (`cadaclysm.angleUnit`): switching one field switches them all, on this page and the next.
//
// The pure parts (toText, fromText, the unit store) take no DOM, for the node tests.

export const RADIANS_PER_DEGREE = 0.017453292519943295;
export const UNITS = ["deg", "rad"];
const KEY = "cadaclysm.angleUnit";
const EVENT = "cadaclysm-angle-unit";

let current = null;

function storage() {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null; // storage may be off
    }
}

/** The angle unit the fields show and read: "deg" (the default) or "rad". */
export function angleUnit() {
    if (current) return current;
    const kept = storage()?.getItem(KEY);
    current = UNITS.includes(kept) ? kept : "deg";
    return current;
}

/** Sets the unit for every angle field, remembers it, and tells the fields on this page. */
export function setAngleUnit(unit) {
    if (!UNITS.includes(unit)) throw new Error(`an angle unit is "deg" or "rad", not ${JSON.stringify(unit)}`);
    current = unit;
    try {
        storage()?.setItem(KEY, unit);
    } catch {
        /* storage may be full or off: the page still switches */
    }
    globalThis.dispatchEvent?.(new CustomEvent(EVENT, { detail: unit }));
}

/** Calls `f(unit)` whenever the unit changes; returns the function that stops it. */
export function onAngleUnit(f) {
    const h = (e) => f(e.detail);
    globalThis.addEventListener?.(EVENT, h);
    // Another tab of the site switched.
    const s = (e) => {
        if (e.key === KEY && UNITS.includes(e.newValue)) {
            current = e.newValue;
            f(current);
        }
    };
    globalThis.addEventListener?.("storage", s);
    return () => {
        globalThis.removeEventListener?.(EVENT, h);
        globalThis.removeEventListener?.("storage", s);
    };
}

/** Whether a field's text is an expression rather than a number. */
export function isExpression(text) {
    return typeof text === "string" && text.trim().startsWith("=");
}

/** A number for a person: at most 10 significant digits, no trailing zeros, no `-0`. */
function shown(v) {
    if (!Number.isFinite(v)) return String(v);
    const r = Number(v.toPrecision(10));
    return String(Object.is(r, -0) ? 0 : r);
}

/**
 * A field's value (radians, or an `=expression`, or empty) as the field shows it in `unit`.
 * An expression is shown as it is, whatever the unit.
 */
export function toText(value, unit = angleUnit()) {
    if (value === null || value === undefined || value === "") return "";
    if (typeof value === "string") {
        if (isExpression(value)) return value;
        const n = Number(value);
        if (!Number.isFinite(n)) return value;
        value = n;
    }
    return shown(unit === "deg" ? value / RADIANS_PER_DEGREE : value);
}

/**
 * A read-only angle (radians) as a page shows it in `unit`, with the unit: `30°` or
 * `0.524 rad`. `decimals` fixes the places after the point (in radians two more, so the two
 * read alike); without it, three significant figures. Nothing to show is `–`.
 */
export function angleText(radians, { decimals = null, unit = angleUnit() } = {}) {
    const r = Number(radians);
    if (radians === null || radians === undefined || radians === "" || !Number.isFinite(r)) return "–";
    const v = unit === "deg" ? r / RADIANS_PER_DEGREE : r;
    const s = decimals === null ? shown(Number(v.toPrecision(3))) : v.toFixed(unit === "deg" ? decimals : decimals + 2).replace(/^-(0\.?0*)$/, "$1");
    return unit === "deg" ? `${s}°` : `${s} rad`;
}

/**
 * What a person typed in `unit`, as the value to store: `{value}` with radians for a number,
 * `{value}` with the text for an `=expression` (the language's units, never converted),
 * `{value: null}` for an empty field, `{error}` for anything else.
 */
export function fromText(text, unit = angleUnit()) {
    const t = String(text ?? "").trim();
    if (t === "") return { value: null };
    if (isExpression(t)) return { value: t };
    // A trailing unit typed by hand wins over the button: `30°`, `30 deg`, `0.5 rad`.
    const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(°|deg|rad)?$/i.exec(t);
    if (!m) return { error: `\`${t}\` is not an angle: a number, or an =expression (radians; \`30 deg\` for degrees)` };
    const n = Number(m[1]);
    const said = m[2]?.toLowerCase();
    const u = said === "rad" ? "rad" : said ? "deg" : unit;
    return { value: u === "deg" ? n * RADIANS_PER_DEGREE : n };
}

/** The unit button's label and title for a field showing `text` in `unit`. */
export function buttonState(text, unit = angleUnit()) {
    if (isExpression(text)) {
        return {
            label: "fx",
            disabled: true,
            title: "An expression keeps its own units: a bare number is radians, write 30 deg or deg(30) for degrees",
        };
    }
    return unit === "deg"
        ? { label: "°", disabled: false, title: "Degrees: the angle is stored in radians. Click for radians" }
        : { label: "rad", disabled: false, title: "Radians. Click for degrees" };
}

/**
 * Wires `input` (a text input) as an angle field: a unit button after it, the display kept
 * in the current unit. `get()` gives the stored value (radians, an expression or empty);
 * `set(value)` stores what was committed (on change). Returns `{refresh, button, dispose}`:
 * call `refresh()` after the stored value changes from elsewhere.
 */
export function angleField(input, { get, set, onError } = {}) {
    const doc = input.ownerDocument;
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "angle-unit";
    input.insertAdjacentElement("afterend", button);
    input.dataset.angle = "1";
    const paint = () => {
        const s = buttonState(input.value);
        button.textContent = s.label;
        button.disabled = s.disabled;
        button.title = s.title;
        if (!isExpression(input.value)) input.placeholder = angleUnit() === "deg" ? "degrees" : "radians";
    };
    const refresh = () => {
        input.value = toText(get ? get() : input.value);
        paint();
    };
    const commit = () => {
        const r = fromText(input.value);
        if (r.error) {
            onError?.(r.error);
            refresh();
            return;
        }
        set?.(r.value);
        refresh();
    };
    button.addEventListener("click", () => setAngleUnit(angleUnit() === "deg" ? "rad" : "deg"));
    input.addEventListener("change", commit);
    input.addEventListener("input", paint);
    const stop = onAngleUnit(refresh);
    refresh();
    return { refresh, button, dispose: () => { stop(); button.remove(); } };
}

/** For tests: forget the cached unit, so the next read goes to storage again. */
export function resetAngleUnitForTests() {
    current = null;
}
