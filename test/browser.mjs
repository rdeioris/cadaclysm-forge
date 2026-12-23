// The headless-Chrome check: the page served by scripts/serve.mjs, in a Chrome or Edge you
// have installed, driven over the DevTools protocol (Node's own WebSocket: no dependency).
// For each example asked: the page opens it, every body builds with no error, the bodies
// draw (a pick in the views lands on one), the STEP button -- offered once a closed solid is
// built -- downloads a STEP file with at least one solid in it (as many as the pins' `solids`
// where they have one), and nothing is logged as an
// error by the page or its worker. Then the snap check: in box-fillet's Top view, with real
// pointer events, a line drawn onto two of the box's corners lands on them exactly, grid
// snaps land on the step, Alt snaps nothing, a rectangle snaps onto another line's middle
// and the grid, a dragged corner follows the pointer, and Measure reads a box edge's length.
// Then the linked-parts check (on a package with document links; skipped on one without):
// a part file brought in, its body built and cut from a box, the linked-parts list showing
// it, an update to the part file's new version moving the body and the cut (undone and
// redone), and a STEP export of them; then a part holding a linked part of its own, its pin
// listed under it, checked and updated deep (undone), and a part that includes itself refused.
// Then the CAD part check (on a package that reads CAD files): an inch STEP file picked with
// the Insert part button, converted in the worker behind the progress dialog, its bodies
// ticked, in at its true size, cut from a box, checked, updated, undone, edited; a conversion
// cancelled; a mesh file refused; one nested in a part file updated deep. Then the Annotate check (on a package with PMI): a
// box's top face clicked, a datum and a flatness put on it with the dialog, kept through a cut
// and an undo, and written to a STEP file as AP242.
//
//     npm run test:browser                          # examples/box-fillet.json, the default backend
//     node test/browser.mjs --webgl2                # the WebGL2 fallback (?backend=webgl2)
//     node test/browser.mjs --example plate-peg --example cut-shell
//     node test/browser.mjs --all                   # every example
//     node test/browser.mjs --out test/out          # also a screenshot of each, and the STEP files
//     node test/browser.mjs --chrome <path to chrome or msedge>   (or the CHROME variable)
//     node test/browser.mjs --headed                # watch it
//     node test/browser.mjs --no-snap               # the examples alone, no snap check
//     node test/browser.mjs --no-sketch-tools       # no sketch pattern / mirror check
//     node test/browser.mjs --no-sketch-copy        # no sketch copy to plane / duplicate check
//     node test/browser.mjs --no-solid-tools        # no solid pattern / mirror check
//     node test/browser.mjs --no-move               # no Move/Copy check
//     node test/browser.mjs --no-sketch-move        # no Sketch › move check
//     node test/browser.mjs --no-ribbons            # no ribbon width check
//     node test/browser.mjs --no-airfoil            # no Sketch › airfoil check
//     node test/browser.mjs --no-expressions        # no expression field check
//     node test/browser.mjs --no-parameters         # no Parameters panel check
//     node test/browser.mjs --no-configurations     # no configurations (Parameters panel) check
//     node test/browser.mjs --no-param-history      # no parameter undo / load / duplicate / pattern check
//     node test/browser.mjs --no-sketch-expressions # no sketch dimension expression check
//     node test/browser.mjs --no-sketch-counts      # no live sketch pattern count check
//     node test/browser.mjs --no-constraint-list    # no sketch constraint list check
//     node test/browser.mjs --no-upgrade            # no old-file upgrade on load check
//     node test/browser.mjs --no-references         # no Alt-click reference to a body check
//     node test/browser.mjs --shots <dir>           # the references check also saves screenshots there
//     node test/browser.mjs --no-links              # nor the linked-parts check
//     node test/browser.mjs --no-cad                # nor the CAD part check
//     node test/browser.mjs --no-annotate           # nor the Annotate (PMI) check
//
// Needs `npm run setup` first. Exits 1 on the first example that fails.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const options = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const W = 1600, H = 1000;

function findChrome() {
    const given = options("--chrome")[0] ?? process.env.CHROME;
    if (given) return given;
    const candidates = process.platform === "win32"
        ? [process.env["PROGRAMFILES"], process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean).flatMap((d) => [
            join(d, "Google", "Chrome", "Application", "chrome.exe"), join(d, "Microsoft", "Edge", "Application", "msedge.exe")])
        : process.platform === "darwin"
            ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
                "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
            : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium",
                "/usr/bin/microsoft-edge"];
    const found = candidates.find((p) => existsSync(p));
    if (!found) throw new Error("no Chrome or Edge found: pass --chrome <path> or set CHROME");
    return found;
}

const freePort = () => new Promise((ok, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 60000) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await sleep(100);
    }
}

// ---- a DevTools connection: one WebSocket to the browser, flat sessions ------------------
class Cdp {
    constructor(url) {
        this.ws = new WebSocket(url);
        this.next = 0;
        this.waiting = new Map();
        this.handlers = [];
        this.ws.onmessage = ({ data }) => {
            const m = JSON.parse(data);
            if (m.id !== undefined) {
                const w = this.waiting.get(m.id);
                this.waiting.delete(m.id);
                if (m.error) w?.reject(new Error(`${w.method}: ${m.error.message}`)); else w?.resolve(m.result);
            } else for (const h of this.handlers) h(m);
        };
    }
    open() { return new Promise((ok, fail) => { this.ws.onopen = ok; this.ws.onerror = () => fail(new Error("DevTools connection failed")); }); }
    send(method, params = {}, sessionId) {
        const id = ++this.next;
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject, method }));
    }
    on(fn) { this.handlers.push(fn); }
    close() { this.ws.close(); }
}

