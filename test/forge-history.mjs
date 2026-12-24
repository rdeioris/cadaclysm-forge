// The timeline's commits (forge-history.js): read off the log and, on a kernel that has it, off the
// history alone -- the same commits, heads and commands; the same items but where a command wrote a
// node again.
import assert from "node:assert";
import { loadWasm } from "./package.mjs";
import { Model } from "../forge-model.js";
import { command } from "../forge-commands.js";
import { readHistory } from "../forge-history.js";

const wasm = await loadWasm(), K = "cadaclysm_blacksmith_";
const doc = wasm[K + "document_new"]("mm"), model = new Model(wasm, doc);
const run = (cmd) => { wasm[K + "document_evaluate"](doc, false); return command(wasm, model, doc, cmd); };
const light = typeof wasm[K + "document_history"] === "function";
const read = () => {
    const full = readHistory(wasm, doc), brief = readHistory(wasm, doc, true);
    const sorted = (h) => ({ ...h, history: h.history.map((c) => ({ ...c, added: [...c.added].sort(), touched: [...c.touched].sort(), removed: [...c.removed].sort() })) });
    assert.deepStrictEqual(sorted(brief), sorted(full));
    return full;
};
assert.deepStrictEqual([read().history, read().head], [[], 0]);
run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [30, 30, 30] });
run({ op: "primitive", id: 2, kind: "sphere", plane: "top", dims: [8] });
run({ op: "set", id: 2, dims: [9] });
run({ op: "delete", ids: [2] });
{
    const { history, head } = read();
    assert.deepStrictEqual(history.map((c) => c.op), ["primitive", "primitive", "set", "delete"]);
    assert.deepStrictEqual([history[0].added, history[2].touched, history[3].removed, head], [[1], [2], [2], 4]);
}
model.refresh(wasm[K + "document_undo"](doc));
model.refresh(wasm[K + "document_undo"](doc));
{
    const { history, head, headCommit } = read();
    assert.deepStrictEqual([history.length, head, headCommit], [4, 2, history[1].id], "the undone ones still stand on the line");
}
if (light) {
    // The light read never writes an op out.
    let logs = 0;
    const seen = new Proxy(wasm, { get: (t, k) => (k === `${K}document_log` ? () => { logs++; throw new Error("the log"); } : t[k]) });
    readHistory(seen, doc, true);
    assert.equal(logs, 0);
}
wasm[K + "document_free"](doc);
console.log(`forge-history: ok${light ? " (the light read too)" : ""}`);
