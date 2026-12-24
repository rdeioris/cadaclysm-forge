// The timeline's commits: what the page shows of the document's history. No DOM: importable by
// the page and node.
//
//   readHistory(kernel, doc, light)   `{ history: [{ id, op, added, touched, removed }], head,
//                                     headCommit }`: the commits on the line the head is on, root
//                                     first (the root left out), and where the head stands among
//                                     them. `op` is the forge command it was (its message,
//                                     `forge: <op>`), then the items it made, those whose nodes it
//                                     changed, and those it took out.
//
// The log (`document_log`) writes every op whole, the bodies of a CAD part among them: seconds a
// change on a large document, and past the longest string a browser holds on a larger one. With
// `light`, a kernel after 0.17.1 is asked for what each commit changed instead
// (`document_history`). The two differ only where a command takes a node out and adds it again:
// the log says removed and added, the history that it changed.

import { itemOfNode } from "./forge-scene.js";

const K = "cadaclysm_blacksmith_";
const top = (id) => { const m = /^i(\d+)$/.exec(id ?? ""); return m ? Number(m[1]) : null; };
const opOf = (row) => /^forge: (\S+)/.exec(row.message ?? "")?.[1] ?? "";

export function readHistory(kernel, doc, light = false) {
    const info = JSON.parse(kernel[`${K}document_branch_list`](doc));
    const brief = light && typeof kernel[`${K}document_history`] === "function";
    const commits = brief
        ? JSON.parse(kernel[`${K}document_history`](doc, info.branch ? JSON.stringify({ branch: info.branch }) : undefined)).slice(1)
        : JSON.parse(kernel[`${K}document_log`](doc, info.branch ?? undefined)).reverse().filter((row) => row.parents.length);
    return { history: commits.map(brief ? ofChanged : ofOps), head: commits.findIndex((row) => row.id === info.head) + 1, headCommit: info.head };
}

function ofOps(row) {
    const ops = row.ops?.length === 1 && row.ops[0].op === "batch" ? row.ops[0].ops : row.ops ?? [];
    const added = [], touched = new Set(), removed = [];
    for (const o of ops) {
        if (o.op === "add") { const id = top(o.node?.id); if (id !== null) added.push(id); else if (itemOfNode(o.node?.id) !== null) touched.add(itemOfNode(o.node.id)); }
        else if (o.op === "remove") { const id = top(o.id); if (id !== null) removed.push(id); else if (itemOfNode(o.id) !== null) touched.add(itemOfNode(o.id)); }
        else if (itemOfNode(o.id) !== null) touched.add(itemOfNode(o.id));
    }
    return { id: row.id, op: opOf(row), added, touched: [...touched].filter((id) => !added.includes(id)), removed };
}

function ofChanged(row) {
    const { added: made = [], changed = [], removed: gone = [] } = row.changed ?? {};
    const tops = (ids) => ids.map(top).filter((id) => id !== null);
    const added = tops(made), removed = tops(gone);
    const touched = new Set([...made.filter((id) => top(id) === null), ...changed, ...gone.filter((id) => top(id) === null)].map(itemOfNode).filter((id) => id !== null));
    return { id: row.id, op: opOf(row), added, touched: [...touched].filter((id) => !added.includes(id)), removed };
}
