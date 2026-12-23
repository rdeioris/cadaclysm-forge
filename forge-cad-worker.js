// The worker a CAD file is converted in (forge-cad.js `convert`), one for each conversion: the
// page keeps answering, a cancel ends the worker, and its memory goes with it. Page to worker:
// `{ bytes, name, sha256, was }`. Worker to page: `{ kind: "progress", stage, i, n }`, then
// `{ kind: "done", text, info }` or `{ kind: "error", message }`.
import * as wasm from "./pkg/index.js";
import { convert } from "./forge-cad.js";

self.onmessage = async ({ data }) => {
    try {
        self.postMessage({ kind: "progress", stage: "load", i: 0, n: 1 });
        await wasm.load();
        const { text, info } = convert(wasm, data.bytes, {
            name: data.name, sha256: data.sha256, was: data.was,
            report: (stage, i, n) => self.postMessage({ kind: "progress", stage, i, n }),
        });
        self.postMessage({ kind: "done", text, info });
    } catch (e) {
        const trap = e instanceof WebAssembly.RuntimeError;
        self.postMessage({ kind: "error", message: trap ? `the kernel stopped on this file (${e.message})` : String(e?.message ?? e) });
    }
};
