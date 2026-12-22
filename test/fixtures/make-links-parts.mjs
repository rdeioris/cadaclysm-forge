// Writes test/fixtures/links-pin.json and links-pin-v2.json: the part files the browser
// check's linked part comes from (a pin of radius r, 10 high, on a 2-high r + 2 head, marked
// as the body `pin`), v2 with r 4 for 3; links-asm.json, a part holding that pin as a linked
// part of its own (at `pin.json`, beside it) on a 30 x 30 x 2 plate, its bodies `plate` and
// `pin`; and links-loop.json, the same with its pin linked at `loop.json`: itself.
// Run once: node test/fixtures/make-links-parts.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { loadWasm } from "../package.mjs";
const wasm = await loadWasm();
const K = "cadaclysm_blacksmith_";
for (const [file, r] of [["links-pin.json", 3], ["links-pin-v2.json", 4]]) {
    const doc = wasm[K + "document_new"]("mm");
    const apply = (op) => wasm[K + "document_apply"](doc, JSON.stringify(op), undefined);
    apply({ op: "param", name: "r", value: r });
    apply({ op: "add", node: { id: "shank", kind: "solid.cylinder", r: "=r", h: 10 } });
    apply({ op: "add", node: { id: "head", kind: "solid.cylinder", r: "=r + 2", h: 2 } });
    apply({ op: "add", node: { id: "pin_solid", kind: "solid.join", solids: ["shank", "head"] } });
    apply({ op: "add", node: { id: "body", kind: "part.body", body: "pin", solids: ["pin_solid"] } });
    writeFileSync(new URL(file, import.meta.url), wasm[K + "document_save"](doc));
    wasm[K + "document_free"](doc);
}
const pin = readFileSync(new URL("links-pin.json", import.meta.url), "utf8");
for (const [file, link] of [["links-asm.json", "pin.json"], ["links-loop.json", "loop.json"]]) {
    const doc = wasm[K + "document_new"]("mm");
    const apply = (op) => wasm[K + "document_apply"](doc, JSON.stringify(op), undefined);
    apply({ op: "component", name: "pin", document: pin, link: { path: link } });
    apply({ op: "add", node: { id: "pin_part", kind: "component.derive", component: "pin", bodies: ["pin"] } });
    apply({ op: "add", node: { id: "pin_solid", kind: "value", value: "=pin_part.bodies.pin" } });
    apply({ op: "add", node: { id: "plate_solid", kind: "solid.cuboid", x: 30, y: 30, z: 2 } });
    apply({ op: "add", node: { id: "plate", kind: "part.body", body: "plate", solids: ["plate_solid"] } });
    apply({ op: "add", node: { id: "body", kind: "part.body", body: "pin", solids: ["pin_solid"] } });
    writeFileSync(new URL(file, import.meta.url), wasm[K + "document_save"](doc));
    wasm[K + "document_free"](doc);
}
console.log("wrote links-pin.json, links-pin-v2.json, links-asm.json, links-loop.json");