async function launch(chrome, profile) {
    const flags = [`--user-data-dir=${profile}`, "--remote-debugging-port=0", `--window-size=${W},${H}`, "--no-first-run",
        "--no-default-browser-check", "--disable-extensions", "--enable-unsafe-webgpu", "--hide-scrollbars", "about:blank"];
    if (!flag("--headed")) flags.unshift("--headless=new");
    const child = spawn(chrome, flags, { stdio: "ignore" });
    const portFile = join(profile, "DevToolsActivePort");
    const text = await until("Chrome's DevTools port", () => existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n") && readFileSync(portFile, "utf8"), 30000);
    const [port, path] = text.trim().split("\n");
    return { child, url: `ws://127.0.0.1:${port}${path}` };
}

// ---- the forge in a fresh tab, an example loaded ------------------------------------------
// `{ send, evaluate, errors, done, downloads, backend, close }`: the tab's own DevTools calls,
// what its page and worker logged as errors, the downloads' states and folder.
async function openForge(cdp, base, name, { webgl2 }) {
    const errors = [];
    const downloads = mkdtempSync(join(tmpdir(), "forge-step-"));
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const sessions = new Set([sessionId]);
    const label = (s) => (s === sessionId ? "page" : "worker");
    const done = new Map();   // download guid -> state
    cdp.on((m) => {
        if (m.method === "Browser.downloadProgress") done.set(m.params.guid, m.params.state);
        if (!sessions.has(m.sessionId)) return;
        if (m.method === "Runtime.exceptionThrown") {
            const d = m.params.exceptionDetails;
            errors.push(`${label(m.sessionId)}: ${d.exception?.description ?? d.text}`);
        } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
            errors.push(`${label(m.sessionId)} console.error: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
        } else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") {
            errors.push(`${label(m.sessionId)} log: ${m.params.entry.text} ${m.params.entry.url ?? ""}`);
        } else if (m.method === "Target.attachedToTarget") {
            // The forge worker (and any other): its console and exceptions too.
            const s = m.params.sessionId;
            sessions.add(s);
            cdp.send("Runtime.enable", {}, s).catch(() => {});
            cdp.send("Log.enable", {}, s).catch(() => {});
            cdp.send("Runtime.runIfWaitingForDebugger", {}, s).catch(() => {});
        }
    });
    const send = (method, params) => cdp.send(method, params, sessionId);
    async function evaluate(expression) {
        const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(`${expression.slice(0, 60)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
        return r.result.value;
    }
    async function close() {
        await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
        // Chrome can hold the download folder a moment after the tab closes (EBUSY on Windows):
        // retried, and a folder left in the temp folder is no failure.
        try { rmSync(downloads, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* left behind */ }
    }
    try {
        await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
        await send("Runtime.enable");
        await send("Log.enable");
        await send("Page.enable");
        // In front, with focus: a background tab gets no animation frames, and the page draws on them.
        await send("Page.bringToFront");
        await send("Emulation.setFocusEmulationEnabled", { enabled: true });
        await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
        await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
        await send("Page.navigate", { url: `${base}/?test${webgl2 ? "&backend=webgl2" : ""}` });
        // The hook is installed once the first View is made.
        await until("the page's View", () => evaluate("!!window.__forgeTest"), 60000);
        const backend = await evaluate("window.__forgeTest.backend()");
        await evaluate(`(async () => { const text = await (await fetch("examples/${name}.json")).text(); await window.__forgeTest.load(text); })()`);
        return { send, evaluate, errors, done, downloads, backend, close };
    } catch (e) {
        await close();
        throw e;
    }
}

// ---- one example in a fresh tab ----------------------------------------------------------
async function checkExample(cdp, base, name, { webgl2, out, pins }) {
    const { send, evaluate, errors, done, downloads, backend, close } = await openForge(cdp, base, name, { webgl2 });
    try {
        const bodies = await evaluate("window.__forgeTest.bodies()");
        const status = await evaluate("window.__forgeTest.status()");
        if (status.error) throw new Error(`the status line says: ${status.text}`);
        // Every body built as the pins have it: an error exactly where the pin has one.
        const pinned = pins[`examples/${name}.json`]?.bodies ?? [];
        const failed = bodies.filter((b) => b.error !== null && !pinned.some((p) => p.id === b.id && p.error));
        if (failed.length) throw new Error(`bodies with errors: ${failed.map((b) => `${b.id} ${b.kind}: ${b.error}`).join("; ")}`);
        if (pinned.length && bodies.length !== pinned.length) throw new Error(`${bodies.length} bodies, the pins have ${pinned.length}`);
        const built = bodies.filter((b) => b.error === null);
        if (!built.length) throw new Error("no body built");
        if (built.some((b) => !b.faces)) throw new Error(`a body has no faces: ${JSON.stringify(built.find((b) => !b.faces))}`);
        // Drawn: framed (F, as a user frames), then the faces under the points of the views.
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, text: "f" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", windowsVirtualKeyCode: 70 });
        await sleep(500);
        // A grid of points in each view shown, finer until one lands on a body: a body may be
        // small beside the curves the framing takes in, or a sheet seen nearly edge on.
        const hits = await evaluate(`(async () => {
            const t = window.__forgeTest, rects = t.rects();
            for (const [nx, ny] of [[40, 25], [120, 75]]) {
                const hits = [];
                for (let v = 0; v < rects.length; v++) {
                    const [, , w, h] = rects[v];
                    if (w <= 0 || h <= 0) continue;
                    for (let gy = 1; gy < ny; gy++) for (let gx = 1; gx < nx; gx++) {
                        const hit = await t.pick(v, w * gx / nx, h * gy / ny);
                        if (hit) hits.push({ view: v, body: hit.body });
                    }
                }
                if (hits.length) return hits;
            }
            return [];
        })()`);
        const seen = new Set(hits.map((h) => h.body));
        if (!hits.length) throw new Error("no pick in any view landed on a body: nothing drawn");
        // The STEP download: the button, as a user clicks it. The page offers it once a solid is
        // built (a document of surfaces alone has none to write).
        let stepName = null, step = null, breps = 0;
        const solidBuilt = built.some((b) => b.closure?.closed);
        const offered = !(await evaluate(`document.getElementById("step").disabled`));
        if (offered !== solidBuilt) throw new Error(`the STEP button is ${offered ? "on" : "off"} with ${solidBuilt ? "a" : "no"} closed solid built`);
        if (offered) {
            await evaluate(`document.getElementById("step").click()`);
            await until("the STEP download", () => [...done.values()].includes("completed") && readdirSync(downloads).find((f) => /\.step$/i.test(f)), 120000);
            stepName = readdirSync(downloads).find((f) => /\.step$/i.test(f));
            step = readFileSync(join(downloads, stepName), "utf8");
            if (!step.startsWith("ISO-10303-21;")) throw new Error(`${stepName} is not a STEP file`);
            breps = (step.match(/MANIFOLD_SOLID_BREP/g) ?? []).length;
            // The pinned count where the pins have one (`solids`), at least one otherwise.
            const solids = pins[`examples/${name}.json`]?.solids;
            if (solids !== undefined && breps !== solids) throw new Error(`${stepName} has ${breps} solids, the pins have ${solids}`);
            if (breps < 1) throw new Error(`${stepName} has no solid`);
        }
        await sleep(300);   // late console errors
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        if (out) {
            mkdirSync(out, { recursive: true });
            await evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
            await sleep(500);
            const shot = await send("Page.captureScreenshot", { format: "png" });
            const png = join(out, `${name}${webgl2 ? "-webgl2" : ""}.png`);
            writeFileSync(png, Buffer.from(shot.data, "base64"));
            if (step) writeFileSync(join(out, `${name}${webgl2 ? "-webgl2" : ""}.step`), step);
        }
        console.log(`ok - ${name}: ${backend}, ${built.length} bod${built.length === 1 ? "y" : "ies"} built, ${seen.size} picked in the views (${hits.length} hits), ` +
            (step ? `${stepName} ${(step.length / 1024).toFixed(0)} KB with ${breps} solid${breps === 1 ? "" : "s"}` : "no closed solid, so no STEP offered"));
    } catch (e) {
        // What the page showed when it failed, beside the screenshots of those that passed.
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `${name}${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// ---- snapping, with real pointer events ------------------------------------------------
// box-fillet: a 20 mm box about the origin, its bottom edges filleted, so its top corners
// (+-10, +-10, 10) are sharp vertices -- what Top looks down on.
async function checkSnap(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    // Overlay CSS pixels to the page's, for Input.dispatchMouseEvent.
    const origin = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
    const at = async (p) => {
        const q = await evaluate(`window.__forgeTest.screenOf(0, ${JSON.stringify(p)})`);
        if (!q) throw new Error(`no pixel for ${JSON.stringify(p)} in Top`);
        return [origin[0] + q[0], origin[1] + q[1]];
    };
    const mouse = (type, [x, y], alt = false) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, modifiers: alt ? 1 : 0, pointerType: "mouse" });
    // A hover, a pause for the View's answer, a click: as a user aims and clicks.
    async function click(px, alt = false) {
        await mouse("mouseMoved", [px[0] - 6, px[1] - 6], alt);
        await mouse("mouseMoved", px, alt);
        await sleep(250);
        await mouse("mousePressed", px, alt);
        await mouse("mouseReleased", px, alt);
        await sleep(100);
    }
    const near = ([x, y]) => [x + 3, y - 2];   // a few pixels off: inside the snap's 10
    const lines = async () => (await evaluate("window.__forgeTest.items()")).filter((c) => c.kind === "line");
    // A two-click curve (a line, a rectangle) drawn with the tool's button: its shape.
    async function draw(kind, a, b, alt = false) {
        const ofKind = async () => (await evaluate("window.__forgeTest.items()")).filter((c) => c.kind === kind);
        const before = (await ofKind()).length;
        await evaluate(`document.querySelector("#ribbon-sketch [data-kind=${kind}]").click()`);
        await frame(); await sleep(300); await frame();
        await click(await a(), alt);
        await click(await b(), alt);
        await evaluate("window.__forgeTest.settled()");
        // Done, not still in hand: both clicks were the page's (a click off the view never reaches it).
        if (await evaluate(`document.querySelector("#ribbon-sketch [data-kind=${kind}]").getAttribute("aria-pressed")`) === "true") throw new Error(`the ${kind} is still being drawn after its second click`);
        const now = await ofKind();
        if (now.length !== before + 1) throw new Error(`${now.length - before} ${kind}s drawn, not one`);
        return now[now.length - 1].shape;
    }
    async function drawLine(a, b, alt = false) {
        const s = await draw("line", a, b, alt);
        return [[s.x0, s.y0], [s.x1, s.y1]];
    }
    const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
    const text = (p) => `(${p.map((v) => +v.toFixed(9)).join(", ")})`;
    try {
        // Top filling the area, framed.
        await evaluate(`document.querySelector('#viewbar [data-view="0"]').click()`);
        await frame(); await sleep(300);
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, text: "f" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", windowsVirtualKeyCode: 70 });
        await frame(); await sleep(500); await frame();
        await evaluate(`window.__forgeTest.snap({ on: true, kinds: { vertex: true, midpoint: true, centre: true, quadrant: true, edge: true, face: false, grid: false }, step: 10 })`);

        // 1. Measure: two corners of one top edge, 20 mm apart.
        await evaluate(`document.getElementById("measure").click()`);
        await frame();
        await click(near(await at([10, 10, 10])));
        await click(near(await at([10, -10, 10])));
        const status = await evaluate("window.__forgeTest.status()");
        if (status.error || !/^L 20 mm/.test(status.text)) throw new Error(`Measure says "${status.text}", not L 20 mm`);
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });

        // A pointer held still over a view while a curve tool is in hand asks the View once,
        // not again with every answer (a loop that froze the page on a real GPU).
        await evaluate(`document.querySelector("#ribbon-sketch [data-kind=line]").click()`);
        await frame(); await sleep(300);
        await mouse("mouseMoved", await at([30, 30, 0]));
        await sleep(200);
        const asks0 = await evaluate("window.__forgeTest.snapAsks()");
        await sleep(1000);
        const asks = (await evaluate("window.__forgeTest.snapAsks()")) - asks0;
        if (asks > 1) throw new Error(`a pointer held still asked the View for ${asks} snaps in a second`);
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await frame();

        // 2. Onto two corners: the ends are the corners' x and y.
        const [a, b] = await drawLine(async () => near(await at([10, 10, 10])), async () => near(await at([-10, 10, 10])));
        if (!same(a, [10, 10]) || !same(b, [-10, 10])) throw new Error(`the line onto the corners is ${text(a)} -> ${text(b)}, not (10, 10) -> (-10, 10)`);

        // 3. A curve end still wins: a line begun at the first line's end starts there exactly.
        const [c, cEnd] = await drawLine(async () => near(await at([-10, 10, 10])), async () => at([-22, 18, 0]));
        if (!same(c, b)) throw new Error(`a line begun at another's end starts at ${text(c)}, not ${text(b)}`);

        // 4. The grid alone, every 5 mm: clicks a hair off its crossings, away from the box, land on them.
        await evaluate(`window.__forgeTest.snap({ kinds: { vertex: false, midpoint: false, centre: false, quadrant: false, edge: false, face: false, grid: true }, step: 5 })`);
        const onGrid = (v) => Math.abs(v / 5 - Math.round(v / 5)) < 1e-6;
        const [g0, g1] = await drawLine(async () => at([25.12, -14.91, 0]), async () => at([34.9, -25.08, 0]));
        if (![...g0, ...g1].every(onGrid)) throw new Error(`grid snaps at ${text(g0)} -> ${text(g1)}, not on the 5 mm grid`);

        // 5. Alt: no snap -- a click by a corner stays off it.
        await evaluate(`window.__forgeTest.snap({ kinds: { vertex: true, midpoint: true, centre: true, quadrant: true, edge: true, grid: false } })`);
        const [h] = await drawLine(async () => near(await at([10, -10, 10])), async () => at([22, -18, 0]), true);
        if (same(h, [10, -10])) throw new Error("a click with Alt held snapped onto the corner");

        // 6. Onto another curve and the grid: a rectangle from the middle of the line drawn in 3
        // (-10, 10) -> about (-22, 18), off every grid crossing, to a crossing of a 5 mm grid.
        // The middle is the line's own, to the last digits (the View's float32 point is not).
        await evaluate(`window.__forgeTest.snap({ kinds: { vertex: false, midpoint: true, centre: false, quadrant: false, edge: false, grid: true }, step: 5 })`);
        const r = await draw("rect", async () => near(await at([-16, 14, 0])), async () => at([-30.12, 25.09, 0]));
        const mid = [(c[0] + cEnd[0]) / 2, (c[1] + cEnd[1]) / 2];
        const exact = (p, q) => Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9;
        if (!exact([r.x0, r.y0], mid) || !exact([r.x1, r.y1], [-30, 25])) throw new Error(`the rectangle is ${text([r.x0, r.y0])} -> ${text([r.x1, r.y1])}, not ${text(mid)} -> (-30, 25)`);

        // 7. A dragged corner follows the pointer, a few pixels at a time, and lets go on the
        // middle of the grid line drawn in 4, (25, -15) -> (35, -25): exactly (30, -20).
        await evaluate(`window.__forgeTest.snap({ kinds: { vertex: true, midpoint: true, centre: true, quadrant: true, edge: true, grid: false } })`);
        const from = await at([-30, 25, 0]), to = near(await at([30, -20, 0]));
        await mouse("mouseMoved", from);
        await sleep(150);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: from[0], y: from[1], button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
        const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 2);   // 2 px: inside the snap's 10, as a hand moves
        for (let k = 1; k <= steps; k++) {
            const q = [from[0] + (to[0] - from[0]) * k / steps, from[1] + (to[1] - from[1]) * k / steps];
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: q[0], y: q[1], button: "left", buttons: 1, pointerType: "mouse" });
            await sleep(16);
        }
        await sleep(300);
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to[0], y: to[1], button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
        await evaluate("window.__forgeTest.settled()");
        const rects = (await evaluate("window.__forgeTest.items()")).filter((c) => c.kind === "rect");
        const d = rects[rects.length - 1].shape;
        if (!exact([d.x1, d.y1], [30, -20])) throw new Error(`the dragged corner is at ${text([d.x1, d.y1])}, not (30, -20)`);

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `snap${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        console.log(`ok - snap: corners ${text(a)} ${text(b)}, a curve end first, grid ${text(g0)} ${text(g1)}, Alt off, rectangle ${text([r.x0, r.y0])} ${text([r.x1, r.y1])}, dragged to ${text([d.x1, d.y1])}, ${status.text}`);
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `snap${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// ---- the sketch tab's pattern and mirror, through the page's own buttons ----------------
// On a sketch of its own: a circle selected and Pattern pressed previews 6 copies about the
// origin at once; the dialog's count re-runs it (4, then 6); Esc rolls it all back (1 circle,
// the history as it was). Pressed again, OK keeps 6 circles as one commit. Mirror over the
// circle and a vertical line, the line clicked last: one circle more, across the line, one
// commit. `--out`: a picture of the pattern's dialog over the six-circle preview.
async function checkSketchCopies(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const settled = () => evaluate("window.__forgeTest.settled()");
    const key = async (k, code, vk) => {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    };
    const press = async (id) => { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(100); await settled(); };
    const field = async (id, v) => {
        await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(String(v))}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await sleep(100);
        await settled();
    };
    try {
        const S = await evaluate("window.__forgeTest.nextId()"), C = S + 1, L = S + 2;
        await evaluate(`window.__forgeTest.run({ op: "sketch", id: ${S}, mode: "offset", base: "top", offset: 30 })`);
        await evaluate(`window.__forgeTest.run({ op: "add", id: ${C}, kind: "circle", plane: ${S}, shape: { cx: 10, cy: 0, r: 3 } })`);
        await settled();
        const circles = async () => (await evaluate("window.__forgeTest.items()")).filter((c) => c.kind === "circle" && c.plane === S);
        const head0 = await evaluate("window.__forgeTest.headCount()");
        // Top filling the area: where the sketch is seen.
        await evaluate(`document.querySelector('#viewbar [data-view="0"]').click()`);
        await frame();

        // Pattern, then Esc: the preview, re-run by the count, rolled back whole.
        await evaluate(`window.__forgeTest.select([${C}])`);
        if (await evaluate(`document.getElementById("sketch-pattern").disabled`)) throw new Error("pattern is off with a circle selected");
        await press("sketch-pattern");
        if ((await circles()).length !== 6) throw new Error(`pattern previews ${(await circles()).length} circles, not 6`);
        await field("pattern-count", 4);
        if ((await circles()).length !== 4) throw new Error(`count 4 previews ${(await circles()).length} circles`);
        await field("pattern-count", 6);
        const six = await circles();
        if (six.length !== 6) throw new Error(`count 6 previews ${six.length} circles`);
        const radii = six.map((c) => Math.hypot(c.shape.cx, c.shape.cy));
        if (radii.some((r) => Math.abs(r - 10) > 1e-6)) throw new Error(`the copies are not 10 from the origin: ${radii.join(", ")}`);
        if (await evaluate(`document.getElementById("dialog").hidden`)) throw new Error("no dialog while the pattern previews");
        await key("Escape", "Escape", 27);
        await sleep(100); await settled();
        if ((await circles()).length !== 1) throw new Error(`Esc leaves ${(await circles()).length} circles, not 1`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0) throw new Error("Esc left a commit behind");

        // Pattern, then OK: one commit, six circles; a live pattern's group holding the five copies.
        await evaluate(`window.__forgeTest.select([${C}])`);
        await press("sketch-pattern");
        if ((await circles()).length !== 6) throw new Error(`pattern previews ${(await circles()).length} circles, not 6`);
        if (out) {
            mkdirSync(out, { recursive: true });
            await key("f", "KeyF", 70);
            await frame(); await sleep(500); await frame();
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `sketch-pattern${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        await press("dialog-ok");
        if ((await circles()).length !== 6) throw new Error(`OK keeps ${(await circles()).length} circles, not 6`);
        const head1 = await evaluate("window.__forgeTest.headCount()");
        if (head1 !== head0 + 1) throw new Error(`the pattern is ${head1 - head0} commits, not 1`);
        const groups = (await evaluate("window.__forgeTest.items()")).filter((c) => c.kind === "sketch_pattern" && c.plane === S);
        if (groups.length !== 1 || groups[0].instances?.length !== 5) throw new Error(`the pattern's group: ${JSON.stringify(groups)}`);
        const log = await evaluate("window.__forgeTest.history()");
        if (!JSON.stringify(log[0]).includes("sketch_pattern")) throw new Error(`the last commit is not the pattern: ${JSON.stringify(log[0]).slice(0, 200)}`);

        // Mirror: the circle and a vertical line, the line last; OK keeps one more circle.
        await evaluate(`window.__forgeTest.run({ op: "add", id: ${L}, kind: "line", plane: ${S}, shape: { x0: -20, y0: -20, x1: -20, y1: 20 } })`);
        await settled();
        const head2 = await evaluate("window.__forgeTest.headCount()");
        await evaluate(`window.__forgeTest.select([${C}, ${L}])`);
        await press("sketch-mirror");
        const mirrored = (await circles()).filter((c) => Math.abs(c.shape.cx + 50) < 1e-6 && Math.abs(c.shape.cy) < 1e-6);
        if ((await circles()).length !== 7 || mirrored.length !== 1) throw new Error(`mirror gives ${(await circles()).length} circles, ${mirrored.length} at (-50, 0)`);
        await press("dialog-ok");
        if ((await circles()).length !== 7) throw new Error(`OK keeps ${(await circles()).length} circles after the mirror, not 7`);
        if (await evaluate("window.__forgeTest.headCount()") !== head2 + 1) throw new Error("the mirror is not one commit");
        // Mirror and Esc: as it was.
        await evaluate(`window.__forgeTest.select([${C}, ${L}])`);
        await press("sketch-mirror");
        if ((await circles()).length !== 8) throw new Error(`a second mirror previews ${(await circles()).length} circles, not 8`);
        await key("Escape", "Escape", 27);
        await sleep(100); await settled();
        if ((await circles()).length !== 7) throw new Error(`Esc after a mirror leaves ${(await circles()).length} circles, not 7`);

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - sketch tools: pattern previews 6 / 4 / 6, Esc rolls back to 1, OK keeps 6 in one commit; mirror keeps one across the line, Esc rolls back");
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `sketch-tools${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// ---- Sketch › copy to plane and the browser's duplicate of a sketch ---------------------
// A circle on an offset sketch (Top, 30): the sketch row selected and Copy to plane pressed
// opens the session over a copy at once (offset 50); the dialog's offset typed as 36 runs it
// again; OK keeps two sketches, the second at 36 with one circle of the same radius, in one
// commit whose command is `sketch_copy`. Copied again and Esc: still two sketches, no
// commit. The browser's duplicate on the sketch row: a third sketch on the same plane, with
// its circle. `--out`: a picture of the copy dialog over a hexagon plate (a hexagon, six
// holes patterned round the origin, a rectangle) copied to offset 36, in Perspective.
async function checkSketchCopy(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const settled = () => evaluate("window.__forgeTest.settled()");
    const key = async (k, code, vk) => {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    };
    const press = async (id) => { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(100); await settled(); };
    const field = async (id, v) => {
        await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(String(v))}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await sleep(100);
        await settled();
    };
    const items = () => evaluate("window.__forgeTest.items()");
    const sketches = async () => (await items()).filter((c) => c.kind === "sketch");
    const on = async (s) => (await items()).filter((c) => c.plane === s && c.kind !== "image");
    try {
        const S = await evaluate("window.__forgeTest.nextId()"), C = S + 1;
        await evaluate(`window.__forgeTest.run({ op: "sketch", id: ${S}, mode: "offset", base: "top", offset: 30 })`);
        await evaluate(`window.__forgeTest.run({ op: "add", id: ${C}, kind: "circle", plane: ${S}, shape: { cx: 10, cy: 0, r: 3 } })`);
        await settled();
        const n0 = (await sketches()).length;
        const head0 = await evaluate("window.__forgeTest.headCount()");

        // Copy to plane, offset 36, OK: one commit, the copy at 36 with its circle.
        await evaluate(`window.__forgeTest.select([${S}])`);
        if (await evaluate(`document.getElementById("copy-sketch").disabled`)) throw new Error("copy to plane is off with a sketch selected");
        await press("copy-sketch");
        let copies = (await sketches()).filter((c) => c.id !== S && c.id > S);
        if (copies.length !== 1 || copies[0].offset !== 50) throw new Error(`copy to plane previews ${JSON.stringify(copies.map((c) => [c.id, c.offset]))}, not one at offset 50`);
        if (await evaluate(`document.getElementById("dialog").hidden`)) throw new Error("no dialog while the copy previews");
        const readout = await evaluate(`document.getElementById("copy-sketch-what").textContent`);
        if (!/· 1 curve$/.test(readout)) throw new Error(`the readout says ${JSON.stringify(readout)}`);
        await field("offset", 36);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 1) throw new Error("the session is not one commit while it is open");
        await press("dialog-ok");
        const all = await sketches();
        copies = all.filter((c) => c.id > C);
        if (all.length !== n0 + 1 || copies.length !== 1) throw new Error(`OK leaves ${all.length} sketches (${n0} before)`);
        const copy = copies[0];
        if (copy.mode !== "offset" || copy.base !== "top" || copy.offset !== 36) throw new Error(`the copy is on ${JSON.stringify([copy.mode, copy.base, copy.offset])}, not Top 36`);
        const circles = (await on(copy.id)).filter((c) => c.kind === "circle");
        if ((await on(copy.id)).length !== 1 || circles.length !== 1 || circles[0].shape.r !== 3) throw new Error(`the copy holds ${JSON.stringify(await on(copy.id))}`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 1) throw new Error("copy to plane is not one commit");
        const log = await evaluate("window.__forgeTest.history()");
        if (!JSON.stringify(log[0]).includes("sketch_copy")) throw new Error(`the last commit is not the copy: ${JSON.stringify(log[0]).slice(0, 200)}`);

        // Copied again, Esc: as it was.
        await evaluate(`window.__forgeTest.select([${S}])`);
        await press("copy-sketch");
        if ((await sketches()).length !== n0 + 2) throw new Error(`a second copy previews ${(await sketches()).length} sketches`);
        await key("Escape", "Escape", 27);
        await sleep(100); await settled();
        if ((await sketches()).length !== n0 + 1) throw new Error(`Esc leaves ${(await sketches()).length} sketches, not ${n0 + 1}`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 1) throw new Error("Esc left a commit behind");

        // The browser's duplicate on the sketch row: a third sketch on Top 30, with its circle.
        await evaluate(`window.__forgeTest.select([${S}])`);
        await press("duplicate");
        const third = (await sketches()).filter((c) => c.id !== S && c.id !== copy.id && c.id > C);
        if (third.length !== 1 || third[0].base !== "top" || third[0].offset !== 30) throw new Error(`duplicate gives ${JSON.stringify(third.map((c) => [c.id, c.base, c.offset]))}`);
        const dup = await on(third[0].id);
        if (dup.length !== 1 || dup[0].kind !== "circle" || dup[0].shape.r !== 3 || dup[0].shape.cx !== 10) throw new Error(`the duplicate holds ${JSON.stringify(dup)}`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 2) throw new Error("duplicate is not one commit");

        if (out) {
            // The hexagon plate copied to offset 36, the session open, in Perspective.
            const P = await evaluate("window.__forgeTest.nextId()");
            await evaluate(`window.__forgeTest.run({ op: "sketch", id: ${P}, mode: "offset", base: "top", offset: 0 })`);
            await evaluate(`window.__forgeTest.run({ op: "add", id: ${P + 1}, kind: "polygon", plane: ${P}, shape: { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 } })`);
            await evaluate(`window.__forgeTest.run({ op: "add", id: ${P + 2}, kind: "circle", plane: ${P}, shape: { cx: 80, cy: 0, r: 11 } })`);
            await evaluate(`window.__forgeTest.run({ op: "sketch_pattern", sketch: ${P}, ids: [${P + 2}], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [${[3, 4, 5, 6, 7, 8, 9].map((k) => P + k).join(", ")}] })`);
            await evaluate(`window.__forgeTest.run({ op: "add", id: ${P + 10}, kind: "rect", plane: ${P}, shape: { x0: -20, y0: -10, x1: 20, y1: 10 } })`);
            await settled();
            await evaluate(`document.querySelector('#viewbar [data-view="1"]').click()`);
            await evaluate(`window.__forgeTest.select([${P}])`);
            await press("copy-sketch");
            await field("offset", 36);
            await key("f", "KeyF", 70);
            await frame(); await sleep(500); await frame();
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `sketch-copy${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
            await press("dialog-ok");
            const plate = (await sketches()).filter((c) => c.id > P + 10);
            if (plate.length !== 1 || plate[0].offset !== 36 || (await on(plate[0].id)).length !== 10) throw new Error(`the plate's copy is ${JSON.stringify(plate)}`);
        }

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - sketch copy: copy to plane previews at 50, offset 36 re-runs it, OK keeps 2 sketches in one commit (sketch_copy); Esc rolls a second back; duplicate copies the sketch with its circle");
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `sketch-copy${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// Solid › pattern and Solid › mirror on a box: the session previews 5 instance items and the
// outline's group row, Esc leaves none and no commit; OK keeps them in one commit. Mirror
// across Right as a new body: 1 instance. The STEP of every body: one MANIFOLD_SOLID_BREP per
// solid, the instances each their own.
async function checkSolidCopies(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const settled = () => evaluate("window.__forgeTest.settled()");
    const key = async (k, code, vk) => {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    };
    const press = async (id) => { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(100); await settled(); };
    const breps = async () => {
        await evaluate("window.__forgeTest.select([])");
        const got = await evaluate(`window.__forgeTest.exportBase64("step")`);
        return got ? (Buffer.from(got.base64, "base64").toString("utf8").match(/MANIFOLD_SOLID_BREP/g) ?? []).length : 0;
    };
    try {
        await settled();
        // The example's own bodies hidden: the copies alone in the views (and the STEP).
        const own = (await evaluate("window.__forgeTest.bodies()")).map((b) => b.id);
        await evaluate(`window.__forgeTest.run({ op: "edit", items: ${JSON.stringify(own)}.map((id) => ({ id, hidden: true })) })`);
        await settled();
        const before = await breps();
        const B = await evaluate("window.__forgeTest.nextId()");
        await evaluate(`window.__forgeTest.run({ op: "primitive", id: ${B}, kind: "box", plane: "top", dims: [6, 6, 6] })`);
        await evaluate(`window.__forgeTest.run({ op: "set", id: ${B}, place: { offset: [40, 0, 0], turn: [0, 0, 0] } })`);
        await settled();
        const items = () => evaluate("window.__forgeTest.items()");
        const made = async () => (await items()).filter((c) => c.kind === "instance" || c.kind === "pattern");
        const head0 = await evaluate("window.__forgeTest.headCount()");

        // Pattern, then Esc: 5 instances and the group row previewed, rolled back whole.
        await evaluate(`window.__forgeTest.select([${B}])`);
        if (await evaluate(`document.getElementById("pattern").disabled`)) throw new Error("Solid › pattern is off with a box selected");
        await press("pattern");
        let now = await made();
        const insts = now.filter((c) => c.kind === "instance"), group = now.find((c) => c.kind === "pattern");
        if (insts.length !== 5 || !group) throw new Error(`pattern previews ${insts.length} instances and ${group ? "a" : "no"} group, not 5 and one`);
        const rowText = await evaluate(`document.querySelector('#curves li[data-id="${group.id}"] .name')?.textContent ?? null`);
        if (!rowText || !rowText.includes("6 × 1 body")) throw new Error(`the group row reads ${JSON.stringify(rowText)}`);
        const instRows = await evaluate(`${JSON.stringify(insts.map((c) => c.id))}.filter((id) => document.querySelector('#curves li[data-id="' + id + '"]')).length`);
        if (instRows !== 5) throw new Error(`${instRows} instance rows under the group, not 5`);
        await key("Escape", "Escape", 27);
        await sleep(100); await settled();
        if ((await made()).length) throw new Error(`Esc leaves ${(await made()).length} pattern items`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0) throw new Error("Esc left a commit behind");

        // Pattern, then OK: one commit, the instances built, each a box.
        await evaluate(`window.__forgeTest.select([${B}])`);
        await press("pattern");
        if ((await made()).filter((c) => c.kind === "instance").length !== 5) throw new Error("the second pattern does not preview 5 instances");
        if (out) {
            mkdirSync(out, { recursive: true });
            await key("f", "KeyF", 70);
            await frame(); await sleep(500); await frame();
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `solid-pattern${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        await press("dialog-ok");
        now = await made();
        if (now.filter((c) => c.kind === "instance").length !== 5) throw new Error(`OK keeps ${now.filter((c) => c.kind === "instance").length} instances, not 5`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 1) throw new Error("the pattern is not one commit");
        const bodies = await evaluate("window.__forgeTest.bodies()");
        const bad = bodies.filter((b) => b.kind === "instance" && (b.error !== null || b.faces !== 6));
        if (bad.length) throw new Error(`instances not built as boxes: ${JSON.stringify(bad)}`);

        // Mirror across Right as a new body: one instance, named "<box> mirror".
        const head1 = await evaluate("window.__forgeTest.headCount()");
        await evaluate(`window.__forgeTest.select([${B}])`);
        await press("mirror");
        await press("dialog-ok");
        const mirrored = (await items()).filter((c) => c.kind === "instance" && / mirror$/.test(c.name));
        if (mirrored.length !== 1) throw new Error(`mirror makes ${mirrored.length} instances, not 1`);
        if (await evaluate("window.__forgeTest.headCount()") !== head1 + 1) throw new Error("the mirror is not one commit");
        const mb = (await evaluate("window.__forgeTest.bodies()")).find((b) => b.id === mirrored[0].id);
        if (!mb || mb.error !== null || !(Math.abs(mb.bounds.centre[0] + 40) < 1e-3)) throw new Error(`the mirror is not at x -40: ${JSON.stringify(mb)}`);

        // The STEP of all: the box, its 5 instances and its mirror each a solid of their own.
        const after = await breps();
        if (after !== before + 7) throw new Error(`the STEP has ${after} solids, not ${before} + 7`);

        // The group's eye hides the group and every instance.
        const kept = (await items()).find((c) => c.kind === "pattern" && c.type === "circular");
        await evaluate(`document.querySelector('#curves li[data-id="${kept.id}"] .eye').click()`);
        await sleep(100); await settled();
        const shown = (await items()).filter((c) => c.kind === "instance" && c.pattern === kept.id && !c.hidden);
        if (shown.length) throw new Error(`the group's eye leaves ${shown.length} instances shown`);

        // Mirror joined across Front (the box straddles it): one body, consuming the box --
        // the command asks the worker for the box's bounds and kind.
        await evaluate(`window.__forgeTest.select([${B}])`);
        await press("mirror");
        await evaluate(`(() => { document.querySelector('[data-solid-plane="front"]').click(); })()`);
        await sleep(100); await settled();
        await evaluate(`(() => { const el = document.getElementById("solid-operation"); el.value = "join"; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        await sleep(100); await settled();
        await press("dialog-ok");
        const joined = (await items()).filter((c) => c.kind === "mirror");
        if (joined.length !== 1 || joined[0].across !== "front" || joined[0].parts?.[0] !== B) throw new Error(`mirror join gives ${JSON.stringify(joined)}`);
        const jb = (await evaluate("window.__forgeTest.bodies()")).find((b) => b.id === joined[0].id);
        if (!jb || jb.error !== null || !jb.closure?.closed) throw new Error(`the mirror join did not build a closed solid: ${JSON.stringify(jb)}`);

        // A feature pattern: a plate's off-centre hole, 6 about Z -- the cut selected, then
        // "feature" in the dialog; the item takes the cut's place, one body with 4 holes.
        const P = await evaluate("window.__forgeTest.nextId()");
        for (const c of [{ op: "primitive", id: P, kind: "box", plane: "top", dims: [40, 40, 4] },
            { op: "primitive", id: P + 1, kind: "cylinder", plane: "top", dims: [2, 10] }, { op: "set", id: P + 1, place: { offset: [10, 0, -3], turn: [0, 0, 0] } },
            { op: "cut", id: P + 2, parts: [P, P + 1] }]) await evaluate(`window.__forgeTest.run(${JSON.stringify(c)})`);
        await settled();
        await evaluate(`window.__forgeTest.select([${P + 2}])`);
        await press("pattern");
        await evaluate(`document.querySelector('[data-solid-objects="feature"]').click()`);
        await sleep(100); await settled();
        await press("dialog-ok");
        const fp = (await items()).filter((c) => c.kind === "pattern_feature");
        if (fp.length !== 1 || fp[0].parts?.[0] !== P + 2) throw new Error(`the feature pattern gives ${JSON.stringify(fp)}`);
        const fb = (await evaluate("window.__forgeTest.figures()")).find((b) => b.id === fp[0].id);
        const want = 40 * 40 * 4 - 6 * Math.PI * 2 * 2 * 4;
        if (!fb || fb.error !== null || !(Math.abs(fb.volume - want) < 1e-3 * want)) throw new Error(`the feature pattern is not the plate less 6 holes (${want.toFixed(3)}): ${JSON.stringify(fb)}`);
        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log(`ok - solid tools: pattern previews 5 instances and the group row, Esc rolls back, OK keeps them in one commit; mirror makes 1; the STEP has ${after} solids (${before} + 7); the group's eye hides its instances; mirror join builds one solid; a feature pattern cuts 6 holes`);
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `solid-tools${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// ---- Solid › move, through the page's own button, key and picks --------------------------
// Two boxes of 4 at x 20 and x 40 selected: no manipulator; M opens the Move session with the
// manipulator at their box centre (30, 0, 2). Z° 90 and OK: one commit, one move chip, the
// boxes centred at (30, -10, 2) and (30, 10, 2). Esc in a fresh session changes nothing. Set
// pivot onto a corner (a vertex snap): the pivot readout is that corner. Point to point from a
// corner of box 1 to the same corner of box 2: box 1 lands on box 2. Copy: the originals
// stay, the copies move. Then six boxes in a ring (a box and its pattern): the session about
// their middle, and Set pivot onto a corner of one. The manipulator's look (F3), on the ring:
// the Z arc's grip hovered (the grab cursor), a drag of it about 50 degrees that steps to 45
// (and with Shift does not), the readout and the ghost boxes during it, a drag of the XY square
// (X and Y, never Z), and a click on the X arrow with 10 typed (Esc in the field does nothing).
// `--out`: those pictures (move-session.png, move-pivot.png, manipulator-new.png with the arc
// hovered, manipulator-drag.png mid-drag, manipulator-old.png in the older rings-only look).
// The ribbons: at the browser check's 1600 px and at 1920 px, every tab's ribbon fits its
// row (no button past the right edge, where a click lands outside the window); narrower
// (1280 px) a ribbon may overflow, but then its scroll arrows show and scrolling brings
// its last button into view.
async function checkRibbons(cdp, base, { webgl2 }) {
    const page = await openForge(cdp, base, "box-fillet", { webgl2 });
    try {
        const measure = () => page.evaluate(`(() => [...document.querySelectorAll(".ribbon")].map((r) => {
            const was = r.classList.contains("open");
            r.classList.add("open");
            const out = { id: r.id, scroll: r.scrollWidth, client: r.clientWidth, widest: [...r.querySelectorAll("button")].map((b) => [Math.round(b.getBoundingClientRect().width), (b.textContent || b.id).trim()]).sort((a, b) => b[0] - a[0]).slice(0, 8).map(([w, t]) => t + " " + w).join(", "), arrows: !!r.parentElement.querySelector(".ribbon-scroll:not([hidden])") && r.scrollWidth > r.clientWidth };
            if (!was) r.classList.remove("open");
            return out;
        }))()`);
        for (const width of [1600, 1920]) {
            await page.send("Emulation.setDeviceMetricsOverride", { width, height: H, deviceScaleFactor: 1, mobile: false });
            await sleep(200);
            const over = (await measure()).filter((r) => r.scroll > r.client);
            if (over.length) throw new Error(`at ${width} px: ${over.map((r) => `${r.id} is ${r.scroll} px wide in ${r.client} (widest: ${r.widest})`).join(", ")}`);
        }
        await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: H, deviceScaleFactor: 1, mobile: false });
        await sleep(200);
        await page.evaluate(`window.dispatchEvent(new Event("resize"))`);
        await sleep(100);
        const sketch = (await measure()).find((r) => r.id === "ribbon-sketch");
        if (sketch.scroll > sketch.client) {
            const shown = await page.evaluate(`(() => { const b = document.querySelector("#ribbon-sketch-right"); return !!b && !b.hidden && b.getBoundingClientRect().width > 0; })()`);
            if (!shown) throw new Error("at 1280 px the sketch ribbon overflows with no scroll arrow shown");
            await page.evaluate(`document.querySelector("#ribbon-sketch-right").click()`);
            await sleep(400);
            const inView = await page.evaluate(`(() => { const r = document.querySelector("#copy-sketch").getBoundingClientRect(); return r.right <= window.innerWidth && r.left >= 0; })()`);
            if (!inView) throw new Error("at 1280 px the scroll arrow does not bring copy to plane into view");
        }
        await page.send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
        if (page.errors.length) throw new Error(page.errors.join("; "));
        console.log("ok - ribbons fit at 1600 and 1920 px, and scroll at 1280");
    } finally {
        await page.close();
    }
}

async function checkMove(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const settled = () => evaluate("window.__forgeTest.settled()");
    const T = (expr) => evaluate(`window.__forgeTest.${expr}`);
    const key = async (k, code, vk) => {
        await evaluate("document.activeElement?.blur?.()");
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
        await sleep(100); await settled();
    };
    const press = async (id) => { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(100); await settled(); };
    const field = async (id, v) => {
        await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(String(v))}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await sleep(100); await settled();
    };
    const origin = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
    // A world point in the Perspective view, in page pixels.
    const at = async (p) => {
        const q = await T(`screenOf(1, ${JSON.stringify(p)})`);
        if (!q) throw new Error(`no pixel for ${JSON.stringify(p)} in Perspective`);
        return [origin[0] + q[0], origin[1] + q[1]];
    };
    const mouse = (type, [x, y]) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, pointerType: "mouse" });
    async function click(px) {
        await mouse("mouseMoved", [px[0] - 6, px[1] - 6]);
        await mouse("mouseMoved", px);
        await sleep(250);
        await mouse("mousePressed", px);
        await mouse("mouseReleased", px);
        await sleep(150);
        await settled();
    }
    const near = (a, b, tol = 1e-3) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= tol);
    const boxOf = async (id) => { const b = await T(`box(${id})`); if (!b) throw new Error(`#${id} has no box`); return b; };
    const centre = (b) => [0, 1, 2].map((k) => (b.lo[k] + b.hi[k]) / 2);
    const moveChips = () => evaluate(`document.querySelectorAll('#timeline-chips .chip use[href="#i-move"]').length`);
    const text = (p) => `(${p.map((v) => +v.toFixed(4)).join(", ")})`;
    try {
        await settled();
        const own = (await T("bodies()")).map((b) => b.id);
        await T(`run({ op: "edit", items: ${JSON.stringify(own)}.map((id) => ({ id, hidden: true })) })`);
        const B = await T("nextId()");
        for (const c of [{ op: "primitive", id: B, kind: "box", plane: "top", dims: [4, 4, 4] }, { op: "set", id: B, place: { offset: [20, 0, 0], turn: [0, 0, 0] } },
            { op: "primitive", id: B + 1, kind: "box", plane: "top", dims: [4, 4, 4] }, { op: "set", id: B + 1, place: { offset: [40, 0, 0], turn: [0, 0, 0] } }]) await T(`run(${JSON.stringify(c)})`);
        await settled();
        await T(`select([${B}, ${B + 1}])`);
        await key("f", "KeyF", 70);
        await frame(); await sleep(300); await frame();

        // Selected: no manipulator. M: the session, the manipulator at the box centre.
        if (await T("gizmo()")) throw new Error("two selected boxes show a manipulator outside the Move session");
        if (await evaluate(`document.getElementById("move").disabled`)) throw new Error("Solid › move is off with two boxes selected");
        await key("m", "KeyM", 77);
        let st = await T("moveState()");
        if (!st || !near(st.pivot, [30, 0, 2])) throw new Error(`M opens ${JSON.stringify(st)}, not a session with its pivot at (30, 0, 2)`);
        const g = await T("gizmo()");
        if (!g) throw new Error("the Move session shows no manipulator");
        const want = await T(`screenOf(${g.view}, [30, 0, 2])`);
        if (!near([g.centre[0] - origin[0], g.centre[1] - origin[1]], want, 1)) throw new Error(`the manipulator is at ${text(g.centre)}, the box centre at ${text(want)}`);
        const head0 = await T("headCount()"), chips0 = await moveChips();
        await field("move-rz", 90);
        await press("dialog-ok");
        if (await T("moveState()")) throw new Error("OK leaves the Move session open");
        if (await T("headCount()") !== head0 + 1) throw new Error(`the move is ${await T("headCount()") - head0} commits, not one`);
        if (await moveChips() !== chips0 + 1) throw new Error(`the move makes ${await moveChips() - chips0} move chips, not one`);
        const c1 = centre(await boxOf(B)), c2 = centre(await boxOf(B + 1));
        if (!near(c1, [30, -10, 2]) || !near(c2, [30, 10, 2])) throw new Error(`the boxes turned are centred at ${text(c1)} and ${text(c2)}, not (30, -10, 2) and (30, 10, 2)`);

        // Esc in a fresh session: nothing changed.
        const head1 = await T("headCount()");
        await T(`select([${B}, ${B + 1}])`);
        await key("m", "KeyM", 77);
        await field("move-x", 10);
        if (!near(centre(await boxOf(B)), [40, -10, 2])) throw new Error(`X 10 previews box 1 at ${text(centre(await boxOf(B)))}, not (40, -10, 2)`);
        await key("Escape", "Escape", 27);
        if (await T("moveState()")) throw new Error("Esc leaves the Move session open");
        if (await T("headCount()") !== head1) throw new Error("Esc left a commit behind");
        if (!near(centre(await boxOf(B)), c1)) throw new Error(`Esc leaves box 1 at ${text(centre(await boxOf(B)))}`);

        // A drag of the X arrow: its slide is the dialog's X, both boxes moved, no commit until OK.
        // Ctrl-click on the centre arms Set pivot; Esc puts the pick down, Esc again cancels.
        await T(`select([${B}, ${B + 1}])`);
        await key("m", "KeyM", 77);
        const g3 = await T("gizmo()");
        const tip = g3.axes.find((a) => a.name === "X").tip, dir = [tip[0] - g3.centre[0], tip[1] - g3.centre[1]];
        const len = Math.hypot(...dir), to = [tip[0] + dir[0] / len * 60, tip[1] + dir[1] / len * 60];
        await mouse("mouseMoved", tip);
        await sleep(100);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: tip[0], y: tip[1], button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
        for (let k = 1; k <= 20; k++) {
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: tip[0] + (to[0] - tip[0]) * k / 20, y: tip[1] + (to[1] - tip[1]) * k / 20, button: "left", buttons: 1, pointerType: "mouse" });
            await sleep(16);
        }
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to[0], y: to[1], button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
        await sleep(200); await settled();
        st = await T("moveState()");
        if (!(st.by[0] > 1) || Math.abs(st.by[1]) > 1e-6 || Math.abs(st.by[2]) > 1e-6) throw new Error(`a drag along X gives by ${text(st.by)}`);
        const typed = Number(await evaluate(`document.getElementById("move-x").value`));
        if (Math.abs(typed - st.by[0]) > 1e-3) throw new Error(`the drag's X ${st.by[0]} shows as ${typed}`);
        if (!near(centre(await boxOf(B + 1)), [c2[0] + st.by[0], c2[1], c2[2]])) throw new Error(`the drag left box 2 at ${text(centre(await boxOf(B + 1)))}`);
        if (await T("headCount()") !== head1 + 1) throw new Error("a drag in the session is not the session's one command");
        const g4 = await T("gizmo()");
        await mouse("mouseMoved", g4.centre);
        await sleep(100);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: g4.centre[0], y: g4.centre[1], button: "left", buttons: 1, clickCount: 1, modifiers: 2, pointerType: "mouse" });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: g4.centre[0], y: g4.centre[1], button: "left", buttons: 0, clickCount: 1, modifiers: 2, pointerType: "mouse" });
        await sleep(100); await settled();
        if ((await T("moveState()"))?.picking !== "pivot") throw new Error("Ctrl-click on the manipulator's centre does not arm Set pivot");
        await key("Escape", "Escape", 27);
        if ((await T("moveState()"))?.picking !== null) throw new Error("Esc does not put the pivot's pick down");
        await key("Escape", "Escape", 27);
        if (await T("headCount()") !== head1) throw new Error("Esc after a drag left a commit behind");
        if (!near(centre(await boxOf(B)), c1)) throw new Error(`Esc after a drag leaves box 1 at ${text(centre(await boxOf(B)))}`);

        // Set pivot onto a vertex snap: the readout is that corner, the manipulator there.
        await T(`snap({ on: true, kinds: { vertex: true, midpoint: false, centre: false, quadrant: false, edge: false, face: false, grid: false } })`);
        await T(`select([${B}])`);
        await key("m", "KeyM", 77);
        await press("move-pivot-set");
        if ((await T("moveState()")).picking !== "pivot") throw new Error("set does not arm the pivot's pick");
        const corner = [32, -8, 4];
        const cp = await at(corner);
        await click([cp[0] + 3, cp[1] - 2]);
        st = await T("moveState()");
        if (!near(st.pivot, corner, 1e-6)) throw new Error(`the pivot set onto the corner ${text(corner)} is ${text(st.pivot)}`);
        const readout = await evaluate(`document.getElementById("move-pivot").textContent`);
        if (!/^32, -8, 4$/.test(readout)) throw new Error(`the pivot readout says ${JSON.stringify(readout)}`);
        const g2 = await T("gizmo()");
        const want2 = await T(`screenOf(${g2.view}, ${JSON.stringify(corner)})`);
        if (!near([g2.centre[0] - origin[0], g2.centre[1] - origin[1]], want2, 1)) throw new Error("the manipulator did not go to the pivot");
        await key("Escape", "Escape", 27);

        // Point to point: box 1's corner onto box 2's: box 1 lands on box 2.
        await T(`select([${B}])`);
        await key("m", "KeyM", 77);
        await evaluate(`document.querySelector('[data-move-type="points"]').click()`);
        await sleep(100); await settled();
        if ((await T("moveState()")).picking !== "from") throw new Error("point to point does not arm its first pick");
        const fp = await at(corner);
        await click([fp[0] + 3, fp[1] - 2]);
        const tp = await at([32, 12, 4]);
        await click([tp[0] + 3, tp[1] - 2]);
        st = await T("moveState()");
        if (!near(st.by, [0, 20, 0], 1e-6)) throw new Error(`point to point gives by ${text(st.by)}, not (0, 20, 0)`);
        await press("dialog-ok");
        if (!near(centre(await boxOf(B)), c2)) throw new Error(`box 1 lands at ${text(centre(await boxOf(B)))}, not on box 2 at ${text(c2)}`);

        // Copy: the originals stay, the copies move.
        await T(`select([${B}, ${B + 1}])`);
        await key("m", "KeyM", 77);
        await evaluate(`(() => { const el = document.getElementById("move-copy"); el.checked = true; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        await sleep(100); await settled();
        await field("move-z", 50);
        await press("dialog-ok");
        const copies = (await T("bodies()")).filter((b) => / copy$/.test(b.name));
        if (copies.length !== 2) throw new Error(`copy makes ${copies.length} copies, not 2`);
        if (!near(centre(await boxOf(B + 1)), c2)) throw new Error("copy moved an original");
        for (const c of copies) { const z = centre(await boxOf(c.id))[2]; if (!near([z], [52])) throw new Error(`a copy is at z ${z}, not 52`); }

        // Six boxes in a ring (a box and its pattern), the session over them: the pictures.
        await T(`run({ op: "edit", items: ${JSON.stringify([B, B + 1, ...copies.map((c) => c.id)])}.map((id) => ({ id, hidden: true })) })`);
        const R = await T("nextId()");
        await T(`run({ op: "primitive", id: ${R}, kind: "box", plane: "top", dims: [6, 6, 10] })`);
        await T(`run({ op: "set", id: ${R}, place: { offset: [30, 0, 0], turn: [0, 0, 0] } })`);
        await T(`run({ op: "pattern", id: ${R + 1}, sources: [${R}], type: "circular", axis: "z", count: 6, instances: [${R + 2}, ${R + 3}, ${R + 4}, ${R + 5}, ${R + 6}] })`);
        await settled();
        await T(`select([${R}, ${R + 1}])`);
        await key("f", "KeyF", 70);
        await key("m", "KeyM", 77);
        st = await T("moveState()");
        if (!st || st.ids.length !== 6 || !near(st.pivot, [0, 0, 5], 1e-3)) throw new Error(`the ring's session is ${JSON.stringify(st)}, not 6 bodies about (0, 0, 5)`);
        await frame(); await sleep(500); await frame();
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `move-session${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        await press("move-pivot-set");
        const ring = [33, 3, 10];
        const rp = await at(ring);
        await click([rp[0] + 3, rp[1] - 2]);
        st = await T("moveState()");
        if (!near(st.pivot, ring, 1e-6)) throw new Error(`the ring's pivot set onto ${text(ring)} is ${text(st.pivot)}`);
        await frame(); await sleep(300); await frame();
        if (out) {
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `move-pivot${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        await key("Escape", "Escape", 27);
        await sleep(300);

        // The look: arrows, plane squares, quarter arcs.
        const shoot = async (name) => {
            if (!out) return;
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `${name}${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        };
        const openRing = async () => { await T(`select([${R}, ${R + 1}])`); await key("m", "KeyM", 77); await frame(); await sleep(200); await frame(); };
        const dragAlong = async (from, path, { modifiers = 0, mid = null } = {}) => {
            await mouse("mouseMoved", from);
            await sleep(100);
            await send("Input.dispatchMouseEvent", { type: "mousePressed", x: from[0], y: from[1], button: "left", buttons: 1, clickCount: 1, modifiers, pointerType: "mouse" });
            for (const q of path) {
                await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: q[0], y: q[1], button: "left", buttons: 1, modifiers, pointerType: "mouse" });
                await sleep(16);
            }
            const during = mid ? await mid() : null;
            const end = path.at(-1);
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: end[0], y: end[1], button: "left", buttons: 0, clickCount: 1, modifiers, pointerType: "mouse" });
            await sleep(200); await settled();
            return during;
        };
        // Round the Z arc about the pivot (0, 0, 5), from its grip (45 degrees) to 95: 50 degrees.
        const zTurn = async (modifiers, mid) => {
            const gz = await T("gizmo()");
            const grip = gz.arcs.find((a) => a.name === "Z")?.grip;
            if (!grip) throw new Error(`the ring's manipulator has no Z arc: ${JSON.stringify(gz)}`);
            const path = [];
            for (let k = 1; k <= 20; k++) { const t = (45 + 50 * k / 20) * Math.PI / 180; path.push(await at([10 * Math.cos(t), 10 * Math.sin(t), 5])); }
            return dragAlong(grip, path, { modifiers, mid });
        };
        await openRing();
        const g5 = await T("gizmo()");
        if (!g5.arcs?.length || !g5.planes?.length) throw new Error(`the session's manipulator has no arcs or squares: ${JSON.stringify(g5)}`);
        const zGrip = g5.arcs.find((a) => a.name === "Z").grip;
        await mouse("mouseMoved", [zGrip[0] - 20, zGrip[1] - 20]);
        await mouse("mouseMoved", zGrip);
        await sleep(100); await frame();
        const cursor = await evaluate(`document.getElementById("overlay").style.cursor`);
        const look = await T("manipulatorState()");
        if (cursor !== "grab" || look.hover !== "rotate Z") throw new Error(`over the Z arc's grip the cursor is ${cursor} and the hover ${look.hover}, not grab and rotate Z`);
        await frame(); await sleep(300); await frame();
        await shoot("manipulator-new");
        await T("oldLook(true)");
        await frame(); await sleep(300); await frame();
        await shoot("manipulator-old");
        await T("oldLook(false)");
        await frame();
        // The Z arc dragged 50 degrees, snapping on: 45, in 15-degree steps.
        await T("snap({ on: true })");
        const during = await zTurn(0, async () => { await frame(); await sleep(200); await frame(); await shoot("manipulator-drag"); return T("manipulatorState()"); });
        st = await T("moveState()");
        // The session's turn is radians, as every angle the page holds.
        if (Math.abs(st.turn[2] - Math.PI / 4) > 1e-6 || Math.abs(st.turn[0]) > 1e-6 || Math.abs(st.turn[1]) > 1e-6) throw new Error(`the Z arc dragged 50 degrees gives turn ${text(st.turn)}, not (0, 0, pi/4)`);
        if (during.readout !== "Z 45°") throw new Error(`the readout during the drag says ${JSON.stringify(during.readout)}, not "Z 45°"`);
        if (during.ghosts !== 6) throw new Error(`the drag shows ${during.ghosts} ghost boxes, not 6`);
        if ((await T("manipulatorState()")).readout !== null) throw new Error("the readout stays after the drag");
        await key("Escape", "Escape", 27);
        // With Shift: free of the steps.
        await openRing();
        await zTurn(8, null);
        st = await T("moveState()");
        const free = st.turn[2] * 180 / Math.PI;
        if (Math.abs(free) < 1 || Math.abs(free / 15 - Math.round(free / 15)) < 0.05) throw new Error(`the Z arc dragged with Shift gives ${free} degrees, a step of 15`);
        await key("Escape", "Escape", 27);
        // The XY square: X and Y, never Z.
        await openRing();
        const sq = (await T("gizmo()")).planes.find((p) => p.name === "Z")?.centre;
        if (!sq) throw new Error("no XY square on the ring's manipulator");
        const p0 = await at([0, 0, 5]), p1 = await at([16, 14, 5]);
        const sqPath = [];
        for (let k = 1; k <= 20; k++) sqPath.push([sq[0] + (p1[0] - p0[0]) * k / 20, sq[1] + (p1[1] - p0[1]) * k / 20]);
        await dragAlong(sq, sqPath);
        st = await T("moveState()");
        if (st.by[0] === 0 || st.by[1] === 0 || st.by[2] !== 0) throw new Error(`a drag of the XY square gives by ${text(st.by)}`);
        await key("Escape", "Escape", 27);
        // A click on the X arrow: a field; 10 and Enter moves the bodies 10 along X.
        await openRing();
        const before = centre(await boxOf(R));
        const typeAt = async (name, typed, enter) => {
            const tip = (await T("gizmo()")).axes.find((a) => a.name === name).tip;
            await click(tip);
            const label = await evaluate(`document.querySelector(".move-typed")?.dataset.label ?? null`);
            const focused = await evaluate(`document.activeElement?.closest?.(".move-typed") ? document.activeElement.value : null`);
            if (label !== name || focused !== "") throw new Error(`a click on the ${name} arrow opens ${JSON.stringify(label)} with ${JSON.stringify(focused)} focused, not an empty ${name} field`);
            await send("Input.insertText", { text: typed });
            const [k, vk] = enter ? ["Enter", 13] : ["Escape", 27];
            await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: vk });
            await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk });
            await sleep(150); await settled();
            if (await evaluate(`!!document.querySelector(".move-typed")`)) throw new Error(`the ${name} field stays after ${k}`);
        };
        await typeAt("Y", "5", false);
        st = await T("moveState()");
        if (!st || !near(st.by, [0, 0, 0], 0)) throw new Error(`Esc in the typed field changed the session: ${JSON.stringify(st)}`);
        await typeAt("X", "10", true);
        st = await T("moveState()");
        if (!near(st.by, [10, 0, 0], 1e-9)) throw new Error(`X 10 typed gives by ${text(st.by)}`);
        if (Number(await evaluate(`document.getElementById("move-x").value`)) !== 10) throw new Error("the dialog's X does not read 10");
        const after = centre(await boxOf(R));
        if (!near(after, [before[0] + 10, before[1], before[2]])) throw new Error(`X 10 typed leaves the box at ${text(after)}, from ${text(before)}`);
        await key("Escape", "Escape", 27);
        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log(`ok - move: no manipulator on a selection; M at the box centre; Z° 90 one commit and one chip, the boxes at ${text(c1)} ${text(c2)}; Esc restores; Set pivot onto ${text(corner)}; point to point lands box 1 on box 2; copy keeps the originals; the ring's session about (0, 0, 5); the Z arc's grip grabs, steps to 45 (Shift ${+free.toFixed(2)}) with the readout and 6 ghosts; the XY square stays in Z; X 10 typed`);
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `move${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// ---- Sketch › move, through the page's key ------------------------------------------------
// A circle on a sketch selected: no manipulator; M opens Sketch › move with one; X 10 and OK:
// the circle's centre 10 over, one commit, and no chip of its own (its sketch's chip covers
// it). Esc in a fresh session changes nothing. On a constrained sketch -- a line coincident
// with the end of a fixed line -- a move keeps the coincidence or says why not and keeps
// nothing, as a drag of the block does. Copy of a dimensioned circle and a line tangent to it:
// the copies take their records along and stay tangent where they land.
async function checkSketchMove(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const T = (expr) => evaluate(`window.__forgeTest.${expr}`);
    const key = async (k, code, vk) => {
        await evaluate("document.activeElement?.blur?.()");
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
        await sleep(100); await settled();
    };
    const press = async (id) => { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(100); await settled(); };
    const field = async (id, v) => {
        await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(String(v))}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await sleep(100); await settled();
    };
    const item = async (id) => (await T("items()")).find((c) => c.id === id);
    const chips = () => evaluate(`document.querySelectorAll('#timeline-chips .chip').length`);
    const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
    try {
        await settled();
        const S = await T("nextId()");
        for (const c of [{ op: "sketch", id: S, mode: "offset", base: "top", offset: 0 },
            { op: "add", id: S + 1, kind: "circle", plane: S, shape: { cx: 0, cy: 0, r: 5 } }]) await T(`run(${JSON.stringify(c)})`);
        await settled();
        await T(`select([${S + 1}])`);
        if (await T("gizmo()")) throw new Error("a selected circle shows a manipulator outside Sketch › move");
        if (await evaluate(`document.getElementById("sketch-move").disabled`)) throw new Error("Sketch › move is off with a circle selected");
        const head0 = await T("headCount()"), chips0 = await chips();
        await key("m", "KeyM", 77);
        let st = await T("sketchMoveState()");
        // The pivot: the middle of the circle's handles' box -- its centre and its rim handle (5, 0).
        if (!st || st.ids.length !== 1 || st.pivot2[0] !== 2.5 || st.pivot2[1] !== 0) throw new Error(`M opens ${JSON.stringify(st)}, not Sketch › move on the circle about (2.5, 0)`);
        if (!(await T("gizmo()"))) throw new Error("Sketch › move shows no manipulator");
        await field("sketch-move-x", 10);
        await press("dialog-ok");
        if (await T("sketchMoveState()")) throw new Error("OK leaves Sketch › move open");
        const circle = await item(S + 1);
        if (!near(circle.shape.cx, 10) || !near(circle.shape.cy, 0) || !near(circle.shape.r, 5)) throw new Error(`the circle moved is ${JSON.stringify(circle.shape)}, not centred at (10, 0)`);
        if (await T("headCount()") !== head0 + 1) throw new Error(`Sketch › move is ${await T("headCount()") - head0} commits, not one`);
        if (await chips() !== chips0) throw new Error(`Sketch › move adds ${await chips() - chips0} chips: its sketch's chip covers it`);
        const log = await T("history()");
        if (!/^forge: sketch_move/.test(log[0].message)) throw new Error(`the commit is ${log[0].message}, not a sketch_move`);

        // Esc: nothing changed.
        await T(`select([${S + 1}])`);
        await key("m", "KeyM", 77);
        await field("sketch-move-y", 7);
        if (!near((await item(S + 1)).shape.cy, 7)) throw new Error("Y 7 does not preview the circle 7 up");
        await key("Escape", "Escape", 27);
        if (await T("headCount()") !== head0 + 1 || !near((await item(S + 1)).shape.cy, 0)) throw new Error("Esc did not roll Sketch › move back");

        // A line held at its start to the end of a fixed line, moved 10 along x.
        const L1 = S + 2, L2 = S + 3;
        for (const c of [{ op: "add", id: L1, kind: "line", plane: S, shape: { x0: 0, y0: 20, x1: 10, y1: 20 } },
            { op: "add", id: L2, kind: "line", plane: S, shape: { x0: 10, y0: 20, x1: 20, y1: 30 } },
            { op: "edit", items: [{ id: S, constraints: [{ id: 1, kind: "fix", refs: [{ curve: L1, at: "start" }] }, { id: 2, kind: "fix", refs: [{ curve: L1, at: "end" }] },
                { id: 3, kind: "coincident", refs: [{ curve: L1, at: "end" }, { curve: L2, at: "start" }] }] }] }]) await T(`run(${JSON.stringify(c)})`);
        await settled();
        const head1 = await T("headCount()");
        await T(`select([${L2}])`);
        await key("m", "KeyM", 77);
        await field("sketch-move-x", 10);
        await press("dialog-ok");
        const l1 = (await item(L1)).shape, l2 = (await item(L2)).shape;
        if (!near(l1.x0, 0) || !near(l1.y0, 20) || !near(l1.x1, 10) || !near(l1.y1, 20)) throw new Error(`the fixed line moved: ${JSON.stringify(l1)}`);
        const status = await T("status()");
        const kept = near(l2.x0, 10, 1e-6) && near(l2.y0, 20, 1e-6);
        const said = status.error && (await T("headCount()")) === head1;
        if (!kept && !said) throw new Error(`the held line is ${JSON.stringify(l2)}, off the fixed line's end, and nothing was said (${status.text})`);
        const how = kept ? `keeps its start on the fixed line's end (its end at (${+l2.x1.toFixed(3)}, ${+l2.y1.toFixed(3)}))` : `is refused: ${status.text}`;

        // Copy: a circle held by a radius and a line tangent to it on top, copied 40 along x.
        // The sources stay; the copies stand 40 over with records of their own (the radius,
        // the tangency), and the line is still tangent.
        const C = S + 4, L = S + 5;
        const records = (await item(S)).constraints;
        for (const c of [{ op: "add", id: C, kind: "circle", plane: S, shape: { cx: 0, cy: -20, r: 3 } },
            { op: "add", id: L, kind: "line", plane: S, shape: { x0: -5, y0: -17, x1: 5, y1: -17 } },
            { op: "edit", items: [{ id: S, constraints: [...records, { id: 10, kind: "radius", refs: [{ curve: C, at: "curve" }], value: 3, driving: true },
                { id: 11, kind: "tangent", refs: [{ curve: C, at: "curve" }, { curve: L, at: "curve" }], driving: true }] }] }]) await T(`run(${JSON.stringify(c)})`);
        await settled();
        const before = new Set((await T("items()")).map((c) => c.id));
        await T(`select([${C}, ${L}])`);
        await key("m", "KeyM", 77);
        await evaluate(`(() => { const el = document.getElementById("sketch-move-copy"); el.checked = true; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        await sleep(100); await settled();
        await field("sketch-move-x", 40);
        await press("dialog-ok");
        // the copies: the new circle and line (the session's preview runs take ids of their own)
        const made = (await T("items()")).filter((c) => !before.has(c.id));
        const C2 = made.find((c) => c.kind === "circle")?.id, Lc = made.find((c) => c.kind === "line")?.id;
        const [c0, cc, lc] = [(await item(C))?.shape, (await item(C2))?.shape, (await item(Lc))?.shape];
        if (!c0 || !near(c0.cx, 0) || !near(c0.cy, -20)) throw new Error(`Copy moved the source circle: ${JSON.stringify(c0)}`);
        if (!cc || !lc || !near(cc.cx, 40, 1e-6) || !near(cc.cy, -20, 1e-6) || !near(cc.r, 3, 1e-6)) throw new Error(`the copies: ${JSON.stringify(made.map((c) => [c.id, c.kind, c.shape]))}`);
        const theirs = (await item(S)).constraints.filter((k) => k.refs.some((r) => r.curve === C2 || r.curve === Lc)).map((k) => k.kind).sort();
        if (JSON.stringify(theirs) !== JSON.stringify(["radius", "tangent"])) throw new Error(`the copies' records: ${JSON.stringify(theirs)}`);
        const gap = Math.abs((lc.x1 - lc.x0) * (lc.y0 - cc.cy) - (lc.x0 - cc.cx) * (lc.y1 - lc.y0)) / Math.hypot(lc.x1 - lc.x0, lc.y1 - lc.y0);
        if (!near(gap, 3, 1e-6)) throw new Error(`the copied line is ${gap} from the copied circle's centre, not tangent`);
        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log(`ok - sketch move: no manipulator on a selection; M, X 10, OK moves the circle to (10, 0) in one sketch_move commit, no chip of its own; Esc restores; a line held to a fixed line ${how}; Copy X 40 of a dimensioned circle and its tangent line leaves them and gives copies 40 over with their own radius and tangency`);
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `sketch-move${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// Sketch › airfoil in Top: the tool's click places a 2412's leading edge on a grid point; the
// session previews it (one commit while open) and re-runs it as the chord is typed; OK keeps one
// `airfoil` commit whose curve's ends meet. Then a surface over it and an extrusion: one solid,
// no error. A code that does not parse turns the field red and OK off; Esc rolls back.
async function checkAirfoil(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const settled = () => evaluate("window.__forgeTest.settled()");
    const key = async (k, code, vk) => {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    };
    const press = async (id) => { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(100); await settled(); };
    const field = async (id, v) => {
        await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(String(v))}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await sleep(100);
        await settled();
    };
    const origin = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
    const at = async (p) => {
        const q = await evaluate(`window.__forgeTest.screenOf(0, ${JSON.stringify(p)})`);
        if (!q) throw new Error(`no pixel for ${JSON.stringify(p)} in Top`);
        return [origin[0] + q[0], origin[1] + q[1]];
    };
    const mouse = (type, [x, y]) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, pointerType: "mouse" });
    async function click(px) {
        await mouse("mouseMoved", [px[0] - 6, px[1] - 6]);
        await mouse("mouseMoved", px);
        await sleep(250);
        await mouse("mousePressed", px);
        await mouse("mouseReleased", px);
        await sleep(100);
        await settled();
    }
    const airfoils = async () => (await evaluate("window.__forgeTest.items()")).filter((c) => c.kind === "nurbs" && c.airfoil);
    try {
        // Top filling the area, framed; the grid snap alone, every 10.
        await evaluate(`document.querySelector('#viewbar [data-view="0"]').click()`);
        await frame(); await sleep(300);
        await key("f", "KeyF", 70);
        await frame(); await sleep(500); await frame();
        await evaluate(`window.__forgeTest.snap({ on: true, kinds: { vertex: false, midpoint: false, centre: false, quadrant: false, edge: false, face: false, grid: true }, step: 10 })`);
        const head0 = await evaluate("window.__forgeTest.headCount()");

        // The tool, a click: the session previews a 2412 at the click, chord 50.
        const button = `document.querySelector("#ribbon-sketch [data-kind=airfoil]")`;
        if (!(await evaluate(`!!${button}`))) throw new Error("no airfoil button in the Sketch ribbon");
        await evaluate(`${button}.click()`);
        await frame(); await sleep(300);
        await click(await at([-40, -20, 0]));
        let made = await airfoils();
        if (made.length !== 1) throw new Error(`the click previews ${made.length} airfoils`);
        if (await evaluate(`document.getElementById("dialog").hidden`)) throw new Error("no dialog while the airfoil previews");
        const code = await evaluate(`document.getElementById("airfoil-code").value`);
        if (code !== "2412" || made[0].airfoil.code !== "2412" || made[0].airfoil.chord !== 50) throw new Error(`the preview is ${JSON.stringify(made[0].airfoil)}, the field ${code}`);
        const placed = made[0].airfoil.at;
        if (Math.hypot(placed[0] + 40, placed[1] + 20) > 1e-6) throw new Error(`the leading edge is at ${placed}, not the grid point (-40, -20)`);
        const fit = await evaluate(`document.getElementById("airfoil-fit").textContent`);
        if (!/^within [0-9.]+ mm$/.test(fit)) throw new Error(`the readout says ${JSON.stringify(fit)}`);
        // Typed chords re-run the one command.
        await field("airfoil-chord", 80);
        made = await airfoils();
        if (made.length !== 1 || made[0].airfoil.chord !== 80) throw new Error(`chord 80 previews ${JSON.stringify(made.map((c) => c.airfoil))}`);
        await field("airfoil-chord", 50);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 1) throw new Error("the session is not one commit while it is open");
        if (out) {
            await frame(); await sleep(300); await frame();
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `airfoil${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        await press("dialog-ok");
        made = await airfoils();
        if (made.length !== 1 || made[0].airfoil.chord !== 50) throw new Error(`OK keeps ${JSON.stringify(made.map((c) => c.airfoil))}`);
        const pts = made[0].shape.points;
        if (pts.length !== 32 || pts[0][0] !== pts[31][0] || pts[0][1] !== pts[31][1]) throw new Error(`the curve's ends do not meet: ${JSON.stringify([pts[0], pts[pts.length - 1]])}`);
        if (Math.abs(pts[0][0] - 10) > 1e-9 || Math.abs(pts[0][1] + 20) > 1e-9) throw new Error(`the trailing edge is at ${pts[0]}, not (10, -20)`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 1) throw new Error("the airfoil is not one commit");
        const log = await evaluate("window.__forgeTest.history()");
        if (!JSON.stringify(log[0]).includes("airfoil")) throw new Error(`the last commit is not the airfoil: ${JSON.stringify(log[0]).slice(0, 200)}`);

        // Selected, its rows are its meta's; a changed chord is one `set` that writes it again.
        const A = made[0].id;
        await evaluate(`window.__forgeTest.select([${A}])`);
        await sleep(100); await settled();
        if (await evaluate(`document.getElementById("airfoil-chord").value`) !== "50" || await evaluate(`document.querySelector('[data-for="airfoil"]').hidden`)) throw new Error("the selected airfoil's rows are not shown");
        await evaluate(`(() => { const el = document.getElementById("airfoil-chord"); el.value = "60"; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        await sleep(100); await settled();
        const edited = (await airfoils()).find((c) => c.id === A);
        if (edited?.airfoil.chord !== 60 || Math.abs(edited.shape.points[0][0] - 20) > 1e-9) throw new Error(`chord 60 on the selected airfoil gives ${JSON.stringify(edited?.airfoil)} ${JSON.stringify(edited?.shape.points[0])}`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 2) throw new Error("the re-edit is not one commit");

        // A surface over it, extruded 10: one solid.
        const S = await evaluate("window.__forgeTest.nextId()");
        await evaluate(`window.__forgeTest.run({ op: "surface", id: ${S}, loops: [[${A}]], plane: ${JSON.stringify(made[0].plane)} })`);
        await evaluate(`window.__forgeTest.run({ op: "solid", id: ${S + 1}, from: ${S}, height: 10 })`);
        await settled();
        const figures = await until("the extrusion's figures", async () => {
            const f = (await evaluate("window.__forgeTest.figures()")).find((b) => b.id === S + 1);
            return f && (f.volume !== null || f.error) ? f : null;
        });
        if (figures.kind !== "solid" || figures.error || !(figures.volume > 0)) throw new Error(`the extrusion is ${JSON.stringify(figures)}`);
        const solids = (await evaluate("window.__forgeTest.items()")).filter((c) => c.id > A && c.kind === "solid");
        if (solids.length !== 1) throw new Error(`${solids.length} solids made over the airfoil`);

        // A code that does not parse: red, OK off, nothing run; Esc: as it was.
        const head1 = await evaluate("window.__forgeTest.headCount()");
        await evaluate(`${button}.click()`);
        await frame(); await sleep(300);
        await click(await at([50, 0, 0]));
        if ((await airfoils()).length !== 2) throw new Error("the second airfoil does not preview");
        await field("airfoil-code", "12a");
        const red = await evaluate(`document.getElementById("airfoil-code").getAttribute("aria-invalid")`);
        const off = await evaluate(`document.getElementById("dialog-ok").disabled`);
        if (red !== "true" || !off) throw new Error(`a bad code: field invalid ${red}, OK disabled ${off}`);
        await key("Escape", "Escape", 27);
        await sleep(100); await settled();
        if ((await airfoils()).length !== 1) throw new Error(`Esc leaves ${(await airfoils()).length} airfoils`);
        if (await evaluate("window.__forgeTest.headCount()") !== head1) throw new Error("Esc left a commit behind");
        if (await evaluate(`document.getElementById("dialog-ok").disabled`)) throw new Error("OK stays disabled after the session");

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log(`ok - airfoil: a click places a 2412 (fit ${fit}), chord 80 then 50 re-run it, OK keeps one airfoil commit with its ends met; selected, chord 60 is one set; surface + extrude 10 make one solid; a bad code is red with OK off, Esc rolls back`);
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `airfoil${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// Expression fields: a box's rows take `name = value` (a parameter made and the field
// linked, one commit), an expression of it, and a text the kernel cannot read (the row red,
// the kernel's words in the status line, nothing changed).
async function checkExpressions(cdp, base, { webgl2 }) {
    const { evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const row = (label) => `[...document.querySelectorAll("#props label.row")].find((l) => l.firstChild.textContent === ${JSON.stringify(label)})`;
    const type = async (label, text) => {
        const ok = await evaluate(`(() => { const l = ${row(label)}; if (!l) return false; const el = l.querySelector("input"); el.focus(); el.value = ${JSON.stringify(text)};
            el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
        if (!ok) throw new Error(`no ${label} row`);
        await sleep(100);
        await settled();
    };
    const blur = () => evaluate("document.activeElement?.blur()");
    const shown = (label) => evaluate(`(() => { const l = ${row(label)}; return { value: l.querySelector("input").value, expr: l.classList.contains("expr"), invalid: l.querySelector("input").getAttribute("aria-invalid") === "true" }; })()`);
    try {
        const B = await evaluate("window.__forgeTest.nextId()");
        await evaluate(`window.__forgeTest.run({ op: "primitive", id: ${B}, kind: "box", plane: "top", dims: [20, 20, 20] })`);
        await settled();
        await evaluate(`window.__forgeTest.select([${B}])`);
        await sleep(100); await settled();
        const box = async () => (await evaluate("window.__forgeTest.items()")).find((c) => c.id === B);
        const head0 = await evaluate("window.__forgeTest.headCount()");

        // `w = 30` in width: the parameter, the width 30, linked; one commit.
        await type("width", "w = 30");
        await blur();
        let params = await evaluate("window.__forgeTest.params()");
        let b = await box();
        if (params.w !== 30) throw new Error(`w = 30 leaves the parameters ${JSON.stringify(params)}`);
        if (b.dims[0] !== 30 || b.exprs?.["dims.0"] !== "=w") throw new Error(`w = 30 leaves the box ${JSON.stringify({ dims: b.dims, exprs: b.exprs })}`);
        if (await evaluate("window.__forgeTest.headCount()") !== head0 + 1) throw new Error("w = 30 is not one commit");
        let w = await shown("width");
        if (w.value !== "30" || !w.expr) throw new Error(`the width row shows ${JSON.stringify(w)}`);

        // `w * 2` in depth: 60, linked.
        await type("depth", "w * 2");
        await blur();
        b = await box();
        if (b.dims[1] !== 60 || b.exprs?.["dims.1"] !== "=w * 2") throw new Error(`w * 2 leaves the box ${JSON.stringify({ dims: b.dims, exprs: b.exprs })}`);
        const d = await shown("depth");
        if (d.value !== "60" || !d.expr) throw new Error(`the depth row shows ${JSON.stringify(d)}`);

        // `2,5` in height: red, the kernel's message, nothing changed.
        const head1 = await evaluate("window.__forgeTest.headCount()");
        await type("height", "2,5");
        const h = await shown("height");
        const status = await evaluate("window.__forgeTest.status()");
        b = await box();
        if (!h.invalid || h.value !== "2,5") throw new Error(`2,5 leaves the height row ${JSON.stringify(h)}`);
        if (!status.error || !status.text) throw new Error(`2,5 says ${JSON.stringify(status)}`);
        if (b.dims[2] !== 20 || b.exprs?.["dims.2"] !== undefined) throw new Error(`2,5 changed the box: ${JSON.stringify({ dims: b.dims, exprs: b.exprs })}`);
        if (await evaluate("window.__forgeTest.headCount()") !== head1) throw new Error("2,5 committed");
        // Esc puts the row back.
        await evaluate(`(() => { const el = ${row("height")}.querySelector("input"); el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); })()`);
        await sleep(100); await settled();
        const back = await shown("height");
        if (back.invalid || back.value !== "20") throw new Error(`Esc leaves the height row ${JSON.stringify(back)}`);

        // A curve's row takes an expression: `w` in a line's x1 holds it at 30 (one commit, ƒx
        // on the row, a ƒx dimension on the canvas); w = 40 moves the end; the dimension
        // selected, Delete makes x1 a number again, the end kept at 40.
        const L = await evaluate("window.__forgeTest.nextId()");
        await evaluate(`window.__forgeTest.run({ op: "sketch", id: ${L}, mode: "offset", base: "top", offset: 0 })`);
        await evaluate(`window.__forgeTest.run({ op: "add", id: ${L + 1}, kind: "line", plane: ${L}, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } })`);
        await settled();
        await evaluate(`window.__forgeTest.select([${L + 1}])`);
        await sleep(100); await settled();
        const head2 = await evaluate("window.__forgeTest.headCount()");
        await type("x1", "w");
        await blur();
        await sleep(100); await settled();
        const line = () => evaluate("window.__forgeTest.items()").then((all) => all.find((c) => c.id === L + 1));
        let ln = await line();
        if (ln.shape.x1 !== 30 || ln.exprs?.["shape.x1"] !== "=w") throw new Error(`w in x1 leaves the line ${JSON.stringify(ln)}`);
        if (await evaluate("window.__forgeTest.headCount()") !== head2 + 1) throw new Error("w in x1 is not one commit");
        const x1 = await shown("x1");
        if (x1.value !== "30" || !x1.expr) throw new Error(`the x1 row shows ${JSON.stringify(x1)}`);
        await evaluate("window.__forgeTest.frame?.()");
        await sleep(200); await settled();
        const heldLabel = async () => (await evaluate("window.__forgeTest.dimensionLabels()")).find((d) => d.held?.curve === L + 1 && d.held.key === "shape.x1");
        await until("x1's ƒx dimension", async () => (await heldLabel())?.text === "ƒx 30");
        await evaluate(`window.__forgeTest.run({ op: "params", set: { w: 40 } })`);
        await settled();
        ln = await line();
        if (Math.abs(ln.shape.x1 - 40) > 1e-6) throw new Error(`w = 40 leaves x1 at ${ln.shape.x1}`);
        await until("x1's dimension at 40", async () => (await heldLabel())?.text === "ƒx 40");
        if (!(await evaluate(`window.__forgeTest.selectHeldDimension(${L + 1}, "shape.x1")`))) throw new Error("x1's dimension does not select");
        await evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", code: "Delete", bubbles: true, cancelable: true }))`);
        await sleep(100); await settled();
        ln = await line();
        if (ln.exprs?.["shape.x1"] !== undefined || Math.abs(ln.shape.x1 - 40) > 1e-6) throw new Error(`Delete on x1's dimension leaves the line ${JSON.stringify(ln)}`);
        if (!(await evaluate("window.__forgeTest.items()")).some((c) => c.id === L + 1)) throw new Error("Delete on x1's dimension deleted the line");

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - expressions: w = 30 in a box's width makes w and links it (one commit, ƒx), w * 2 in depth gives 60, 2,5 in height is red with the kernel's message and changes nothing, Esc puts it back; w in a line's x1 holds it (ƒx row and dimension), w = 40 moves it, Delete on the dimension makes it a number");
    } finally {
        await close();
    }
}

// The Parameters panel: add `arm` = 100, a box's X `arm`; `arm` 140 in the panel moves the
// box 40 in one commit, one undo puts both back; a rename follows into the box's X; save and
// load keep both; a delete is refused while the box uses it, and *replace with its value*
// leaves the box where it is with no expression.
async function checkParameters(cdp, base, { webgl2 }) {
    const { evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const cell = (name, which) => `document.querySelector('#params-rows .param-row[data-name="${name}"] .param-${which}')`;
    const typeCell = async (name, which, text) => {
        const ok = await evaluate(`(() => { const el = ${cell(name, which)}; if (!el) return false; el.focus(); el.value = ${JSON.stringify(text)};
            el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
        if (!ok) throw new Error(`no ${which} cell for ${name}`);
        await sleep(100);
        await settled();
    };
    const xRow = `[...document.querySelectorAll("#props label.row")].find((l) => l.firstChild.textContent === "X")`;
    const params = () => evaluate("window.__forgeTest.params()");
    const head = () => evaluate("window.__forgeTest.headCount()");
    try {
        const B = await evaluate("window.__forgeTest.nextId()");
        await evaluate(`window.__forgeTest.run({ op: "primitive", id: ${B}, kind: "box", plane: "top", dims: [20, 20, 20] })`);
        await settled();
        const box = async () => (await evaluate("window.__forgeTest.items()")).find((c) => c.id === B);
        const centreX = async () => (await evaluate("window.__forgeTest.bodies()")).find((c) => c.id === B)?.bounds?.centre[0];

        // Open the panel; add: p1 = 0, its name cell focused; named arm, valued 100.
        await evaluate(`document.getElementById("params-open").click()`);
        if (await evaluate(`document.getElementById("params").hidden`)) throw new Error("the parameters button does not open the panel");
        // focus() first, as a mouse click on a button gives it the focus: the panel must still focus the new name.
        await evaluate(`(() => { const b = document.getElementById("params-add"); b.focus(); b.click(); })()`);
        await sleep(100); await settled();
        if (JSON.stringify(await params()) !== JSON.stringify({ p1: 0 })) throw new Error(`add makes ${JSON.stringify(await params())}`);
        if (!(await evaluate(`document.activeElement === ${cell("p1", "name")}`))) throw new Error("the new parameter's name is not focused");
        await typeCell("p1", "name", "arm");
        await typeCell("arm", "expr", "100");
        if (JSON.stringify(await params()) !== JSON.stringify({ arm: 100 })) throw new Error(`arm = 100 leaves ${JSON.stringify(await params())}`);
        if (await evaluate(`${cell("arm", "value")}.textContent`) !== "100") throw new Error("the row's value is not 100");

        // The box's X: arm.
        await evaluate(`window.__forgeTest.select([${B}])`);
        await sleep(100); await settled();
        await evaluate(`(() => { const el = ${xRow}.querySelector("input"); el.focus(); el.value = "arm"; el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); })()`);
        await sleep(100); await settled();
        let b = await box();
        if (b.exprs?.X !== "=arm" || b.place?.offset[0] !== 100) throw new Error(`X = arm leaves the box ${JSON.stringify({ place: b.place, exprs: b.exprs })}`);
        const x0 = await until("the box's bounds", centreX);
        const head0 = await head();

        // arm 140: the box moves 40, one commit; one undo puts both back.
        await typeCell("arm", "expr", "140");
        if ((await params()).arm !== 140) throw new Error(`arm 140 leaves ${JSON.stringify(await params())}`);
        if (await head() !== head0 + 1) throw new Error(`arm 140 is ${(await head()) - head0} commits`);
        b = await box();
        if (b.place.offset[0] !== 140) throw new Error(`arm 140 leaves the box at ${b.place.offset[0]}`);
        await until("the box to move 40", async () => Math.abs((await centreX()) - x0 - 40) < 1e-6);
        await evaluate("window.__forgeTest.undo()");
        await sleep(100); await settled();
        if ((await params()).arm !== 100 || (await box()).place.offset[0] !== 100) throw new Error("one undo does not put arm and the box back");
        await until("the box back", async () => Math.abs((await centreX()) - x0) < 1e-6);
        await evaluate("window.__forgeTest.redo()");
        await sleep(100); await settled();
        if ((await params()).arm !== 140 || (await box()).place.offset[0] !== 140) throw new Error("redo does not bring arm 140 back");

        // Rename: the box's X follows, ƒx `reach`.
        await typeCell("arm", "name", "reach");
        if (JSON.stringify(await params()) !== JSON.stringify({ reach: 140 })) throw new Error(`the rename leaves ${JSON.stringify(await params())}`);
        if ((await box()).exprs?.X !== "=reach") throw new Error(`the rename leaves the box's X ${JSON.stringify((await box()).exprs)}`);
        await evaluate(`window.__forgeTest.select([${B}])`);
        await sleep(100); await settled();
        const shownX = await evaluate(`(() => { const l = ${xRow}; return { expr: l.classList.contains("expr"), title: l.title, value: l.querySelector("input").value }; })()`);
        if (!shownX.expr || !shownX.title.startsWith("reach") || shownX.value !== "140") throw new Error(`the X row shows ${JSON.stringify(shownX)}`);

        // Save, load: the parameter and the expression stay.
        const text = await evaluate("window.__forgeTest.save()");
        await evaluate(`window.__forgeTest.load(${JSON.stringify(text)})`);
        await settled();
        if (JSON.stringify(await params()) !== JSON.stringify({ reach: 140 })) throw new Error(`the load has ${JSON.stringify(await params())}`);
        if ((await box()).exprs?.X !== "=reach") throw new Error("the load drops the box's X expression");
        if (!(await evaluate(`!!${cell("reach", "name")}`))) throw new Error("the panel does not show the loaded parameter");

        // Delete: refused, naming the box; replace with its value: the box stays at 140, plain.
        const head1 = await head();
        await evaluate(`${cell("reach", "delete")}.click()`);
        await sleep(100); await settled();
        const note = await evaluate(`document.getElementById("params-note").textContent`);
        if (!note.startsWith(`reach is used by ${b.name}`) || (await params()).reach !== 140 || await head() !== head1) throw new Error(`the delete: ${JSON.stringify(note)} ${JSON.stringify(await params())}`);
        await evaluate(`document.querySelector("#params-note .param-replace").click()`);
        await sleep(100); await settled();
        b = await box();
        if (JSON.stringify(await params()) !== "{}" || b.exprs !== undefined || b.place.offset[0] !== 140) throw new Error(`replace with its value leaves ${JSON.stringify({ params: await params(), exprs: b.exprs, place: b.place })}`);
        if (await head() !== head1 + 1) throw new Error("replace with its value is not one commit");
        await evaluate(`window.__forgeTest.select([${B}])`);
        await sleep(100); await settled();
        if (await evaluate(`${xRow}.classList.contains("expr")`)) throw new Error("the X row still shows an expression");

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - parameters: add + name + value make arm = 100; the box's X = arm; arm 140 moves it 40 in one commit, one undo puts both back; the rename follows into the X (ƒx reach); save/load keep both; a delete is refused naming the box, replace with its value leaves it at 140 with no expression");
    } finally {
        await close();
    }
}

// Configurations in the Parameters panel: a box whose width is `w` = 20; add makes Config 1,
// active, its name field focused, renamed Long; `w` 50 typed is Long's override (the base stays
// 20, the row marked) and the box grows; picking "(as written)" in the picker puts it back in
// one commit, one undo returns to Long; the row's reset drops the override; save and load keep
// Long, active; delete takes it away and the box is back at 20.
async function checkConfigurations(cdp, base, { webgl2 }) {
    const { evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = async () => { await sleep(100); await evaluate("window.__forgeTest.settled()"); };
    const cell = (name, which) => `document.querySelector('#params-rows .param-row[data-name="${name}"] .param-${which}')`;
    const typeCell = async (name, which, text) => {
        const ok = await evaluate(`(() => { const el = ${cell(name, which)}; if (!el) return false; el.focus(); el.value = ${JSON.stringify(text)};
            el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
        if (!ok) throw new Error(`no ${which} cell for ${name}`);
        await settled();
    };
    const saved = async () => JSON.parse(await evaluate("window.__forgeTest.save()"));
    const head = () => evaluate("window.__forgeTest.headCount()");
    const pick = async (value) => {
        await evaluate(`(() => { const el = document.getElementById("params-config"); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        await settled();
    };
    try {
        const B = await evaluate("window.__forgeTest.nextId()");
        await evaluate(`window.__forgeTest.run({ op: "params", set: { w: 20 } })`);
        await evaluate(`window.__forgeTest.run({ op: "primitive", id: ${B}, kind: "box", plane: "top", dims: [20, 20, 20] })`);
        await evaluate(`window.__forgeTest.run({ op: "set", id: ${B}, exprs: { "dims.0": "=w" } })`);
        await settled();
        const volume = async () => (await evaluate("window.__forgeTest.figures()")).find((c) => c.id === B)?.volume;
        const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
        if (!near(await volume(), 8000)) throw new Error(`the box is ${await volume()}`);

        await evaluate(`document.getElementById("params-open").click()`);
        const options = () => evaluate(`[...document.getElementById("params-config").options].map((o) => o.textContent)`);
        if (JSON.stringify(await options()) !== JSON.stringify(["(as written)"])) throw new Error(`the picker offers ${JSON.stringify(await options())}`);
        if (!(await evaluate(`document.getElementById("params-config-rename").disabled`))) throw new Error("rename is offered with no configuration active");

        // add: Config 1, active, its name field focused; Enter after typing Long renames it.
        await evaluate(`(() => { const b = document.getElementById("params-config-add"); b.focus(); b.click(); })()`);
        await settled();
        if (!(await evaluate(`document.activeElement === document.getElementById("params-config-name")`))) throw new Error("the new configuration's name is not focused");
        if ((await evaluate(`document.getElementById("params-config-name").value`)) !== "Config 1") throw new Error("the new configuration is not Config 1");
        await evaluate(`(() => { const el = document.getElementById("params-config-name"); el.value = "Long"; el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
        await settled();
        let f = await saved();
        if (JSON.stringify([f.configurations, f.configuration]) !== JSON.stringify([[{ name: "Long", params: {} }], "Long"])) throw new Error(`add + rename save ${JSON.stringify([f.configurations, f.configuration])}`);
        if (JSON.stringify(await options()) !== JSON.stringify(["(as written)", "Long"]) || (await evaluate(`document.getElementById("params-config").value`)) !== "Long") throw new Error(`the picker shows ${JSON.stringify(await options())}`);

        // w 50: Long's override; the base stays 20; the row marked; the box grows.
        await typeCell("w", "expr", "50");
        f = await saved();
        if (f.params.w !== 20 || f.configurations[0].params.w !== 50) throw new Error(`w 50 saves ${JSON.stringify([f.params, f.configurations])}`);
        if ((await evaluate("window.__forgeTest.params()")).w !== 50) throw new Error("the panel's parameters are not Long's");
        if (!(await evaluate(`${cell("w", "expr")}.closest(".param-row").classList.contains("overridden")`))) throw new Error("the overridden row is not marked");
        await until("the box at 50", async () => near(await volume(), 20000));

        // (as written): back to 20 in one commit; one undo returns to Long.
        const h0 = await head();
        await pick("");
        if (await head() !== h0 + 1) throw new Error(`the switch is ${(await head()) - h0} commits`);
        await until("the box at 20", async () => near(await volume(), 8000));
        if (await evaluate(`!!document.querySelector("#params-rows .param-row.overridden")`)) throw new Error("a row is marked with no configuration active");
        await evaluate("window.__forgeTest.undo()");
        await settled();
        await until("the box at 50 again", async () => near(await volume(), 20000));
        if ((await evaluate(`document.getElementById("params-config").value`)) !== "Long") throw new Error("the undo does not bring Long back in the picker");

        // reset: the override dropped, the box at 20; undone.
        await evaluate(`${cell("w", "reset")}.click()`);
        await settled();
        await until("the reset box at 20", async () => near(await volume(), 8000));
        if ((await saved()).configurations[0].params.w !== undefined) throw new Error("the reset keeps the override");
        await evaluate("window.__forgeTest.undo()");
        await settled();

        // save and load: Long, active, the box at 50.
        const text = await evaluate("window.__forgeTest.save()");
        await evaluate(`window.__forgeTest.load(${JSON.stringify(text)})`);
        await settled();
        if ((await evaluate(`document.getElementById("params-config").value`)) !== "Long") throw new Error("the load does not open on Long");
        await until("the loaded box at 50", async () => near(await volume(), 20000));

        // delete: no configuration, the box at 20.
        await evaluate(`document.getElementById("params-config-delete").click()`);
        await settled();
        f = await saved();
        if ((f.configurations ?? []).length || f.configuration != null) throw new Error(`the delete saves ${JSON.stringify([f.configurations, f.configuration])}`);
        await until("the box at 20 after the delete", async () => near(await volume(), 8000));

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - configurations: add makes Config 1, active and named in place (Long); w 50 is Long's override (base 20, the row marked) and the box grows; (as written) puts it back in one commit and one undo returns; reset drops the override; save/load open on Long; delete leaves the box at 20");
    } finally {
        await close();
    }
}

// Forge-resolved fields (a coil's wire: no one node field holds it) and patterns through a
// parameter's history: a coil whose wire is `w / 15`, its duplicate, and a pattern whose
// count is `n`. A change of `w` in the panel moves both coils' wires, one of `n` re-makes the
// pattern's instances as a typed count does, each in one commit; undo and redo take them
// back and forth; after a save and a load, a change still reaches all of them.
async function checkParamHistory(cdp, base, { webgl2 }) {
    const { evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const cell = (name, which) => `document.querySelector('#params-rows .param-row[data-name="${name}"] .param-${which}')`;
    const typeCell = async (name, which, text) => {
        const ok = await evaluate(`(() => { const el = ${cell(name, which)}; if (!el) return false; el.focus(); el.value = ${JSON.stringify(text)};
            el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
        if (!ok) throw new Error(`no ${which} cell for ${name}`);
        await sleep(100);
        await settled();
    };
    const run = async (cmd) => { await evaluate(`window.__forgeTest.run(${JSON.stringify(cmd)})`); await sleep(50); await settled(); };
    const params = () => evaluate("window.__forgeTest.params()");
    const head = () => evaluate("window.__forgeTest.headCount()");
    const step = async (what) => { await evaluate(`window.__forgeTest.${what}()`); await sleep(100); await settled(); };
    try {
        await run({ op: "params", set: { w: 30, n: 4 } });
        const C = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "primitive", id: C, kind: "coil", plane: "top", dims: [15, 2, 8, 4] });
        await run({ op: "set", id: C, exprs: { "dims.1": "=w / 15" } });
        const D = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "duplicate", ids: [C], copies: [D] });
        const S = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "primitive", id: S, kind: "box", plane: "top", dims: [4, 4, 4] });
        await run({ op: "set", id: S, place: { offset: [20, 0, 0], turn: [0, 0, 0] } });
        const P = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "pattern", id: P, sources: [S], type: "circular", axis: "z", count: 4, angle: 2 * Math.PI, instances: [P + 1, P + 2, P + 3], exprs: { count: "=n" } });
        // The coils' wires, the duplicate's exprs, the pattern's count and instances, the
        // instance items (id, index), and whether every instance built.
        const state = async () => {
            const all = await evaluate("window.__forgeTest.items()");
            const bodies = await evaluate("window.__forgeTest.bodies()");
            const by = (id) => all.find((c) => c.id === id);
            const inst = all.filter((c) => c.kind === "instance" && c.pattern === P);
            return { c: by(C)?.dims?.[1], d: by(D)?.dims?.[1], dExprs: by(D)?.exprs, count: by(P)?.count, instances: by(P)?.instances,
                     items: inst.map((c) => [c.id, c.index]), built: inst.every((c) => { const b = bodies.find((x) => x.id === c.id); return !!(b && !b.error && b.bounds); }) };
        };
        const want = (s, wire, count) => {
            const ids = Array.from({ length: count - 1 }, (_, k) => P + 1 + k);
            return s.c === wire && s.d === wire && JSON.stringify(s.dExprs) === JSON.stringify({ "dims.1": "=w / 15" }) && s.count === count
                && JSON.stringify(s.instances) === JSON.stringify(ids) && JSON.stringify(s.items) === JSON.stringify(ids.map((id, k) => [id, k + 1])) && s.built;
        };
        const reach = async (what, wire, count) => {
            try {
                await until(what, async () => want(await state(), wire, count));
            } catch {
                throw new Error(`${what}: ${JSON.stringify({ params: await params(), state: await state() })}`);
            }
        };
        await reach("the start", 2, 4);
        await evaluate(`document.getElementById("params-open").click()`);
        await sleep(100); await settled();

        // w 45: both wires 3, one commit. n 6: five instances, one commit.
        const head0 = await head();
        await typeCell("w", "expr", "45");
        if (await head() !== head0 + 1) throw new Error(`w 45 is ${(await head()) - head0} commits`);
        await typeCell("n", "expr", "6");
        if (await head() !== head0 + 2) throw new Error(`n 6 is ${(await head()) - head0 - 1} commits`);
        await reach("w 45, n 6", 3, 6);
        // Undo twice: n 4 and its three instances, then w 30 and both wires 2; redo both.
        await step("undo");
        await reach("undo of n 6", 3, 4);
        await step("undo");
        await reach("undo of w 45", 2, 4);
        if (JSON.stringify(await params()) !== JSON.stringify({ n: 4, w: 30 })) throw new Error(`two undos leave ${JSON.stringify(await params())}`);
        await step("redo");
        await step("redo");
        await reach("redo", 3, 6);
        if (JSON.stringify(await params()) !== JSON.stringify({ n: 6, w: 45 })) throw new Error(`two redos leave ${JSON.stringify(await params())}`);

        // Save, load, then w 60 and n 3: the loaded document's fields follow.
        const text = await evaluate("window.__forgeTest.save()");
        await evaluate(`window.__forgeTest.load(${JSON.stringify(text)})`);
        await settled();
        await typeCell("w", "expr", "60");
        await typeCell("n", "expr", "3");
        await reach("after the load, w 60, n 3", 4, 3);

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - parameter history: w 45 moves a forge-resolved coil wire and its duplicate's, n 6 re-makes the pattern's instances, one commit each; undo and redo take both back and forth; after a save and a load, w 60 and n 3 still reach them");
    } finally {
        await close();
    }
}

// References to bodies (phase 3): a bottom plate, a top plate 36 over Top and a standoff on
// the bottom plate. With the standoff's height row focused, in the four views: a real
// Alt-click on the top plate's front face in Front opens the chooser there (Y preselected:
// the face's plane), arrows take it to min.z, ` - ` typed takes the row and goes on; an
// Alt-click on the bottom plate's top in Top preselects max.z; Enter takes it, Enter commits:
// one commit, the node holds `=i<top>.min.z - i<bottom>.max.z`, the row shows the names, the
// standoff spans the gap once built. The top plate moved up 5: the standoff follows with no
// commit of its own. Renamed `Lid`: the row shows `Lid.min.z`, the node's text is the same.
// The standoff cannot follow itself; an Alt-drag in Perspective orbits; a sketch dimension
// cannot follow a body. A delete of Lid is refused naming the standoff's height, and
// *replace with its value* deletes it in one commit, the height kept with no ƒx. A reference
// made again survives a save and a load, shown by name. `shots`: screenshots there.
async function checkReferences(cdp, base, { webgl2, shots }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const T = (expr) => evaluate(`window.__forgeTest.${expr}`);
    const run = async (cmd) => { await T(`run(${JSON.stringify(cmd)})`); await sleep(50); await settled(); };
    const head = () => T("headCount()");
    const item = async (id) => (await T("items()")).find((c) => c.id === id);
    const status = () => T("status()");
    const shot = async (name) => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        const png = await send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(shots, `${name}.png`), Buffer.from(png.data, "base64"));
    };
    const row = (label) => `[...document.querySelectorAll("#props label.row")].find((l) => l.firstChild.textContent === ${JSON.stringify(label)})`;
    const focusRow = async (label) => {
        const ok = await evaluate(`(() => { const l = ${row(label)}; if (!l) return false; const el = l.querySelector("input"); el.focus(); el.select(); return true; })()`);
        if (!ok) throw new Error(`no ${label} row`);
        await sleep(50);
    };
    const active = () => evaluate(`(() => { const el = document.activeElement; return { tag: el?.tagName, value: el?.value, row: el?.closest?.(".row")?.firstChild?.textContent ?? null,
        option: el?.getAttribute?.("aria-activedescendant") ?? null }; })()`);
    const chooser = () => evaluate(`(() => { const c = document.getElementById("ref-chooser"); return c.hidden ? null : [...c.children].map((o) => ({ id: o.id, text: o.firstChild.textContent, value: o.lastChild.textContent, selected: o.getAttribute("aria-selected") === "true" })); })()`);
    const origin = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
    const at = async (view, p) => {
        const q = await T(`screenOf(${view}, ${JSON.stringify(p)})`);
        if (!q) throw new Error(`no pixel for ${JSON.stringify(p)} in view ${view}`);
        return [origin[0] + q[0], origin[1] + q[1]];
    };
    const mouse = (type, [x, y], alt) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, modifiers: alt ? 1 : 0, pointerType: "mouse" });
    async function altClick(px) {
        await mouse("mouseMoved", px, true);
        await sleep(150);
        await mouse("mousePressed", px, true);
        await mouse("mouseReleased", px, true);
        await sleep(300);
    }
    const key = async (k, code, vk, text) => {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
        await sleep(60);
    };
    const typeText = async (s) => { for (const ch of s) await key(ch, ch === " " ? "Space" : "Minus", ch === " " ? 32 : 189, ch); };
    const boxOf = async (id) => T(`box(${id})`);
    const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;
    try {
        await settled();
        const B = await T("nextId()"), P = B + 1, S = B + 2;
        await run({ op: "primitive", id: B, kind: "box", plane: "top", dims: [120, 60, 2.5] });
        await run({ op: "set", id: B, name: "Bottom plate", place: { offset: [200, 0, 0], turn: [0, 0, 0] } });
        await run({ op: "primitive", id: P, kind: "box", plane: "top", dims: [60, 60, 6] });
        await run({ op: "set", id: P, name: "Top plate", place: { offset: [200, 0, 36], turn: [0, 0, 0] } });
        await run({ op: "primitive", id: S, kind: "cylinder", plane: "top", dims: [3, 30] });
        await run({ op: "set", id: S, name: "Standoff", place: { offset: [245, 0, 2.5], turn: [0, 0, 0] } });
        await evaluate(`document.querySelector('#viewbar [data-view="quad"]').click()`);
        await sleep(200);
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, text: "f" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", windowsVirtualKeyCode: 70 });
        await sleep(500); await settled();
        await T(`select([${S}])`);
        await sleep(100); await settled();
        const head0 = await head();

        // Front: the top plate's front face; the chooser opens with min.y, the field keeps focus.
        await focusRow("height");
        await altClick(await at(2, [200, -30, 39]));
        // The worker answers the pick, the first after a build in a second or more.
        await until("the chooser", chooser, 20000);
        let a = await active(), list = await chooser();
        if (a.tag !== "INPUT" || a.row !== "height") throw new Error(`the Alt-click took the focus: ${JSON.stringify(a)}`);
        if (!list || list.length !== 9) throw new Error(`no chooser: ${JSON.stringify(list)} (status ${JSON.stringify(await status())})`);
        const pre = list.find((o) => o.selected);
        // The front face's plane is along Y: min.y or max.y, as Front looks.
        if (!["Top plate.min.y", "Top plate.max.y"].includes(pre?.text) || a.option !== pre.id) throw new Error(`the chooser preselects ${JSON.stringify(pre)} (${a.option})`);
        await until("the chooser's figures", async () => (await chooser())?.find((o) => o.text === "Top plate.min.z")?.value === "36", 20000);
        await shot("2-alt-click-chooser");
        for (let k = 0; k < 9 && (await chooser())?.find((o) => o.selected)?.text !== "Top plate.min.z"; k++) await key("ArrowUp", "ArrowUp", 38);
        list = await chooser();
        if (list.find((o) => o.selected)?.text !== "Top plate.min.z") throw new Error(`ArrowUp leaves ${JSON.stringify(list.find((o) => o.selected))}`);
        if ((await active()).option !== list.find((o) => o.selected).id) throw new Error("the field's aria-activedescendant does not follow the list");
        await typeText(" - ");
        a = await active();
        if (a.value !== "Top plate.min.z - " || await chooser() !== null) throw new Error(`typing took the row as ${JSON.stringify(a)}`);
        // Top: the bottom plate's top face, beside the top plate: max.z.
        await altClick(await at(0, [150, 0, 2.5]));
        await until("the chooser on the bottom plate", chooser, 20000);
        list = await chooser();
        if (list?.find((o) => o.selected)?.text !== "Bottom plate.max.z") throw new Error(`the bottom plate's top preselects ${JSON.stringify(list?.find((o) => o.selected))}`);
        await key("Enter", "Enter", 13);
        a = await active();
        if (a.value !== "Top plate.min.z - Bottom plate.max.z") throw new Error(`Enter on the chooser leaves ${JSON.stringify(a)}`);
        await shot("1-follows-a-body-by-name");
        await key("Enter", "Enter", 13);
        await sleep(300); await settled();
        let s = await item(S);
        const stored = `=i${P}.min.z - i${B}.max.z`;
        if (s.exprs?.["dims.1"] !== stored) throw new Error(`the standoff's height holds ${JSON.stringify(s.exprs)}`);
        if (await head() !== head0 + 1) throw new Error(`the reference is ${(await head()) - head0} commits`);
        await until("the standoff spanning the gap", async () => { const b = await boxOf(S); return b && near(b.lo[2], 2.5) && near(b.hi[2], 36); }, 60000);
        const title = await evaluate(`${row("height")}.title`);
        if (!title.startsWith("Top plate.min.z - Bottom plate.max.z = 33.5") || !title.includes(`(${stored.slice(1)})`)) throw new Error(`the height row's title is ${JSON.stringify(title)}`);

        // The top plate up 5: the standoff follows, its row shows 38.5, no commit of its own.
        const head1 = await head();
        await run({ op: "set", id: P, place: { offset: [200, 0, 41], turn: [0, 0, 0] } });
        await until("the standoff 5 taller", async () => { const b = await boxOf(S); return b && near(b.hi[2], 41); }, 60000);
        await until("the height row at 38.5", async () => (await evaluate(`${row("height")}.querySelector("input").value`)) === "38.5", 20000);
        if (await head() !== head1 + 1) throw new Error("the move made more than its own commit");

        // Renamed Lid: the row shows it, the node's text is the same.
        await run({ op: "set", id: P, name: "Lid" });
        await T(`select([${S}])`);
        await sleep(100); await settled();
        await focusRow("height");
        a = await active();
        if (a.value !== "Lid.min.z - Bottom plate.max.z") throw new Error(`after the rename the row edits ${JSON.stringify(a.value)}`);
        await shot("3-rename-spreads");
        if ((await item(S)).exprs?.["dims.1"] !== stored) throw new Error("the rename changed the stored text");

        // The standoff itself: refused.
        await altClick(await at(2, [245, -3, 20]));
        await until("the standoff's refusal", async () => (await status()).error, 20000);
        let said = await status();
        if (!said.error || !said.text.includes("Standoff cannot follow itself")) throw new Error(`Alt-click on the standoff says ${JSON.stringify(said)}`);
        if (await chooser() !== null) throw new Error("the chooser opened on the standoff itself");
        // Perspective: an Alt-drag orbits, the field's text as it was.
        const cam0 = JSON.stringify(await T("cameras()"));
        const p0 = await at(1, [200, 0, 20]);
        await mouse("mousePressed", p0, true);
        for (let k = 1; k <= 6; k++) await mouse("mouseMoved", [p0[0] + 10 * k, p0[1] + 4 * k], true);
        await mouse("mouseReleased", [p0[0] + 60, p0[1] + 24], true);
        await sleep(300);
        if (JSON.stringify(await T("cameras()")) === cam0) throw new Error("an Alt-drag in Perspective did not orbit");
        a = await active();
        if (a.value !== "Lid.min.z - Bottom plate.max.z" || await chooser() !== null) throw new Error(`the Alt-drag changed the field: ${JSON.stringify(a)}`);
        await evaluate("document.activeElement?.blur()");
        await sleep(100); await settled();

        // A sketch dimension cannot follow a body.
        const K = await T("nextId()"), C = K + 1;
        await run({ op: "sketch", id: K, mode: "offset", base: "top", offset: 0 });
        await run({ op: "add", id: C, kind: "circle", plane: K, shape: { cx: -150, cy: 0, r: 11 } });
        await run({ op: "edit", items: [{ id: K, constraints: [{ id: 1, kind: "diameter", refs: [{ curve: C, at: "curve" }], value: 22, driving: true }] }] });
        await until("the diameter's label", async () => (await T("dimensionLabels()")).some((d) => d.sketch === K && d.id === 1), 20000);
        if (!(await T(`selectDimension(${K}, 1)`))) throw new Error("no label for diameter 1");
        await sleep(100); await settled();
        if (!(await evaluate(`(() => { const el = document.querySelector('input[data-dim="value"]'); if (!el) return false; el.focus(); return true; })()`))) throw new Error("no dimension row");
        const sketchName = (await item(K)).name;
        await altClick(await at(0, [150, 0, 2.5]));
        await until("the dimension's refusal", async () => (await status()).error, 20000);
        said = await status();
        if (!said.error || said.text !== `${sketchName} › diameter 1 follows parameters, not a body (Bottom plate.max.z)`) throw new Error(`Alt-click with a dimension focused says ${JSON.stringify(said)}`);
        await evaluate("document.activeElement?.blur()");
        await sleep(100); await settled();

        // A parameter that follows the plates, typed in the panel's add row: its value cell shows the
        // worker's figure; renamed, a box's field that uses it follows.
        const cell = (name, which) => `document.querySelector('#params-rows .param-row[data-name="${name}"] .param-${which}')`;
        const typeCell = async (name, which, text) => {
            const ok = await evaluate(`(() => { const el = ${cell(name, which)}; if (!el) return false; el.focus(); el.value = ${JSON.stringify(text)};
                el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
            if (!ok) throw new Error(`no ${which} cell for ${name}`);
            await sleep(100); await settled();
        };
        await evaluate(`document.getElementById("params-open").click()`);
        await evaluate(`(() => { const b = document.getElementById("params-add"); b.focus(); b.click(); })()`);
        await sleep(100); await settled();
        const added = Object.keys(await T("params()"))[0];
        await typeCell(added, "name", "gap");
        await typeCell("gap", "expr", "Lid.min.z - Bottom plate.max.z");
        if ((await T("params()")).gap !== stored) throw new Error(`gap holds ${JSON.stringify(await T("params()"))}`);
        await until("gap's figure from the worker", async () => (await evaluate(`${cell("gap", "value")}.textContent`)) === "38.5", 30000);
        if ((await evaluate(`${cell("gap", "expr")}.value`)) !== "Lid.min.z - Bottom plate.max.z") throw new Error("gap's cell does not show the names");
        const E = await T("nextId()");
        await run({ op: "primitive", id: E, kind: "box", plane: "top", dims: [10, 10, 38.5] });
        await run({ op: "set", id: E, place: { offset: [-200, 0, 0], turn: [0, 0, 0] }, exprs: { "dims.2": "=gap" } });
        const head3 = await head();
        await typeCell("gap", "name", "standoff_h");
        if (await head() !== head3 + 1) throw new Error(`the rename is ${(await head()) - head3} commits`);
        if (JSON.stringify(Object.keys(await T("params()"))) !== JSON.stringify(["standoff_h"]) || (await item(E)).exprs?.["dims.2"] !== "=standoff_h") {
            throw new Error(`the rename leaves ${JSON.stringify({ params: await T("params()"), exprs: (await item(E)).exprs })}`);
        }
        await evaluate(`document.getElementById("params-close").click()`);

        // Delete Lid: refused, naming the standoff's height; replace with its value: one commit.
        await T(`select([${P}])`);
        await sleep(100);
        const head2 = await head();
        await evaluate(`document.getElementById("delete").click()`);
        await sleep(200); await settled();
        said = await status();
        if (!said.error || !said.text.startsWith("Lid is followed by Standoff height, standoff_h") || await head() !== head2 || !(await item(P))) throw new Error(`the delete of Lid: ${JSON.stringify(said)}`);
        await shot("4-delete-refused");
        await evaluate(`document.querySelector("#status .delete-replace").click()`);
        await sleep(200); await settled();
        if (await head() !== head2 + 1) throw new Error(`replace with its value is ${(await head()) - head2} commits`);
        if (await item(P)) throw new Error("Lid is still there");
        s = await item(S);
        if (s.exprs !== undefined || !near(s.dims[1], 38.5)) throw new Error(`the standoff after the replace: ${JSON.stringify({ dims: s.dims, exprs: s.exprs })}`);
        if ((await T("params()")).standoff_h !== 38.5) throw new Error(`standoff_h after the replace: ${JSON.stringify(await T("params()"))}`);
        await until("the standoff still 38.5 tall", async () => { const b = await boxOf(S); return b && near(b.hi[2], 41); }, 60000);

        // A reference again, through a save and a load: shown by name.
        await run({ op: "set", id: S, exprs: { "dims.1": `=i${B}.max.z * 10` } });
        const text = await T("save()");
        await T(`load(${JSON.stringify(text)})`);
        await settled();
        await T(`select([${S}])`);
        await sleep(100); await settled();
        await until("the loaded reference's figure", async () => (await evaluate(`${row("height")}.title`)).startsWith("Bottom plate.max.z * 10 = 25"), 30000);

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - references: Alt-click in Front keeps the field's focus, the chooser preselects the front face's axis, arrows to min.z, typing takes the row; Alt-click in Top preselects max.z; one commit holds =i<top>.min.z - i<bottom>.max.z, shown by name, the standoff spans the gap; the plate up 5 moves it with no commit; renamed Lid shows Lid.min.z; the standoff cannot follow itself; an Alt-drag in Perspective orbits; a dimension refuses a body; a parameter typed in the panel follows the plates (the worker's 38.5) and its rename reaches a box; the delete of Lid is refused, replace with its value is one commit; a reference survives save and load by name");
    } finally {
        await close();
    }
}

// A sketch's dimensions take expressions: the hexacopter's plate (a polygon r 104 held by a
// centre-vertex distance, a hole held by its diameter and its distance from the centre).
// Part 1, the editors: `hole_d` typed in the dialog's row links the diameter (ƒx ⌀22, one
// commit); a real double-click on the distance's label opens the canvas editor, `plate_r`
// links it; `ring = 80` makes the parameter and links the hole's distance in one commit,
// one undo takes both; `2,5` keeps the editor open, red, with the kernel's words; a driven
// dimension drops its expression and takes no typing; `name = 3` with a tool open is refused.
// ---- Sketch counts: a live pattern's count read from a parameter -----------------------------
// holes = 6, then a circle (r 3, at (10, 0)) on an offset sketch (Top, 30). Sketch › pattern
// with `=holes` typed into the count and OK: six circles are drawn on the sketch (the views'
// Béziers, not the items' fields), 10 from the origin, 60 degrees apart. holes set to 4 in the
// Parameters panel: four are drawn, 90 degrees apart, and that is one commit, a `params`
// command.
async function checkSketchCounts(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const run = async (cmd) => { await evaluate(`window.__forgeTest.run(${JSON.stringify(cmd)})`); await sleep(50); await settled(); };
    const press = async (id) => { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(100); await settled(); };
    const head = () => evaluate("window.__forgeTest.headCount()");
    const cell = (name, which) => `document.querySelector('#params-rows .param-row[data-name="${name}"] .param-${which}')`;
    const typeCell = async (name, which, text) => {
        const ok = await evaluate(`(() => { const el = ${cell(name, which)}; if (!el) return false; el.focus(); el.value = ${JSON.stringify(text)};
            el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
        if (!ok) throw new Error(`no ${which} cell for ${name}`);
        await sleep(100);
        await settled();
    };
    try {
        await run({ op: "params", set: { holes: 6 } });
        const S = await evaluate("window.__forgeTest.nextId()"), C = S + 1;
        await run({ op: "sketch", id: S, mode: "offset", base: "top", offset: 30 });
        await run({ op: "add", id: C, kind: "circle", plane: S, shape: { cx: 10, cy: 0, r: 3 } });
        await evaluate(`document.querySelector('#viewbar [data-view="0"]').click()`);
        // The circles drawn on the sketch, each at its Béziers' middle: n of them, round the
        // origin at 10, at 360 / n degrees from the source.
        const drawn = async () => (await evaluate(`window.__forgeTest.drawn(${S})`)).filter((c) => c.kind === "circle");
        const round = async (n) => {
            const got = await drawn();
            if (got.length !== n) return false;
            const at = got.map((c) => (((Math.atan2(c.mid[1], c.mid[0]) * 180) / Math.PI + 360) % 360));
            const want = Array.from({ length: n }, (_, k) => (360 / n) * k);
            return got.every((c) => Math.abs(Math.hypot(c.mid[0], c.mid[1]) - 10) < 1e-4)
                && want.every((a) => at.some((b) => Math.abs(((b - a + 540) % 360) - 180) < 1e-3));
        };
        const reach = async (what, n) => {
            try { await until(what, () => round(n), 20000); }
            catch { throw new Error(`${what}: drawn ${JSON.stringify(await drawn())}`); }
        };

        // 1. Sketch › pattern over the circle, `=holes` typed into the count, OK.
        await evaluate(`window.__forgeTest.select([${C}])`);
        await press("sketch-pattern");
        await evaluate(`(() => { const el = document.getElementById("pattern-count"); el.focus(); el.value = "=holes";
            el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        await sleep(100); await settled();
        await press("dialog-ok");
        const group = (await evaluate("window.__forgeTest.items()")).find((c) => c.kind === "sketch_pattern" && c.plane === S);
        if (group?.exprs?.count !== "=holes") throw new Error(`the pattern's count is not =holes: ${JSON.stringify(group)}`);
        // 2. Six circles drawn.
        await reach("=holes at 6", 6);

        // 3. holes 4 in the Parameters panel: four drawn.
        await evaluate(`document.getElementById("params-open").click()`);
        await sleep(100); await settled();
        const head0 = await head();
        await typeCell("holes", "expr", "4");
        await reach("holes 4", 4);
        // 4. One commit, a `params` command.
        if (await head() !== head0 + 1) throw new Error(`holes 4 is ${(await head()) - head0} commits, not 1`);
        const log = await evaluate("window.__forgeTest.history()");
        if (!/^forge: params\b/.test(log[0]?.message ?? "")) throw new Error(`the last commit is not a params command: ${JSON.stringify(log[0]?.message)}`);

        // 5. The group selected (its dialog shows =holes), then a second circle patterned: the
        // new pattern starts from the dialog's plain fields -- no expression, the default count.
        const C2 = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "add", id: C2, kind: "circle", plane: S, shape: { cx: 0, cy: -30, r: 2 } });
        await evaluate(`window.__forgeTest.select([${group.id}])`);
        await sleep(100); await settled();
        await evaluate(`window.__forgeTest.select([${C2}])`);
        await press("sketch-pattern");
        await press("dialog-ok");
        const second = (await evaluate("window.__forgeTest.items()")).find((c) => c.kind === "sketch_pattern" && c.plane === S && c.id !== group.id);
        if (!second || second.exprs !== undefined || second.count !== 6 || second.type !== "circular") throw new Error(`a new pattern after selecting the =holes one: ${JSON.stringify(second)}`);

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - sketch counts: =holes typed into Sketch › pattern's count draws 6 circles round the origin; holes 4 in the Parameters panel draws 4, one params commit; a new pattern after selecting it starts plain (count 6, no expression)");
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `sketch-counts${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

async function checkSketchExpressions(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const T = (expr) => evaluate(`window.__forgeTest.${expr}`);
    const run = async (cmd) => { await T(`run(${JSON.stringify(cmd)})`); await sleep(50); await settled(); };
    const head = () => T("headCount()");
    const params = async () => { const p = await T("params()"); return JSON.stringify(Object.fromEntries(Object.entries(p).sort(([a], [b]) => (a < b ? -1 : 1)))); };
    const record = async (S, id) => (await T("items()")).find((c) => c.id === S)?.constraints?.find((k) => k.id === id);
    const label = async (S, id) => (await T("dimensionLabels()")).find((d) => d.sketch === S && d.id === id);
    const key = async (k, code, vk) => {
        await evaluate("document.activeElement?.blur?.()");
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
        await sleep(100); await settled();
    };
    // The canvas editor: its text typed (an `input` per text), then Enter or Esc on it.
    const editor = () => evaluate(`(() => { const el = document.querySelector("#views input.dim-edit"); return el ? { value: el.value, invalid: el.getAttribute("aria-invalid") === "true" } : null; })()`);
    const typeEditor = async (text, k = "Enter") => {
        const ok = await evaluate(`(() => { const el = document.querySelector("#views input.dim-edit"); if (!el) return false; el.value = ${JSON.stringify(text)};
            el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return true; })()`);
        if (!ok) throw new Error(`no dimension editor to type ${text} in`);
        await sleep(100); await settled();
    };
    try {
        await settled();
        await run({ op: "params", set: { plate_r: 104, hole_d: 22 } });
        const S = await T("nextId()");
        const P = S + 1, H = S + 2;
        await run({ op: "sketch", id: S, mode: "offset", base: "top", offset: 0 });
        await run({ op: "add", id: P, kind: "polygon", plane: S, shape: { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 } });
        await run({ op: "add", id: H, kind: "circle", plane: S, shape: { cx: 80, cy: 0, r: 11 } });
        await run({ op: "edit", items: [{ id: S, constraints: [
            { id: 1, kind: "fix", refs: [{ curve: P, at: "centre" }] },
            { id: 2, kind: "distance", refs: [{ curve: P, at: "centre" }, { curve: P, at: "vertex:0" }], value: 104, driving: true },
            { id: 3, kind: "diameter", refs: [{ curve: H, at: "curve" }], value: 22, driving: true },
            { id: 4, kind: "distance", refs: [{ curve: P, at: "centre" }, { curve: H, at: "centre" }], value: 80, driving: true }] }] });
        await evaluate(`document.querySelector('button[data-view="0"]').click()`);   // Top alone: the labels are drawn there
        await sleep(200);
        await key("f", "KeyF", 70);   // every view frames the plate
        await until("the plate's dimension labels", async () => (await T("dimensionLabels()")).filter((d) => d.sketch === S).length === 3);

        // The dialog's row: `hole_d` links the diameter, one commit, ƒx on the row and the label.
        if (!(await T(`selectDimension(${S}, 3)`))) throw new Error("no label for diameter 3");
        await sleep(100); await settled();
        const head0 = await head();
        const typedRow = await evaluate(`(() => { const el = document.querySelector('input[data-dim="value"]'); if (!el) return false; el.focus(); el.value = "hole_d";
            el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
        if (!typedRow) throw new Error("no value row for diameter 3");
        await sleep(100); await settled();
        let k = await record(S, 3);
        if (k.expr !== "=hole_d" || k.value !== 22) throw new Error(`hole_d in the row leaves diameter 3 ${JSON.stringify(k)}`);
        if (await head() !== head0 + 1) throw new Error(`hole_d in the row is ${(await head()) - head0} commits`);
        const row = await evaluate(`(() => { const el = document.querySelector('input[data-dim="value"]'); return { expr: el.closest(".row").classList.contains("expr"), value: el.value }; })()`);
        if (!row.expr || row.value !== "22") throw new Error(`the row shows ${JSON.stringify(row)}`);
        await until("the label ƒx ⌀22", async () => (await label(S, 3))?.text === "ƒx ⌀22");

        // The hole duplicated (the toolbar's button): one commit, the copy's diameter a record
        // of its own that keeps `=hole_d`, drawn ƒx ⌀22; the polygon's distance to the hole
        // (it names the polygon, not copied) stays the source's. One undo takes it back.
        {
            const H2 = await T("nextId()"), headD = await head();
            await T(`select([${H}])`);
            await evaluate(`document.getElementById("duplicate").click()`);
            await sleep(100); await settled();
            if (await head() !== headD + 1) throw new Error(`the duplicate is ${(await head()) - headD} commits`);
            const copied = (await T("items()")).find((c) => c.id === S).constraints.filter((k) => k.refs.some((r) => r.curve === H2));
            if (copied.length !== 1 || copied[0].kind !== "diameter" || copied[0].expr !== "=hole_d") throw new Error(`the duplicate's records: ${JSON.stringify(copied)}`);
            await until("the duplicate's label ƒx ⌀22", async () => (await label(S, copied[0].id))?.text === "ƒx ⌀22");
            await T("undo()"); await sleep(100); await settled();
            if ((await T("items()")).some((c) => c.id === H2) || (await T("items()")).find((c) => c.id === S).constraints.length !== 4) throw new Error("one undo leaves the duplicate");
            await T(`select([])`);
        }

        // A real double-click on the distance's label: the canvas editor, 104; `plate_r`, Enter.
        const origin = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
        const l2 = await label(S, 2);
        if (!l2) throw new Error("no label for distance 2");
        const at = [origin[0] + l2.rect[0] + l2.rect[2] / 2, origin[1] + l2.rect[1] + l2.rect[3] / 2];
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0], y: at[1], button: "none", pointerType: "mouse" });
        for (const clickCount of [1, 2]) {
            await send("Input.dispatchMouseEvent", { type: "mousePressed", x: at[0], y: at[1], button: "left", buttons: 1, clickCount, pointerType: "mouse" });
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at[0], y: at[1], button: "left", buttons: 0, clickCount, pointerType: "mouse" });
        }
        await sleep(150);
        let ed = await editor();
        if (!ed || ed.value !== "104") throw new Error(`a double-click on distance 2's label opens ${JSON.stringify(ed)}`);
        await typeEditor("plate_r");
        k = await record(S, 2);
        if (k.expr !== "=plate_r" || k.value !== 104) throw new Error(`plate_r over the label leaves distance 2 ${JSON.stringify(k)}`);
        if (await editor()) throw new Error("the editor stays open after plate_r");

        // `ring = 80` over distance 4: the parameter and the link, one commit; one undo takes both.
        const head1 = await head();
        if (!(await T(`openDimensionEditor(${S}, 4)`))) throw new Error("no label for distance 4");
        await typeEditor("ring = 80");
        if (await params() !== JSON.stringify({ hole_d: 22, plate_r: 104, ring: 80 })) throw new Error(`ring = 80 leaves ${await params()}`);
        if ((await record(S, 4)).expr !== "=ring") throw new Error(`ring = 80 leaves distance 4 ${JSON.stringify(await record(S, 4))}`);
        if (await head() !== head1 + 1) throw new Error(`ring = 80 is ${(await head()) - head1} commits`);
        await T("undo()"); await sleep(100); await settled();
        if (await params() !== JSON.stringify({ hole_d: 22, plate_r: 104 }) || (await record(S, 4)).expr !== undefined) throw new Error(`one undo of ring = 80 leaves ${await params()} ${JSON.stringify(await record(S, 4))}`);
        await T("redo()"); await sleep(100); await settled();
        if ((await record(S, 4)).expr !== "=ring") throw new Error("redo does not bring ring back");

        // `2,5`: the editor stays, red, the kernel's words; nothing committed; Esc closes it.
        const head2 = await head();
        await T(`openDimensionEditor(${S}, 4)`);
        await typeEditor("2,5");
        ed = await editor();
        const said = await T("status()");
        if (!ed || !ed.invalid || ed.value !== "2,5") throw new Error(`2,5 leaves the editor ${JSON.stringify(ed)}`);
        if (!said.error || !said.text) throw new Error(`2,5 says ${JSON.stringify(said)}`);
        if (await head() !== head2) throw new Error("2,5 committed");
        await typeEditor("2,5", "Escape");
        if (await editor()) throw new Error("Esc leaves the editor open");

        // Driven: the expression goes ("no longer follows ring"), and the label takes no typing.
        await T(`selectDimension(${S}, 4)`);
        await sleep(100); await settled();
        await evaluate(`document.querySelector('button[data-dim="driven"]').click()`);
        await sleep(100); await settled();
        k = await record(S, 4);
        const drivenSaid = await T("status()");
        if (k.driving !== false || k.expr !== undefined) throw new Error(`driven leaves distance 4 ${JSON.stringify(k)}`);
        if (!/no longer follows ring/.test(drivenSaid.text)) throw new Error(`driven says ${JSON.stringify(drivenSaid)}`);
        await T(`openDimensionEditor(${S}, 4)`);
        if (await editor()) throw new Error("a driven dimension opens an editor");
        if (!/is driven/.test((await T("status()")).text)) throw new Error(`the driven label says ${JSON.stringify(await T("status()"))}`);

        // A tool open (Sketch › move on the polygon): `wid = 3` is refused, the parameters stay.
        await T(`select([${P}])`);
        await key("m", "KeyM", 77);
        if (!(await T("sketchMoveState()"))) throw new Error("M opens no Sketch › move");
        const before = await params();
        if (!(await T(`openDimensionEditor(${S}, 3)`))) throw new Error("no label for diameter 3 in Sketch › move");
        await typeEditor("wid = 3");
        const toolSaid = await T("status()");
        if (!/^wid = \.\.\.: finish .+ first \(OK\), then type it$/.test(toolSaid.text) || await params() !== before) throw new Error(`wid = 3 in a session: ${JSON.stringify(toolSaid)} ${await params()}`);
        await typeEditor("wid = 3", "Escape");
        await key("Escape", "Escape", 27);

        // Part 2, the panel: a parameter change re-solves the sketch, one commit.
        const cell = (name, which) => `document.querySelector('#params-rows .param-row[data-name="${name}"] .param-${which}')`;
        const typeCell = async (name, which, text) => {
            const ok = await evaluate(`(() => { const el = ${cell(name, which)}; if (!el) return false; el.focus(); el.value = ${JSON.stringify(text)};
                el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
            if (!ok) throw new Error(`no ${which} cell for ${name}`);
            await sleep(100); await settled();
        };
        const shape = async (id) => (await T("items()")).find((c) => c.id === id)?.shape;
        const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
        await T("select([])");
        await evaluate(`document.getElementById("params-open").click()`);
        await sleep(100); await settled();
        const head3 = await head();
        await typeCell("plate_r", "expr", "120");
        if (await head() !== head3 + 1) throw new Error(`plate_r 120 is ${(await head()) - head3} commits`);
        if (!near((await shape(P)).r, 120) || !near((await shape(H)).r, 11)) throw new Error(`plate_r 120 leaves ${JSON.stringify([await shape(P), await shape(H)])}`);
        await typeCell("hole_d", "expr", "30");
        if (!near((await shape(H)).r, 15)) throw new Error(`hole_d 30 leaves the hole ${JSON.stringify(await shape(H))}`);
        await T("undo()"); await sleep(100); await settled();
        if ((await T("params()")).hole_d !== 22 || !near((await shape(H)).r, 11)) throw new Error(`one undo of hole_d 30 leaves ${await params()} ${JSON.stringify(await shape(H))}`);

        // hole_d -4: refused whole, the cell red, the sketch named.
        const head4 = await head();
        await typeCell("hole_d", "expr", "-4");
        const refusedSaid = await T("status()");
        if (!(await evaluate(`${cell("hole_d", "expr")}.getAttribute("aria-invalid") === "true"`))) throw new Error("hole_d -4 leaves the cell plain");
        if (!/Sketch \d+ › diameter 3 = -4/.test(refusedSaid.text) || (await T("params()")).hole_d !== 22 || await head() !== head4) throw new Error(`hole_d -4: ${JSON.stringify(refusedSaid)} ${await params()}`);
        await evaluate(`(() => { const el = ${cell("hole_d", "expr")}; el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); })()`);
        await sleep(100); await settled();

        // Rename: the record follows, the label stays ƒx ⌀22.
        await typeCell("hole_d", "name", "hole");
        if ((await record(S, 3)).expr !== "=hole") throw new Error(`the rename leaves diameter 3 ${JSON.stringify(await record(S, 3))}`);
        await until("the label still ƒx ⌀22", async () => (await label(S, 3))?.text === "ƒx ⌀22");

        // Delete: refused, naming the dimension; replace with its value: plain 22, one commit.
        const head5 = await head();
        await evaluate(`${cell("hole", "delete")}.click()`);
        await sleep(100); await settled();
        const note = await evaluate(`document.getElementById("params-note").textContent`);
        if (!note.startsWith("hole is used by Sketch") || await head() !== head5) throw new Error(`the delete of hole: ${JSON.stringify(note)}`);
        await evaluate(`document.querySelector("#params-note .param-replace").click()`);
        await sleep(100); await settled();
        k = await record(S, 3);
        if (k.expr !== undefined || k.value !== 22 || (await T("params()")).hole !== undefined || await head() !== head5 + 1) throw new Error(`replace with its value leaves ${JSON.stringify(k)} ${await params()}`);
        await until("the label ⌀22", async () => (await label(S, 3))?.text === "⌀22");

        // Copy to plane, its offset `plate_t * 10`: the copy keeps the expression and the records'.
        await run({ op: "params", set: { plate_t: 2.5 } });
        await T(`select([${S}])`);
        await sleep(100); await settled();
        await evaluate(`document.getElementById("copy-sketch").click()`);
        await sleep(100); await settled();
        await evaluate(`(() => { const el = document.getElementById("offset"); el.focus(); el.value = "plate_t * 10"; el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); })()`);
        await sleep(100); await settled();
        await evaluate(`document.getElementById("dialog-ok").click()`);
        await sleep(100); await settled();
        const copy = (await T("items()")).find((c) => c.kind === "sketch" && c.id > H);
        if (!copy || copy.offset !== 25 || copy.exprs?.offset !== "=plate_t * 10") throw new Error(`the copy is ${JSON.stringify(copy && { id: copy.id, offset: copy.offset, exprs: copy.exprs })}`);
        if (copy.constraints.find((x) => x.id === 2)?.expr !== "=plate_r") throw new Error(`the copy's distance 2 is ${JSON.stringify(copy.constraints.find((x) => x.id === 2))}`);
        const copyPolygon = (await T("items()")).find((c) => c.plane === copy.id && c.kind === "polygon").id;
        await typeCell("plate_t", "expr", "3");
        if ((await T("items()")).find((c) => c.id === copy.id).offset !== 30) throw new Error("plate_t 3 does not put the copy at 30");
        const head6 = await head();
        await typeCell("plate_r", "expr", "110");
        if (await head() !== head6 + 1 || !near((await shape(P)).r, 110) || !near((await shape(copyPolygon)).r, 110)) throw new Error(`plate_r 110 leaves ${JSON.stringify([await shape(P), await shape(copyPolygon)])}`);

        // Save, load: the expressions and parameters stay, plate_r 112 still moves both.
        const text = await T("save()");
        await T(`load(${JSON.stringify(text)})`);
        await settled();
        const loaded = (await T("items()")).find((c) => c.id === copy.id);
        if (loaded.exprs?.offset !== "=plate_t * 10" || (await record(S, 2)).expr !== "=plate_r" || loaded.constraints.find((x) => x.id === 2)?.expr !== "=plate_r") throw new Error("the load drops an expression");
        if (await params() !== JSON.stringify({ plate_r: 110, plate_t: 3, ring: 80 })) throw new Error(`the load has ${await params()}`);
        await typeCell("plate_r", "expr", "112");
        if (!near((await shape(P)).r, 112) || !near((await shape(copyPolygon)).r, 112)) throw new Error(`after the load, plate_r 112 leaves ${JSON.stringify([await shape(P), await shape(copyPolygon)])}`);
        if (await evaluate(`document.getElementById("stale") !== null`)) throw new Error("the page still has a stale notice");

        // A parameter changed outside the forge (a raw `param` op, as another client writes
        // it): loaded, the plate and its copy stand where the document solves them, with no
        // notice and no commit, and the diameter's label is as it was.
        const { loadWasm } = await import("./package.mjs");
        const kernel = await loadWasm();
        const K = "cadaclysm_blacksmith_";
        const outside = kernel[K + "document_load"](await T("save()"));
        kernel[K + "document_apply"](outside, JSON.stringify({ op: "param", name: "plate_r", value: 100 }), undefined);
        const edited = kernel[K + "document_save"](outside);
        kernel[K + "document_free"](outside);
        await T(`load(${JSON.stringify(edited)})`);
        await settled();
        const loadedHead = await head();
        if (!near((await shape(P)).r, 100) || !near((await shape(copyPolygon)).r, 100)) throw new Error(`the loaded document's plate: ${JSON.stringify([await shape(P), await shape(copyPolygon)])}`);
        if (await evaluate(`document.getElementById("stale") !== null`)) throw new Error("a stale notice on the loaded page");
        await sleep(300); await settled();
        if (await head() !== loadedHead) throw new Error(`the load made ${(await head()) - loadedHead} commits`);
        await evaluate(`document.querySelector('button[data-view="0"]').click()`);   // the load shows Perspective: Top alone draws the labels
        await sleep(100); await settled();
        await key("f", "KeyF", 70);
        await sleep(100); await settled();
        await until("the diameter's label as it was", async () => /⌀22$/.test((await label(S, 3))?.text ?? ""));
        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);

        // Part 3, a fresh page: the hexacopter's top plate (the hole patterned six times, a
        // surface, a solid `plate_t` thick); plate_r 104 -> 110 in the panel widens the plate
        // body from 208 to 220 in one commit, and one undo narrows it back.
        const second = await openForge(cdp, base, "box-fillet", { webgl2 });
        try {
            const E = second.evaluate, T2 = (expr) => E(`window.__forgeTest.${expr}`);
            const run2 = async (cmd) => { await T2(`run(${JSON.stringify(cmd)})`); await sleep(50); await T2("settled()"); };
            await T2("settled()");
            await run2({ op: "params", set: { plate_r: 104, hole_d: 22, hole_ring: 80, plate_t: 2.5 } });
            const S2 = await T2("nextId()"), P2 = S2 + 1, H2 = S2 + 2;
            await run2({ op: "sketch", id: S2, mode: "offset", base: "top", offset: 0 });
            await run2({ op: "add", id: P2, kind: "polygon", plane: S2, shape: { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 } });
            await run2({ op: "add", id: H2, kind: "circle", plane: S2, shape: { cx: 80, cy: 0, r: 11 } });
            await run2({ op: "edit", items: [{ id: S2, constraints: [
                { id: 1, kind: "fix", refs: [{ curve: P2, at: "centre" }] },
                { id: 2, kind: "distance", refs: [{ curve: P2, at: "centre" }, { curve: P2, at: "vertex:0" }], value: 104, driving: true, expr: "=plate_r" },
                { id: 3, kind: "diameter", refs: [{ curve: H2, at: "curve" }], value: 22, driving: true, expr: "=hole_d" },
                { id: 4, kind: "distance", refs: [{ curve: P2, at: "centre" }, { curve: H2, at: "centre" }], value: 80, driving: true, expr: "=hole_ring" }] }] });
            const copies = Array.from({ length: 7 }, (_, k) => H2 + 1 + k);
            await run2({ op: "sketch_pattern", sketch: S2, ids: [H2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies });
            const holes2 = (await T2("items()")).filter((c) => c.plane === S2 && c.kind === "circle").map((c) => c.id);
            if (holes2.length !== 6) throw new Error(`the pattern leaves ${holes2.length} holes`);
            const F = H2 + 8, B = F + 1;
            await run2({ op: "surface", id: F, loops: [[P2], ...holes2.map((n) => [n])], plane: S2 });
            await run2({ op: "solid", id: B, from: F, height: 2.5 });
            await run2({ op: "set", id: B, exprs: { height: "=plate_t" } });
            const width = async () => { const b = await T2(`box(${B})`); return b ? b.hi[0] - b.lo[0] : null; };
            await until("the plate 208 wide", async () => near(await width(), 208));
            await E(`document.getElementById("params-open").click()`);
            await sleep(100); await T2("settled()");
            const headP = await T2("headCount()");
            const ok = await E(`(() => { const el = document.querySelector('#params-rows .param-row[data-name="plate_r"] .param-expr'); if (!el) return false; el.focus(); el.value = "110";
                el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
            if (!ok) throw new Error("no plate_r cell in the second page");
            await sleep(100); await T2("settled()");
            if (await T2("headCount()") !== headP + 1) throw new Error(`plate_r 110 is ${(await T2("headCount()")) - headP} commits`);
            try { await until("the plate 220 wide", async () => near(await width(), 220)); } catch { throw new Error(`plate_r 110 leaves the plate ${await width()} wide`); }
            await T2("undo()"); await sleep(100); await T2("settled()");
            try { await until("the plate 208 wide again", async () => near(await width(), 208)); } catch { throw new Error(`the undo leaves the plate ${await width()} wide`); }
            await sleep(300);
            if (second.errors.length) throw new Error(`errors logged:\n  ${second.errors.join("\n  ")}`);
        } finally {
            await second.close();
        }

        console.log("ok - sketch expressions: hole_d in the dialog's row links diameter 3 (one commit, ƒx ⌀22); a double-click on a label opens its editor, plate_r links it; ring = 80 makes the parameter and links distance 4 in one commit, one undo takes both; 2,5 stays red with the kernel's words; driven drops the expression and takes no typing; a parameter is not made with a tool open; "
            + "in the panel plate_r 120 / hole_d 30 re-solve the plate in one commit each, one undo puts hole_d back, -4 is refused naming the dimension, a rename follows into it, a delete names it and replace with its value unlinks it; copy to plane keeps offset plate_t * 10 and the records' expressions, plate_t and plate_r move both, and a save and load keep it all; "
            + "a parameter changed outside the forge moves the plate on load, no notice, no commit; "
            + "the hexacopter's top plate widens from 208 to 220 with plate_r 110 in one commit, and one undo narrows it back");
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `sketch-expressions${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// An old file upgraded on load (B5): examples/pattern-mirror.json (its sketch has records and no
// node lists) opened as it is (`upgrade: false`) and framed, then opened as the page opens it:
// one commit more, the timeline's last chip "Upgrade sketches", and the views draw the same (at
// most 0.1% of the pixels off by more than 8 in a channel); one undo gives the items back.
async function checkConstraintList(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const T = (expr) => evaluate(`window.__forgeTest.${expr}`);
    const run = async (cmd) => { await T(`run(${JSON.stringify(cmd)})`); await sleep(50); await settled(); };
    const head = () => T("headCount()");
    // The list as the page shows it: hidden or not, the summary, each row's classes, kind,
    // refs and value field.
    const list = () => evaluate(`(() => ({ hidden: document.getElementById("cons").hidden, summary: document.getElementById("cons-summary").textContent,
        rows: [...document.querySelectorAll("#cons-rows .cons-row")].map((r) => ({ id: +r.dataset.id, cls: r.className, kind: r.querySelector(".cons-kind").textContent,
            refs: r.querySelector(".cons-refs").textContent, value: r.querySelector("input")?.value ?? null, disabled: r.querySelector("input")?.disabled ?? null })) }))()`);
    // Real pointer events at the middle of row `id`'s part `sel`.
    const at = async (id, sel = ".cons-kind") => {
        const p = await evaluate(`(() => { const el = document.querySelector('#cons-rows .cons-row[data-id="${id}"] ${sel}'); if (!el) return null; const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        if (!p) throw new Error(`no ${sel} on row ${id}`);
        return p;
    };
    const move = (p) => send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p[0], y: p[1], button: "none", pointerType: "mouse" });
    const click = async (p) => {
        await move(p);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: p[0], y: p[1], button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p[0], y: p[1], button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
        await sleep(150); await settled();
    };
    try {
        await settled();
        await run({ op: "params", set: { arm: 40 } });
        const S = await T("nextId()");
        const L = S + 1, C = S + 2;
        await run({ op: "sketch", id: S, mode: "offset", base: "top", offset: 0 });
        await run({ op: "add", id: L, kind: "line", plane: S, shape: { x0: 0, y0: 0, x1: 40, y1: 0 } });
        await run({ op: "add", id: C, kind: "circle", plane: S, shape: { cx: 40, cy: 0, r: 6 } });
        await run({ op: "edit", items: [{ id: S, constraints: [
            { id: 1, kind: "horizontal", refs: [{ curve: L, at: "start" }, { curve: L, at: "end" }] },
            { id: 2, kind: "fix", refs: [{ curve: L, at: "start" }] },
            { id: 3, kind: "length", refs: [{ curve: L, at: "curve" }], value: 40, expr: "=arm", driving: true },
            { id: 4, kind: "coincident", refs: [{ curve: L, at: "end" }, { curve: C, at: "centre" }] },
            { id: 5, kind: "radius", refs: [{ curve: C, at: "curve" }], value: 6, driving: false }] }] });
        const names = await T("items()");
        const line = names.find((c) => c.id === L).name, circle = names.find((c) => c.id === C).name;

        // 1. Nothing selected: no list. The sketch selected: five rows, one freedom left.
        await T("select([])"); await sleep(100);
        if (!(await list()).hidden) throw new Error("the constraint list shows with nothing selected");
        await T(`select([${S}])`); await sleep(100); await settled();
        let l = await list();
        if (l.hidden) throw new Error("no constraint list with the sketch selected");
        if (l.summary !== "5 constraints · 1 degree of freedom left") throw new Error(`the summary reads ${JSON.stringify(l.summary)}`);
        const want = [["horizontal 1", `${line} start, ${line} end`, null], ["fix 2", `${line} start`, null], ["length 3", line, "arm = 40"],
            ["coincident 4", `${line} end, ${circle} centre`, null], ["radius 5", circle, "(6) driven"]];
        if (JSON.stringify(l.rows.map((r) => [r.kind, r.refs, r.value])) !== JSON.stringify(want)) throw new Error(`the rows read ${JSON.stringify(l.rows)}`);
        if (!l.rows[4].disabled) throw new Error("a driven radius's value can be typed in");
        // A curve of the sketch selected: the same list.
        await T(`select([${C}])`); await sleep(100);
        if ((await list()).rows.length !== 5) throw new Error("no list with a curve of the sketch selected");

        // 2. The pointer over coincident 4's row lights it and its two curves; off the list, nothing.
        await move(await at(4)); await sleep(100);
        let h = await T("constraintHover()");
        if (h.hover?.sketch !== S || h.hover?.id !== 4 || JSON.stringify(h.lit.sort()) !== JSON.stringify([L, C].sort())) throw new Error(`hovering coincident 4's row: ${JSON.stringify(h)}`);
        await move([700, 500]); await sleep(100);
        if ((await T("constraintHover()")).hover !== null) throw new Error("the row stays lit with the pointer off the list");

        // 3. A click on length 3's row selects it: the row marked, the panel's delete takes the constraint.
        await click(await at(3));
        l = await list();
        if (l.rows.find((r) => r.cls.includes("selected"))?.id !== 3) throw new Error(`clicking length 3's row selects ${JSON.stringify(l.rows.filter((r) => r.cls.includes("selected")))}`);
        if (await evaluate(`document.getElementById("delete").textContent`) !== "delete constraint") throw new Error("the panel's delete would not take the selected constraint");

        // 4. arm * 1.5 typed into length 3's value: one commit, the line 60 long, the row following it.
        let head0 = await head();
        const typed = await evaluate(`(() => { const el = document.querySelector('#cons-rows .cons-row[data-id="3"] input'); if (!el) return false; el.focus(); el.value = "=arm * 1.5";
            el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); return true; })()`);
        if (!typed) throw new Error("no value field on length 3's row");
        await sleep(150); await settled();
        let items = await T("items()");
        const k3 = items.find((c) => c.id === S).constraints.find((k) => k.id === 3), ln = items.find((c) => c.id === L).shape;
        if (k3.expr !== "=arm * 1.5" || Math.abs(k3.value - 60) > 1e-9 || Math.abs(Math.hypot(ln.x1 - ln.x0, ln.y1 - ln.y0) - 60) > 1e-6) throw new Error(`=arm * 1.5 leaves ${JSON.stringify({ k3, ln })}`);
        if (await head() !== head0 + 1) throw new Error(`the typed value is ${(await head()) - head0} commits`);
        await until("length 3's row reading arm * 1.5 = 60", async () => (await list()).rows.find((r) => r.id === 3)?.value === "arm * 1.5 = 60", 5000);

        // 5. fix 2 deleted from its row: one commit, four rows, three freedoms, the sketch still
        // listed; one undo brings it back.
        head0 = await head();
        await click(await at(2, "button"));
        l = await list();
        if (l.hidden || JSON.stringify(l.rows.map((r) => r.id)) !== "[1,3,4,5]") throw new Error(`after deleting fix 2: ${JSON.stringify(l)}`);
        if (l.summary !== "4 constraints · 3 degrees of freedom left") throw new Error(`after deleting fix 2 the summary reads ${JSON.stringify(l.summary)}`);
        if (await head() !== head0 + 1) throw new Error(`deleting fix 2 is ${(await head()) - head0} commits`);
        await T("undo()"); await sleep(100); await settled();
        await T(`select([${S}])`); await sleep(100);
        l = await list();
        if (JSON.stringify(l.rows.map((r) => r.id)) !== "[1,2,3,4,5]") throw new Error(`undo leaves ${JSON.stringify(l.rows.map((r) => r.id))}`);

        // 6. Radius driving: fully constrained. A second length of 50 conflicts: over-constrained, its row red.
        await run({ op: "edit", items: [{ id: S, constraints: [...(await T("items()")).find((c) => c.id === S).constraints.map((k) => (k.id === 5 ? { ...k, driving: true } : k))] }] });
        await until("fully constrained", async () => (await list()).summary === "5 constraints · fully constrained", 5000);
        const now = (await T("items()")).find((c) => c.id === S).constraints;
        await run({ op: "edit", items: [{ id: S, constraints: [...now, { id: 6, kind: "length", refs: [{ curve: L, at: "curve" }], value: 50, driving: true }] }] });
        await until("over-constrained", async () => /^6 constraints · over-constrained — length 6 = 50 conflicts$/.test((await list()).summary), 5000);
        if (!(await list()).rows.find((r) => r.id === 6).cls.includes("conflicting")) throw new Error("the conflicting length's row is not marked");

        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `constraint-list${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - constraint list: a sketch's constraints listed with their spots, values and expressions, one freedom left; a row lights its curves, selects its constraint, takes =arm * 1.5 in one commit and deletes fix 2 in one undoable commit; fully constrained, then over-constrained naming the conflicting length");
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(out, `constraint-list${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(shot.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

async function checkUpgrade(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const T = (expr) => evaluate(`window.__forgeTest.${expr}`);
    const head = () => T("headCount()");
    const key = async (k, code, vk) => {
        await evaluate("document.activeElement?.blur?.()");
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
        await sleep(100); await settled();
    };
    // The views, framed, as a PNG (base64) cropped to their box.
    const shot = async () => {
        await key("f", "KeyF", 70);
        await sleep(500); await settled();
        const r = await evaluate(`(() => { const b = document.getElementById("views").getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
        return (await send("Page.captureScreenshot", { format: "png", clip: { ...r, scale: 1 } })).data;
    };
    const text = readFileSync(join(root, "examples", "pattern-mirror.json"), "utf8").replace(/\r\n/g, "\n");
    try {
        await settled();
        await T(`load(${JSON.stringify(text)}, { upgrade: false })`);
        await settled();
        const was = await head();
        const items = JSON.stringify(await T("items()"));
        const before = await shot();

        await T(`load(${JSON.stringify(text)})`);
        await sleep(300); await settled();
        if (await head() !== was + 1) throw new Error(`the load is ${(await head()) - was} commits past the file`);
        const chip = await evaluate(`[...document.querySelectorAll("#timeline .chip")].at(-1)?.title ?? null`);
        if (!/^Upgrade sketches · /.test(chip ?? "")) throw new Error(`the timeline's last chip is ${JSON.stringify(chip)}`);
        const after = await shot();
        // the two pictures compared in the page (its own PNG decoder)
        const diff = await evaluate(`(async () => {
            const read = async (b64) => { const bm = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
                const c = new OffscreenCanvas(bm.width, bm.height); const g = c.getContext("2d"); g.drawImage(bm, 0, 0); return g.getImageData(0, 0, bm.width, bm.height); };
            const a = await read(${JSON.stringify(before)}), b = await read(${JSON.stringify(after)});
            if (a.width !== b.width || a.height !== b.height) return { off: -1, of: 0 };
            let off = 0, drawn = 0;   // drawn: pixels not the corner's colour (the views are not blank)
            for (let i = 0; i < a.data.length; i += 4) {
                if ([0, 1, 2].some((k) => Math.abs(a.data[i + k] - b.data[i + k]) > 8)) off++;
                if ([0, 1, 2].some((k) => Math.abs(a.data[i + k] - a.data[k]) > 8)) drawn++;
            }
            return { off, of: a.width * a.height, drawn };
        })()`);
        if (diff.drawn < diff.of * 0.01) throw new Error(`the views are blank: ${diff.drawn} of ${diff.of} pixels drawn`);
        if (diff.off < 0 || diff.off > diff.of * 0.001) {
            if (out) {
                mkdirSync(out, { recursive: true });
                writeFileSync(join(out, "upgrade-before.png"), Buffer.from(before, "base64"));
                writeFileSync(join(out, "upgrade-after.png"), Buffer.from(after, "base64"));
            }
            throw new Error(`the upgraded file draws otherwise: ${diff.off} of ${diff.of} pixels`);
        }

        await T("undo()");
        await sleep(100); await settled();
        if (await head() !== was) throw new Error(`undo leaves the head at ${await head()}, not ${was}`);
        if (JSON.stringify(await T("items()")) !== items) throw new Error("undo does not give the file's items back");
        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log(`ok - upgrade: pattern-mirror upgrades in one commit, draws as before (${diff.off} of ${diff.of} pixels differ), undo gives the file back`);
    } catch (e) {
        if (out) {
            mkdirSync(out, { recursive: true });
            const s = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (s) writeFileSync(join(out, `upgrade${webgl2 ? "-webgl2" : ""}-failed.png`), Buffer.from(s.data, "base64"));
        }
        throw e;
    } finally {
        await close();
    }
}

// ---- linked parts: insert, build, cut, update, undo, export ------------------------------
async function checkLinks(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    try {
        if (await evaluate(`document.getElementById("parts-group").hidden`)) {
            console.log("ok - links: skipped (this package has no document links: the parts group hides)");
            return;
        }
        const v1 = readFileSync(join(root, "test", "fixtures", "links-pin.json"), "utf8");
        const v2 = readFileSync(join(root, "test", "fixtures", "links-pin-v2.json"), "utf8");
        const run = async (cmd) => {
            const ok = await evaluate(`Promise.resolve(window.__forgeTest.run(${JSON.stringify(cmd)}))`);
            await evaluate("window.__forgeTest.settled()");
            if (ok === false) throw new Error(`${cmd.op} was refused`);
        };
        await run({ op: "part", name: "pin", path: "parts/pin.json", text: v1, bodies: [{ key: "pin", name: "pin" }] });
        const items = await evaluate("window.__forgeTest.items()");
        const pin = items.find((c) => c.kind === "held" && c.name === "pin pin");
        if (!pin) throw new Error(`no held body "pin pin" among ${items.map((c) => `${c.name} (${c.kind})`).join(", ")}`);
        const box = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "primitive", id: box, kind: "box", plane: "top", dims: [30, 30, 8] });
        const cut = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "cut", id: cut, parts: [box, pin.id] });
        const figures = async () => {
            const all = await evaluate("window.__forgeTest.figures()");
            const bad = all.filter((f) => f.error);
            if (bad.length) throw new Error(`bodies in error: ${bad.map((f) => `${f.id}: ${f.error}`).join("; ")}`);
            return { cut: all.find((f) => f.id === cut)?.volume };
        };
        const before = await figures();
        if (!(before.cut > 0 && before.cut < 30 * 30 * 8)) throw new Error(`the cut's volume ${before.cut}`);
        const list = await evaluate(`[...document.querySelectorAll("#links-list li")].map((li) => li.textContent)`);
        if (await evaluate(`document.getElementById("links").hidden`) || !list.some((t) => t.includes("pin") && t.includes("parts/pin.json")))
            throw new Error(`the linked-parts list: ${JSON.stringify(list)}`);
        await run({ op: "part_update", parts: { pin: v2 } });
        const after = await figures();
        if (!(after.cut < before.cut - 1)) throw new Error(`the update moved nothing: cut ${before.cut} -> ${after.cut}`);
        await evaluate("window.__forgeTest.undo()"); await evaluate("window.__forgeTest.settled()");
        const undone = await figures();
        if (Math.abs(undone.cut - before.cut) > 1e-6 * before.cut) throw new Error(`undo: cut ${undone.cut}, was ${before.cut}`);
        await evaluate("window.__forgeTest.redo()"); await evaluate("window.__forgeTest.settled()");
        const step = await evaluate(`window.__forgeTest.exportBase64("step")`);
        const text = Buffer.from(step?.base64 ?? "", "base64").toString("latin1");
        const solids = (text.match(/MANIFOLD_SOLID_BREP/g) ?? []).length;
        if (solids < 1) throw new Error("the STEP export holds no solid");
        // Nested: asm, a part holding the pin as a linked part of its own, inserted; the list
        // shows its pin under it, read at parts/pin.json; a check finds that file changed (v2),
        // the pin's update takes it into asm's copy in one commit (undone), the nested row's
        // relink says it is asm's file's; a part that includes itself is refused.
        const asm = readFileSync(join(root, "test", "fixtures", "links-asm.json"), "utf8");
        const loop = readFileSync(join(root, "test", "fixtures", "links-loop.json"), "utf8");
        await run({ op: "part", name: "asm", path: "parts/asm.json", text: asm, bodies: ["plate", "pin"] });
        const asmPin = (await evaluate("window.__forgeTest.items()")).find((c) => c.kind === "held" && c.name === "asm pin");
        if (!asmPin) throw new Error("no held body \"asm pin\"");
        const pinVolume = async () => {
            const f = (await evaluate("window.__forgeTest.figures()")).find((x) => x.id === asmPin.id);
            if (!f || f.error || !(f.volume > 0)) throw new Error(`asm's pin: ${JSON.stringify(f)}`);
            return f.volume;
        };
        const rowsOf = () => evaluate(`[...document.querySelectorAll("#links-list li")].map((li) => ({ text: li.textContent, nested: li.classList.contains("nested"),
            chip: li.querySelector(".chip")?.textContent, path: li.querySelector(".path")?.textContent,
            buttons: Object.fromEntries([...li.querySelectorAll("button")].map((b) => [b.textContent, { disabled: b.disabled, title: b.title }])) }))`);
        const nestedRow = async () => {
            const r = (await rowsOf()).find((x) => x.nested);
            if (!r || !r.text.includes("asm \u203a pin") || r.path !== "parts/pin.json") throw new Error(`the nested row: ${JSON.stringify(await rowsOf())}`);
            return r;
        };
        await nestedRow();
        const pinBefore = await pinVolume();
        await evaluate(`window.__forgeTest.links.provide(${JSON.stringify({ "parts/asm.json": asm, "parts/pin.json": v1 })})`);
        await evaluate("window.__forgeTest.links.check()");
        if ((await nestedRow()).chip !== "up to date") throw new Error(`against v1 the pin reads ${(await nestedRow()).chip}`);
        await evaluate(`window.__forgeTest.links.provide(${JSON.stringify({ "parts/pin.json": v2 })})`);
        await evaluate("window.__forgeTest.links.check()");
        let row = await nestedRow();
        if (row.chip !== "changed" || row.buttons.update?.disabled !== false) throw new Error(`against v2 the pin: ${JSON.stringify(row)}`);
        if (!row.buttons.relink?.disabled || !/pin is a part inside asm/.test(row.buttons.relink.title) || row.buttons.remove) throw new Error(`the nested row's relink: ${JSON.stringify(row.buttons)}`);
        const headBefore = await evaluate("window.__forgeTest.headCount()");
        if (await evaluate(`window.__forgeTest.links.update(["asm/pin"])`) === false) throw new Error("the nested update was refused");
        await evaluate("window.__forgeTest.settled()");
        const pinAfter = await pinVolume();
        if (!(pinAfter > pinBefore + 1)) throw new Error(`the nested update moved nothing: ${pinBefore} -> ${pinAfter}`);
        if (await evaluate("window.__forgeTest.headCount()") !== headBefore + 1) throw new Error("the nested update is not one commit");
        row = await nestedRow();
        if (row.chip !== "up to date") throw new Error(`after the update the pin reads ${row.chip}`);
        await evaluate("window.__forgeTest.undo()"); await evaluate("window.__forgeTest.settled()");
        if (Math.abs(await pinVolume() - pinBefore) > 1e-6 * pinBefore) throw new Error("undo does not put asm's pin back");
        await evaluate("window.__forgeTest.redo()"); await evaluate("window.__forgeTest.settled()");
        const refused = await evaluate(`Promise.resolve(window.__forgeTest.run(${JSON.stringify({ op: "part", name: "loop", path: "parts/loop.json", text: loop, bodies: ["plate"] })}))`);
        await evaluate("window.__forgeTest.settled()");
        if (refused !== false) throw new Error("a part that includes itself was taken in");
        if ((await evaluate("window.__forgeTest.items()")).some((c) => c.name === "loop plate")) throw new Error("the refused part left a body");
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `links${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        if (errors.length) throw new Error(`the page logged errors:\n  ${errors.join("\n  ")}`);
        console.log(`ok - links: a linked pin cut from a box (${before.cut.toFixed(1)} mm3), updated (${after.cut.toFixed(1)} mm3), undone and redone; STEP with ${solids} solid${solids === 1 ? "" : "s"}; `
            + `nested: asm's own pin listed under it at parts/pin.json, checked changed, updated deep in one commit (${pinBefore.toFixed(1)} -> ${pinAfter.toFixed(1)} mm3) and undone, its relink refused naming asm; a part that includes itself refused`);
    } finally {
        await close();
    }
}

// ---- a CAD file as a linked part, by the button, its dialogs and the list --------------------
async function checkCad(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    try {
        const { loadWasm } = await import("./package.mjs");
        const wasm = await loadWasm();
        const { hasCad, bodyId } = await import("../forge-links.js");
        if (!hasCad(wasm)) {
            console.log("ok - cad: skipped (this package reads no CAD files)");
            return;
        }
        const { fileOf, INCH, MM } = await import("./cad-files.mjs");
        const { convert } = await import("../forge-cad.js");
        const b64 = (bytes) => Buffer.from(bytes).toString("base64");
        const v1 = fileOf(wasm, "step", [{ size: [2, 1, 0.25], name: "Plate", colour: [1, 0, 0] }, { r: 0.25, at: [3, 0, 0], name: "Ball" }], INCH);
        const v2 = fileOf(wasm, "step", [{ r: 0.25, at: [3, 0, 0], name: "Ball" }, { size: [2, 1, 0.5], name: "Plate", colour: [1, 0, 0] }], INCH);
        const inch = 25.4 ** 3;
        // The button, with the picker answering `bytes` as the file `name`.
        const pick = (name, bytes) => evaluate(`(() => {
            const data = Uint8Array.from(atob(${JSON.stringify(b64(bytes))}), (c) => c.charCodeAt(0));
            window.showOpenFilePicker = async () => [{ getFile: async () => new File([data], ${JSON.stringify(name)}) }];
            document.getElementById("part-insert").click();
        })()`);
        const isOpen = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).open`);
        const click = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
        const message = () => evaluate(`document.getElementById("status").textContent`);
        const near = (what, a, b) => { if (!(Math.abs(a - b) <= 1e-6 * Math.abs(b))) throw new Error(`${what}: ${a}, not ${b}`); };
        const volumeOf = async (name) => {
            const it = (await evaluate("window.__forgeTest.items()")).find((c) => c.name === name);
            const f = it && (await evaluate("window.__forgeTest.figures()")).find((x) => x.id === it.id);
            if (!f || f.error) throw new Error(`${name}: ${JSON.stringify(f ?? "no such body")}`);
            return f.volume;
        };
        const row = (key) => evaluate(`(() => { const li = [...document.querySelectorAll("#links-list li")].find((x) => x.textContent.includes(${JSON.stringify(key)}));
            return li && { chip: li.querySelector(".chip")?.textContent, path: li.querySelector(".path")?.textContent }; })()`);

        // A face's round is asked of the worker when a tool needs it (never for every face of a
        // part): remove armed and each face in sight clicked, a flat one is refused in words and
        // a fillet's taken off.
        {
            const [left, top] = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
            const clickAt = async ([x, y]) => { for (const [type, buttons] of [["mouseMoved", 0], ["mousePressed", 1], ["mouseReleased", 0]])
                await send("Input.dispatchMouseEvent", { type, x: left + x, y: top + y, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: buttons || type === "mouseReleased" ? 1 : 0, pointerType: "mouse" }); };
            const spots = await evaluate(`(async () => {
                const r = document.getElementById("overlay").getBoundingClientRect(), found = {};
                for (let j = 1; j < 60; j++) for (let i = 1; i < 60; i++) { const at = [r.width * i / 60, r.height * j / 60], hit = await window.__forgeTest.pick(1, ...at); if (hit) (found[hit.index] ??= []).push(at); }
                return Object.values(found).map((l) => l[l.length >> 1]);
            })()`);
            if (spots.length < 2) throw new Error(`${spots.length} faces of the box in sight`);
            await clickAt(spots[0]);
            await until("the box selected", async () => (await evaluate("window.__forgeTest.selection()")).length === 1);
            const removed = async () => (await evaluate("window.__forgeTest.items()")).some((c) => c.kind === "remove");
            let flat = 0;
            for (const at of spots) {
                if (!await evaluate(`document.getElementById("remove").getAttribute("aria-pressed") === "true"`)) await click("remove");
                await evaluate(`document.getElementById("status").textContent = ""`);
                await clickAt(at);
                await until("remove's answer", async () => await removed() || /remove takes a fillet's/.test(await message()));
                if (await removed()) break;
                flat++;
            }
            if (!await removed() || !flat) throw new Error(`remove on ${spots.length} faces: ${flat} flat, ${await removed() ? "a" : "no"} fillet taken off`);
            await settled();
            for (let i = 0; i < 4 && await removed(); i++) { await evaluate("window.__forgeTest.undo()"); await settled(); }
        }

        // Cancelled while it converts: nothing comes in, and the page is as it was.
        const count = await evaluate("window.__forgeTest.headCount()");
        await evaluate(`window.__cadStages = []; new MutationObserver(() => window.__cadStages.push(document.getElementById("cad-text").textContent)).observe(document.getElementById("cad-text"), { childList: true })`);
        await pick("bracket.step", v1);
        await until("the progress dialog", () => isOpen("cad-dialog"));
        await click("cad-cancel");
        await until("the cancel", async () => !(await isOpen("cad-dialog")));
        await sleep(1500);
        if (await isOpen("part-dialog") || await evaluate("window.__forgeTest.headCount()") !== count) throw new Error("a cancelled conversion went on");
        // A mesh is refused by name, before any conversion.
        await pick("scan.stl", new TextEncoder().encode("solid x\nendsolid x\n"));
        await until("the mesh refused", async () => /scan\.stl.*is a mesh/.test(await message()));
        if (await isOpen("cad-dialog") || await isOpen("part-dialog")) throw new Error("a mesh opened a dialog");
        // A file that is not what its name says: the converter's own words.
        await pick("broken.step", new TextEncoder().encode("not a step file"));
        await until("the broken file refused", async () => /insert part: broken\.step: /.test(await message()));

        // Picked, converted, its two bodies offered.
        await evaluate("window.__cadStages.length = 0");
        await pick("bracket.step", v1);
        await until("the part dialog", () => isOpen("part-dialog"));
        const stages = await evaluate("window.__cadStages");
        if (!stages.some((s) => /converting body 2 of 2/.test(s))) throw new Error(`the progress said ${JSON.stringify(stages)}`);
        const offered = await evaluate(`({ bodies: [...document.querySelectorAll("#part-bodies label")].map((l) => l.textContent.trim()), note: document.getElementById("part-note").textContent,
            params: document.querySelectorAll("#part-params input").length, shown: ["part-params", "part-config-row"].filter((id) => document.getElementById(id).getClientRects().length),
            name: document.getElementById("part-name").value })`);
        if (offered.bodies.join() !== "Plate,Ball" || !/2 bodies; in inches/.test(offered.note) || offered.params || offered.shown.length || offered.name !== "bracket") throw new Error(`the dialog: ${JSON.stringify(offered)}`);
        if (out) {
            mkdirSync(out, { recursive: true });
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `cad-dialog${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        await evaluate(`document.querySelector("#part-dialog button[value=ok]").click()`);
        await until("the part", async () => (await evaluate("window.__forgeTest.items()")).some((c) => c.name === "bracket Ball"));
        await settled();
        near("the inch plate in the mm document", await volumeOf("bracket Plate"), 0.5 * inch);
        const items = await evaluate("window.__forgeTest.items()");
        const plate = items.find((c) => c.name === "bracket Plate").id;
        const box = await evaluate("window.__forgeTest.nextId()");
        const run = async (cmd) => {
            const ok = await evaluate(`Promise.resolve(window.__forgeTest.run(${JSON.stringify(cmd)}))`);
            await settled();
            if (ok === false) throw new Error(`${cmd.op} was refused: ${await message()}`);
        };
        await run({ op: "primitive", id: box, kind: "box", plane: "top", dims: [10, 10, 60] });
        await run({ op: "cut", id: box + 1, parts: [plate, box] });
        const cutVolume = async () => (await evaluate("window.__forgeTest.figures()")).find((f) => f.id === box + 1)?.volume;
        const cut = await cutVolume();
        if (!(cut > 0 && cut < 0.5 * inch - 1)) throw new Error(`the cut plate's volume ${cut}`);

        // Checked: the same bytes are up to date, others changed; updated and undone.
        const provide = (path, bytes) => evaluate(`window.__forgeTest.links.provide({ ${JSON.stringify(path)}: Uint8Array.from(atob(${JSON.stringify(b64(bytes))}), (c) => c.charCodeAt(0)) })`);
        await evaluate("window.__forgeTest.links.check()");
        if ((await row("bracket"))?.chip !== "up to date" || (await row("bracket")).path !== "bracket.step") throw new Error(`the file unchanged reads ${JSON.stringify(await row("bracket"))}`);
        await provide("bracket.step", v2);
        await evaluate("window.__forgeTest.links.check()");
        if ((await row("bracket"))?.chip !== "changed") throw new Error(`the file changed reads ${JSON.stringify(await row("bracket"))}`);
        if (await evaluate(`window.__forgeTest.links.update(["bracket"])`) === false) throw new Error(`the update was refused: ${await message()}`);
        await settled();
        near("the ball after the update", await volumeOf("bracket Ball"), 4 / 3 * Math.PI * 0.25 ** 3 * inch);
        const moved = await cutVolume();
        if (!(moved > cut + 1) || (await row("bracket")).chip !== "up to date") throw new Error(`the update: cut ${cut} -> ${moved}, ${JSON.stringify(await row("bracket"))}`);
        await evaluate("window.__forgeTest.undo()"); await settled();
        near("the cut after an undo", await cutVolume(), cut);
        if ((await row("bracket")).chip === "up to date") throw new Error("the undone copy reads up to date");
        await evaluate("window.__forgeTest.redo()"); await settled();

        // Edited: the ball unticked goes.
        await evaluate(`[...document.querySelectorAll("#links-list li")].find((x) => x.textContent.includes("bracket")).querySelectorAll("button").forEach((b) => { if (/^edit/.test(b.textContent)) b.click(); })`);
        await until("the edit dialog", () => isOpen("part-dialog"));
        await evaluate(`(() => { for (const b of document.querySelectorAll("#part-bodies input")) if (b.value === "Ball") b.checked = false; document.querySelector("#part-dialog button[value=ok]").click(); })()`);
        await until("the ball gone", async () => !(await evaluate("window.__forgeTest.items()")).some((c) => c.name === "bracket Ball"));
        await settled();

        // Nested: a part file that holds the CAD file as a part of its own, updated deep.
        const made = convert(wasm, v1, { name: "bracket.step", sha256: (await import("node:crypto")).createHash("sha256").update(v1).digest("hex") });
        const { Model } = await import("../forge-model.js"), { command } = await import("../forge-commands.js");
        const inner = wasm.cadaclysm_blacksmith_document_new("mm");
        command(wasm, new Model(wasm, inner), inner, { op: "part", name: "bracket", path: "bracket.step", text: made.text, cad: true, bodies: ["Plate"] });
        wasm.cadaclysm_blacksmith_document_apply(inner, JSON.stringify({ op: "add", node: { id: "b1", kind: "part.body", body: "plate", solids: [bodyId("bracket", "Plate")] } }), undefined);
        await run({ op: "part", name: "host", path: "sub/host.json", text: wasm.cadaclysm_blacksmith_document_save(inner), bodies: ["plate"] });
        near("the nested plate", await volumeOf("host plate"), 0.5 * inch);
        // A part's bodies are out in the worker until it answers for them, and the page knows
        // (with them, the host's plate, given a head by the same command).
        const out0 = await evaluate(`(async () => { await window.__forgeTest.run(${JSON.stringify({ op: "part", name: "again", path: "again.step", text: made.text, cad: true, bodies: ["Plate", "Ball"] })}); return window.__forgeTest.pendingJobs(); })()`);
        if (!(out0 >= 2)) throw new Error(`${out0} bodies out right after a part of 2 went in`);
        await settled();
        const unbuilt = (await evaluate("window.__forgeTest.bodies()")).filter((b) => b.faces === null);
        if (unbuilt.length) throw new Error(`settled with ${unbuilt.map((b) => b.name).join(", ")} not built`);
        await run({ op: "part_remove", name: "again" });
        await provide("sub/bracket.step", v2);
        await evaluate("window.__forgeTest.links.check()");
        if ((await row("host \u203a bracket"))?.chip !== "changed") throw new Error(`the nested CAD file changed reads ${JSON.stringify(await row("host \u203a bracket"))}`);
        if (await evaluate(`window.__forgeTest.links.update(["host/bracket"])`) === false) throw new Error(`the nested update was refused: ${await message()}`);
        await settled();
        near("the nested plate updated", await volumeOf("host plate"), inch);
        if ((await row("host \u203a bracket")).chip !== "up to date") throw new Error(`after the nested update: ${JSON.stringify(await row("host \u203a bracket"))}`);

        const step = await evaluate(`window.__forgeTest.exportBase64("step")`);
        if (!/MANIFOLD_SOLID_BREP/.test(Buffer.from(step?.base64 ?? "", "base64").toString("latin1"))) throw new Error("the STEP export holds no solid");
        if (out) {
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `cad${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        if (errors.length) throw new Error(`the page logged errors:\n  ${errors.join("\n  ")}`);
        console.log(`ok - cad: an inch STEP file picked, converted in the worker (${stages.length} steps shown), in at its true size (${(0.5 * inch).toFixed(1)} mm3) and cut (${cut.toFixed(1)}), `
            + `checked, updated (${moved.toFixed(1)}), undone, redone, edited; a conversion cancelled; a mesh and a broken file refused; one nested in a part updated deep`);
    } finally {
        await close();
    }
}

// ---- Annotate: PMI on a face, by the button, a click and the dialog ----------------------
// A box alone on the Solid tab, Annotate pressed, its top clicked in Top: a datum, then a
// flatness, each added with the dialog's button. The items stay on the box through a cut, one
// undo takes the flatness back, and the STEP export writes them as AP242.
async function checkAnnotate(cdp, base, { webgl2, out }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const settled = () => evaluate("window.__forgeTest.settled()");
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    try {
        if (await evaluate(`document.getElementById("annotate").hidden`)) {
            console.log("ok - annotate: skipped (this package has no PMI: the button hides)");
            return;
        }
        const run = async (cmd) => {
            const ok = await evaluate(`Promise.resolve(window.__forgeTest.run(${JSON.stringify(cmd)}))`);
            await settled();
            if (ok === false) throw new Error(`${cmd.op} was refused`);
        };
        const entries = (id) => evaluate(`(window.__forgeTest.items().find((c) => c.id === ${id})?.pmi ?? []).map((e) => [e.item, e.faces.length, e.label ?? e.type])`);
        const box = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "primitive", id: box, kind: "box", plane: "top", dims: [30, 30, 40] });
        await evaluate(`window.__forgeTest.select([${box}])`);
        await evaluate(`document.getElementById("tab-solid").click()`);
        await frame();
        const button = await evaluate(`(() => { const b = document.getElementById("annotate"), r = b.getBoundingClientRect(); return { off: b.disabled, w: r.width }; })()`);
        if (button.off || !(button.w > 0)) throw new Error(`the Annotate button with a solid selected: ${JSON.stringify(button)}`);
        const id = await evaluate("window.__forgeTest.nextId()");
        await evaluate(`document.getElementById("annotate").click()`);
        await until("the Annotations item", () => evaluate(`window.__forgeTest.items().some((c) => c.id === ${id} && c.kind === "annotate")`), 20000);
        await settled();
        // The top face in Top (a selected solid shows in Perspective), clicked off its middle.
        await evaluate(`document.querySelector('#viewbar [data-view="0"]').click()`);
        await frame(); await sleep(500); await frame();
        const origin = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
        const clickTop = async () => {
            const q = await evaluate("window.__forgeTest.screenOf(0, [6, 6, 40])");
            const [x, y] = [origin[0] + q[0], origin[1] + q[1]];
            const mouse = (type, px, py) => send("Input.dispatchMouseEvent", { type, x: px, y: py, button: type === "mouseMoved" ? "none" : "left",
                buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, pointerType: "mouse" });
            await mouse("mouseMoved", x - 6, y - 6);
            await mouse("mouseMoved", x, y);
            await sleep(250);
            await mouse("mousePressed", x, y);
            await mouse("mouseReleased", x, y);
            await until("the picked face in the dialog", () => evaluate(`/face/.test(document.getElementById("picks").textContent)`), 10000);
        };
        const add = async (item, fields, count) => {
            await clickTop();
            await evaluate(`(() => { const e = document.getElementById("pmi-item"); e.value = ${JSON.stringify(item)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
            await frame();
            await evaluate(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(fields)})) document.getElementById(k).value = v; document.getElementById("pmi-add").click(); })()`);
            await until(`item ${count}`, async () => (await entries(id)).length === count, 20000);
            await settled();
        };
        await add("datum", { "pmi-label": "A" }, 1);
        await add("tolerance", { "pmi-type": "flatness", "pmi-value": "0.05", "pmi-datums": "" }, 2);
        const want = JSON.stringify([["datum", 1, "A"], ["tolerance", 1, "flatness"]]);
        if (JSON.stringify(await entries(id)) !== want) throw new Error(`the items: ${JSON.stringify(await entries(id))}`);
        const rows = await evaluate(`[...document.querySelectorAll("#pmi-list .pmi-entry span")].map((e) => e.textContent)`);
        if (JSON.stringify(rows) !== JSON.stringify(["1. datum A", "2. flatness 0.05"])) throw new Error(`the dialog lists ${JSON.stringify(rows)}`);
        if (out) {
            mkdirSync(out, { recursive: true });
            await sleep(500);
            const shot = await send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `annotate${webgl2 ? "-webgl2" : ""}.png`), Buffer.from(shot.data, "base64"));
        }
        // One undo takes the flatness back, redo returns it.
        await evaluate("window.__forgeTest.undo()"); await settled();
        if ((await entries(id)).length !== 1) throw new Error(`undo left ${JSON.stringify(await entries(id))}`);
        await evaluate("window.__forgeTest.redo()"); await settled();
        const pin = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "primitive", id: pin, kind: "cylinder", plane: "top", dims: [3, 60] });
        const cut = await evaluate("window.__forgeTest.nextId()");
        await run({ op: "cut", id: cut, parts: [id, pin] });
        const bad = (await evaluate("window.__forgeTest.figures()")).filter((f) => f.error);
        if (bad.length) throw new Error(`bodies in error: ${bad.map((f) => `${f.id}: ${f.error}`).join("; ")}`);
        await evaluate(`window.__forgeTest.select([${cut}])`);
        const step = await evaluate(`window.__forgeTest.exportBase64("step")`);
        const text = Buffer.from(step?.base64 ?? "", "base64").toString("latin1");
        for (const word of ["AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF", "FLATNESS_TOLERANCE", "DATUM_FEATURE"])
            if (!text.includes(word)) throw new Error(`the STEP export of the cut has no ${word}`);
        if (errors.length) throw new Error(`the page logged errors:\n  ${errors.join("\n  ")}`);
        console.log("ok - annotate: a click on a box's top takes datum A and a flatness of 0.05, listed in the dialog, undone and redone; kept through a cut and written to STEP as AP242");
    } finally {
        await close();
    }
}

// ---- a click in a sketch selects curves only -------------------------------------------
// box-fillet in Top: a line drawn over the box is selected, so the page is in its sketch.
// A click on empty sketch space over the box (plain, then Ctrl) leaves the selection as it
// was; nothing selected but still in the sketch, the same click selects nothing. A click on
// the line selects it. On the Solid tab the same click selects the box, and so it does after
// Esc out of the sketch.
async function checkSketchSelect(cdp, base, { webgl2 }) {
    const { send, evaluate, errors, close } = await openForge(cdp, base, "box-fillet", { webgl2 });
    const frame = () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const origin = await evaluate(`(() => { const r = document.getElementById("overlay").getBoundingClientRect(); return [r.left, r.top]; })()`);
    const local = async (p) => {
        const q = await evaluate(`window.__forgeTest.screenOf(0, ${JSON.stringify(p)})`);
        if (!q) throw new Error(`no pixel for ${JSON.stringify(p)} in Top`);
        return q;
    };
    const page = (q) => [origin[0] + q[0], origin[1] + q[1]];
    const mouse = (type, [x, y], modifiers = 0) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, modifiers, pointerType: "mouse" });
    async function click(px, modifiers = 0) {
        await mouse("mouseMoved", [px[0] - 6, px[1] - 6], modifiers);
        await mouse("mouseMoved", px, modifiers);
        await sleep(250);
        await mouse("mousePressed", px, modifiers);
        await mouse("mouseReleased", px, modifiers);
        await sleep(400);
        await evaluate("window.__forgeTest.settled()");
    }
    const key = async (k, code, vk) => {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
        await frame();
    };
    const selection = () => evaluate("window.__forgeTest.selection()");
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    try {
        await evaluate(`document.querySelector('#viewbar [data-view="0"]').click()`);
        await frame(); await sleep(300);
        await key("f", "KeyF", 70);
        await frame(); await sleep(500); await frame();
        await evaluate(`window.__forgeTest.snap({ on: false })`);
        // Empty sketch space over the box, and the box under it.
        const emptyAt = await local([4, 6, 10]);
        const box = await evaluate(`window.__forgeTest.pick(0, ${emptyAt[0]}, ${emptyAt[1]})`);
        if (!box) throw new Error("no body under the empty spot");
        // A line across the box, drawn with the tool's button: selected when done.
        await evaluate(`document.querySelector("#ribbon-sketch [data-kind=line]").click()`);
        await frame(); await sleep(300); await frame();
        await click(page(await local([-6, -4, 0])));
        await click(page(await local([6, -4, 0])));
        await key("Escape", "Escape", 27);   // the line tool put down, if it is still in hand
        const line = (await evaluate("window.__forgeTest.items()")).filter((c) => c.kind === "line").pop();
        if (!line) throw new Error("no line drawn");
        await evaluate(`window.__forgeTest.select([${line.id}])`);
        await frame();
        if (!same(await selection(), [line.id])) throw new Error(`the line is not selected: ${JSON.stringify(await selection())}`);

        // 1. Empty space over the box, plain and with Ctrl: the box stays unselected.
        await click(page(emptyAt));
        let s = await selection();
        if (s.includes(box.body)) throw new Error(`a click on empty sketch space selected the box: ${JSON.stringify(s)}`);
        await click(page(emptyAt), 2);
        s = await selection();
        if (s.includes(box.body)) throw new Error(`a Ctrl-click on empty sketch space selected the box: ${JSON.stringify(s)}`);
        // 2. Nothing selected, still in the sketch: the same click selects nothing.
        await evaluate("window.__forgeTest.select([])");
        await click(page(emptyAt));
        s = await selection();
        if (s.length) throw new Error(`in the sketch with nothing selected, the click selected ${JSON.stringify(s)}`);
        // 3. A click on the line selects it.
        await click(page(await local([0, -4, 10])));
        s = await selection();
        if (!same(s, [line.id])) throw new Error(`a click on the line selected ${JSON.stringify(s)}, not the line`);
        // 4. The Solid tab: the same click selects the box.
        await evaluate(`document.getElementById("tab-solid").click()`);
        await frame();
        await click(page(emptyAt));
        s = await selection();
        if (!same(s, [box.body])) throw new Error(`on the Solid tab the click selected ${JSON.stringify(s)}, not the box`);
        // 5. Back in the sketch (the line selected), Esc leaves it: the click selects the box.
        await evaluate(`window.__forgeTest.select([${line.id}])`);
        await frame();
        if (await evaluate(`document.getElementById("tab-sketch").getAttribute("aria-selected")`) !== "true") throw new Error("the line selected does not show the Sketch tab");
        await click(page(emptyAt));
        if ((await selection()).includes(box.body)) throw new Error("back in the sketch, the click selected the box");
        await key("Escape", "Escape", 27);
        await click(page(emptyAt));
        s = await selection();
        if (!same(s, [box.body])) throw new Error(`after Esc the click selected ${JSON.stringify(s)}, not the box`);

        await sleep(300);
        if (errors.length) throw new Error(`errors logged:\n  ${errors.join("\n  ")}`);
        console.log("ok - sketch select: empty sketch space over a body selects no body (plain, Ctrl, nothing selected), a curve is selected, the Solid tab and Esc bring body clicks back");
    } finally {
        await close();
    }
}

async function main() {
    if (!existsSync(join(root, "pkg", "cadaclysm_bg.wasm"))) throw new Error("no pkg/: run `npm run setup` first");
    const all = readdirSync(join(root, "examples")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
    const asked = flag("--all") ? all : options("--example").length ? options("--example").map((e) => e.replace(/\.json$/, "")) : ["box-fillet"];
    for (const e of asked) if (!all.includes(e)) throw new Error(`no examples/${e}.json`);
    const out = options("--out")[0] ? resolve(options("--out")[0]) : null;
    const pins = JSON.parse(readFileSync(join(root, "test", "fixtures", "forge-pins.json"), "utf8"));

    const port = await freePort();
    const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(port)], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((ok) => server.stdout.once("data", ok));
    const profile = mkdtempSync(join(tmpdir(), "forge-chrome-"));
    const chrome = findChrome();
    const { child, url } = await launch(chrome, profile);
    const cdp = new Cdp(url);
    let failed = 0;
    try {
        await cdp.open();
        for (const name of asked) {
            try {
                await checkExample(cdp, `http://127.0.0.1:${port}`, name, { webgl2: flag("--webgl2"), out, pins });
            } catch (e) {
                failed++;
                console.error(`not ok - ${name}: ${e.message}`);
                break;
            }
        }
        if (!failed && !flag("--no-ribbons")) {
            try {
                await checkRibbons(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2") });
            } catch (e) {
                failed++;
                console.error(`not ok - ribbons: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-snap")) {
            try {
                await checkSnap(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - snap: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-sketch-select")) {
            try {
                await checkSketchSelect(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2") });
            } catch (e) {
                failed++;
                console.error(`not ok - sketch select: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-sketch-tools")) {
            try {
                await checkSketchCopies(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - sketch tools: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-sketch-copy")) {
            try {
                await checkSketchCopy(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - sketch copy: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-solid-tools")) {
            try {
                await checkSolidCopies(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - solid tools: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-move")) {
            try {
                await checkMove(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - move: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-sketch-move")) {
            try {
                await checkSketchMove(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - sketch move: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-airfoil")) {
            try {
                await checkAirfoil(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - airfoil: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-expressions")) {
            try {
                await checkExpressions(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2") });
            } catch (e) {
                failed++;
                console.error(`not ok - expressions: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-parameters")) {
            try {
                await checkParameters(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2") });
            } catch (e) {
                failed++;
                console.error(`not ok - parameters: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-configurations")) {
            try {
                await checkConfigurations(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2") });
            } catch (e) {
                failed++;
                console.error(`not ok - configurations: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-param-history")) {
            try {
                await checkParamHistory(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2") });
            } catch (e) {
                failed++;
                console.error(`not ok - parameter history: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-sketch-expressions")) {
            try {
                await checkSketchExpressions(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - sketch expressions: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-sketch-counts")) {
            try {
                await checkSketchCounts(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - sketch counts: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-constraint-list")) {
            try {
                await checkConstraintList(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - constraint list: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-upgrade")) {
            try {
                await checkUpgrade(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - upgrade: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-references")) {
            try {
                await checkReferences(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), shots: options("--shots")[0] });
            } catch (e) {
                failed++;
                console.error(`not ok - references: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-links")) {
            try {
                await checkLinks(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - links: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-cad")) {
            try {
                await checkCad(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - cad: ${e.message}`);
            }
        }
        if (!failed && !flag("--no-annotate")) {
            try {
                await checkAnnotate(cdp, `http://127.0.0.1:${port}`, { webgl2: flag("--webgl2"), out });
            } catch (e) {
                failed++;
                console.error(`not ok - annotate: ${e.message}`);
            }
        }
    } finally {
        cdp.close();
        const exited = new Promise((ok) => child.once("exit", ok));
        child.kill();
        server.kill();
        await Promise.race([exited, sleep(5000)]);
        // Chrome's helpers can hold a file a moment longer: a profile left in the temp folder is no failure.
        try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* left behind */ }
    }
    if (failed) process.exit(1);
}

main().catch((e) => { console.error(`browser: ${e.message}`); process.exit(1); });
