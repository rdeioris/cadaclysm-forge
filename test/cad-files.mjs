// CAD files for the checks of CAD parts, written by the kernel from bodies made here (no file of
// anyone's is kept in the repository). Shared by forge-cad.mjs and browser.mjs; no test itself.
//
//   fileOf(wasm, ext, list, unit?)   the bytes of a "step", "sat", "3dm" or "brep" file of the
//                                    bodies `[{ size: [x, y, z] | r, at?, name?, colour? }]`,
//                                    boxes or balls, their numbers in `unit` (MM)
const K = "cadaclysm_blacksmith_";
const WHOLE = 0xffffffff;   // `coloured`: no one face, the body
export const METRE = 0, MM = 1, INCH = 2;
const enc = (s) => new TextEncoder().encode(s);

function solidsOf(k, list) {
    const doc = k("document_new", "mm");
    try {
        const add = (node) => k("document_apply", doc, JSON.stringify({ op: "add", node }), undefined);
        list.forEach((b, i) => {
            add(b.r ? { id: `s${i}`, kind: "solid.sphere", r: b.r } : { id: `s${i}`, kind: "solid.cuboid", x: b.size[0], y: b.size[1], z: b.size[2] });
            add({ id: `t${i}`, kind: "solid.translate", solid: `s${i}`, by: b.at ?? [0, 0, 0] });
        });
        const bad = JSON.parse(k("document_evaluate", doc, false)).filter((s) => s.error);
        if (bad.length) throw new Error(JSON.stringify(bad));
        return list.map((b, i) => {
            let s = k("document_result_solid", doc, `t${i}`);
            if (b.colour) s = k("coloured", s, WHOLE, ...b.colour);
            if (b.name) s = k("named", s, b.name);
            return s;
        });
    } finally { k("document_free", doc); }
}

export function fileOf(wasm, ext, list, unit = MM) {
    const k = (name, ...args) => wasm[K + name](...args);
    const solids = new Uint32Array(solidsOf(k, list));
    try {
        if (ext === "step") {
            // The writer names no body of several: written in here.
            let i = 0;
            return enc(k("step", solids, undefined, unit).replace(/MANIFOLD_SOLID_BREP\(''/g, () => `MANIFOLD_SOLID_BREP('${list[i++].name ?? ""}'`));
        }
        if (ext === "sat") return enc(k("sat_text", solids, unit));
        if (ext === "3dm") return k("3dm_bytes", solids, unit).bytes;
        return enc(k("brep_text", solids));
    } finally { for (const s of solids) k("solid_free", s); }
}
