// The linked parts' page side: the `parts` ribbon group (insert part, links), the part dialog,
// the linked-parts list in the side panel, and reading the part files. What it writes goes
// through the page's commands (forge-links.js `partOps`); what it shows is read off the
// document each time the page changes (`refresh`), so an undo, a redo or a load needs nothing
// of its own. Spec docs/superpowers/specs/2026-11-28-forge-linked-parts-design.md.
//
// # Files
//
// A page has no paths. Link paths are relative to the **parts folder** -- the document's own
// folder -- which the user picks once (`folder…`, or the first `check`):
// - Chromium: `showDirectoryPicker`, a handle kept for the session and read fresh on every
//   check; a part picked from inside it is linked by its path there (`dir.resolve`).
// - elsewhere: `<input webkitdirectory>`, the folder's files as they were when picked (a
//   check after the file changed needs the folder picked again).
// - no folder: a part is linked by its file name, and the text picked is what a check
//   reads for that path until a folder is picked.
//
//   createLinksPanel({ wasm, doc, model, run, say })
//       `doc()` / `model()` the page's replica and its model now; `run(cmd)` a command in the
//       page's order (its result: true / false, or a promise of that); `say(text, isError)`.
//     .refresh()     after every change (forge.js `afterChange`): the list read again; a part
//                    whose copy changed since it was checked shows unchecked again
//     .opened()      after a document is opened: names its linked parts, and checks them when
//                    a parts folder is held (then takes the auto ones in)
//     .available     the package has the link calls (else every control stays hidden)
//     .provide(files) `{ path: text or bytes }` taken as picked files (what a check reads with
//                    no folder held): the browser check's files; a promise
//     .check(), .update(keys)   the list's check (no folder asked for) and update
//
// # CAD files
//
// A CAD file (forge-cad.js) is read as bytes, `{ bytes, sha256 }` where a part document's is
// text, and converted in a worker of its own (forge-cad-worker.js) while a dialog shows how far
// it is and cancels it. A check compares digests and converts nothing; an update converts the
// changed file, its bodies matched to the copy's (`was`) so that they keep their keys.
//
// # Nested parts
//
// A part's own linked parts are listed under it (`asm › pin`, the path its file is read at),
// checked with it, and updated deep (forge-links.js `deepUpdate`): a part's update takes its
// file and then its parts' files in, a nested part's update its own file and those under it,
// either as one `part_update` of the top part's copy. A nested part has no relink, break,
// edit or remove: they are its host's file's to change, and the buttons say so.

import { hasLinks, hasCad, cadCopies, partInfo, componentInfo, linkRows, partOf, nameOf, isKey, rowKey, sourceOf, isNested, deepUpdate } from "./forge-links.js";
import { cadFormat, meshFormat, sha256, sizeWords } from "./forge-cad.js";

const $ = (id) => document.getElementById(id);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function createLinksPanel({ wasm, doc, model, run, say }) {
    const available = hasLinks(wasm);
    const panel = {
        available,
        refresh() {},
        opened() {},
        provide() {},
        check: async () => null,
        update: async () => false,
    };
    if (!available) return panel;

    const group = $("parts-group"), insertEl = $("part-insert"), showEl = $("links-show");
    const listBox = $("links"), listEl = $("links-list"), noteEl = $("links-note");
    const checkEl = $("links-check"), updateAllEl = $("links-update-all"), folderEl = $("links-folder");
    const dialog = $("part-dialog"), form = $("part-form");
    const fileInput = $("part-file"), folderInput = $("part-folder");
    group.hidden = false;

    // ---- files

    let dirHandle = null;            // Chromium: the parts folder
    let folderFiles = null;          // elsewhere: Map path -> File, as picked
    const remembered = new Map();    // path -> what was picked this session (no folder held)

    const hasFolder = () => dirHandle !== null || folderFiles !== null;

    async function pickFolder() {
        if (window.showDirectoryPicker) {
            try {
                dirHandle = await window.showDirectoryPicker({ id: "forge-parts", mode: "read" });
                folderFiles = null;
                return true;
            } catch (e) {
                if (e?.name === "AbortError") return false;
                // A frame that forbids the picker: the input below.
            }
        }
        const files = await new Promise((resolve) => {
            folderInput.onchange = () => { resolve([...(folderInput.files ?? [])]); folderInput.value = ""; };
            folderInput.oncancel = () => resolve(null);
            folderInput.click();
        });
        if (!files || !files.length) return false;
        folderFiles = new Map();
        for (const f of files) {
            const rel = (f.webkitRelativePath || f.name).split("/").slice(1).join("/") || f.name;
            folderFiles.set(rel, f);
        }
        dirHandle = null;
        return true;
    }

    // What a file holds: a CAD file's bytes with their digest, any other's text.
    async function contentOf(file, name) {
        if (!cadFormat(name)) return file.text();
        const bytes = new Uint8Array(await file.arrayBuffer());
        return { bytes, sha256: await sha256(bytes) };
    }

    // A link path's content, or null (missing): read through the folder, else what was picked.
    async function read(path) {
        try {
            if (dirHandle) {
                const parts = path.split("/");
                if (parts.includes("..")) return null;   // outside the folder: not reachable from here
                let dir = dirHandle;
                for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
                const fh = await dir.getFileHandle(parts[parts.length - 1]);
                return await contentOf(await fh.getFile(), path);
            }
            if (folderFiles) {
                const f = folderFiles.get(path);
                return f ? await contentOf(f, path) : null;
            }
        } catch {
            return null;
        }
        const kept = remembered.get(path) ?? null;
        return typeof kept === "string" && cadFormat(path) ? contentOf(new Blob([kept]), path) : kept;
    }

    // A part file picked: `{ name, path, content }` (or a mesh's, `content` null: refused by its
    // name, not read), the path relative to the parts folder when the file is inside it, else
    // its name. Null when cancelled.
    async function pickFile() {
        if (window.showOpenFilePicker) {
            try {
                // No `types`: the picker takes no extension with a `_` in it (.x_t), and would hide
                // those files. What is no part file is refused in words.
                const [fh] = await window.showOpenFilePicker({ id: "forge-parts", multiple: false, ...(dirHandle ? { startIn: dirHandle } : {}) });
                const file = await fh.getFile();
                const inside = dirHandle ? await dirHandle.resolve(fh) : null;
                return { name: file.name, path: inside ? inside.join("/") : file.name, content: meshFormat(file.name) ? null : await contentOf(file, file.name) };
            } catch (e) {
                if (e?.name === "AbortError") return null;
            }
        }
        const file = await new Promise((resolve) => {
            fileInput.onchange = () => { resolve(fileInput.files?.[0] ?? null); fileInput.value = ""; };
            fileInput.oncancel = () => resolve(null);
            fileInput.click();
        });
        if (!file) return null;
        let path = file.name;
        if (folderFiles) for (const [p, f] of folderFiles) if (f.name === file.name && f.size === file.size && f.lastModified === file.lastModified) { path = p; break; }
        return { name: file.name, path, content: meshFormat(file.name) ? null : await contentOf(file, file.name) };
    }

    // ---- what the document holds

    // copy hash -> the CadInfo of the CAD file it is of, or null: a copy never changes under its hash.
    const copies = new Map();
    // Those of the document's copies now: the whole document is read only for a copy not seen yet.
    function knowCopies() {
        const rows = linkRows(wasm, doc()).filter((r) => cadFormat(sourceOf(r)) && !copies.has(r.hash));
        // A top part's node says it (parts inserted before that did not: read in the copy).
        for (const r of rows) { const cad = isNested(r) ? null : partOf(model(), r.name)?.cad; if (cad) copies.set(r.hash, cad); }
        const left = rows.filter((r) => !copies.has(r.hash));
        if (!left.length) return;
        const found = cadCopies(wasm, doc());
        for (const r of left) copies.set(r.hash, found.get(rowKey(r)) ?? null);
    }

    // A CAD file's conversion, `{ text, info }`, or null when cancelled; refused (Error) for a
    // file with nothing to bring in. `was`: the CadInfo of the copy it is to replace.
    const cadDialog = $("cad-dialog"), cadText = $("cad-text"), cadProgress = $("cad-progress"), cadCancel = $("cad-cancel");
    function convertFile(name, { bytes, sha256: digest }, was = null) {
        return new Promise((resolve, reject) => {
            const worker = new Worker(new URL("./forge-cad-worker.js", import.meta.url), { type: "module" });
            let settled = false;
            const end = (fn, value) => {
                if (settled) return;
                settled = true;
                worker.terminate();
                cadCancel.onclick = null; cadDialog.oncancel = null;
                cadDialog.close();
                fn(value);
            };
            const words = {
                load: () => "starting the converter",
                open: () => `reading ${name} (${(bytes.length / 1e6).toFixed(1)} MB)`,
                bodies: (i, n) => `${name}: converting body ${i + 1} of ${n}`,
                write: () => `${name}: writing the part`,
            };
            const show = (stage, i, n) => {
                cadText.textContent = words[stage]?.(i, n) ?? "";
                if (stage === "bodies") { cadProgress.max = n; cadProgress.value = i; } else cadProgress.removeAttribute("value");
            };
            worker.onmessage = ({ data }) => {
                if (data.kind === "progress") show(data.stage, data.i, data.n);
                else if (data.kind === "done") end(resolve, { text: data.text, info: data.info });
                else end(reject, new Error(data.message));
            };
            worker.onerror = (e) => { e.preventDefault?.(); end(reject, new Error(`the converter stopped${e.message ? ` (${e.message})` : ""}`)); };
            cadCancel.onclick = () => end(resolve, null);
            cadDialog.oncancel = (e) => { e.preventDefault(); end(resolve, null); };
            show("load");
            cadDialog.showModal();
            worker.postMessage({ bytes, name, sha256: digest, was });
        });
    }

    // How many of a file's `n` bodies are no solids, said after their count.
    const surfacesOf = (open, n) => (!open ? "" : n === 1 ? ", a surface and not a solid" : open === n ? ", all surfaces and no solid" : `, ${open} of them ${open === 1 ? "a surface and not a solid" : "surfaces and not solids"}`);

    // What the dialogs offer of a CAD file's copy, as `partInfo` gives it: no parameters, no
    // configurations. A surface is no solid: said, and left out unless there is nothing else.
    const offerOf = (cad) => {
        const solids = cad.bodies.some((b) => !b.sheet);
        return { bodies: cad.bodies.map((b) => ({ key: b.key, name: b.label, ok: true, note: b.sheet ? "surface" : "", colour: b.colour, off: solids && b.sheet })), params: {}, configurations: [] };
    };

    // `key -> { status, hash, message? }` from the last check, `hash` the copy's then; `read_`
    // the sources it read, by their key (a nested part's `resolved`).
    const checked = new Map();
    let read_ = {};

    // Every part: the linked ones (`check_links_from`, nothing read) -- a nested one under its
    // host, `at` its names from the top -- and the embedded ones (a derive node, no link), the
    // top ones in name order. `key` `asm/pin` for a nested part, else its name.
    function parts() {
        const rows = linkRows(wasm, doc());
        const out = new Map();
        for (const r of rows) {
            const key = rowKey(r);
            out.set(key, { key, name: r.name, at: Array.isArray(r.at) && r.at.length ? r.at : [r.name], nested: isNested(r), path: r.path, source: sourceOf(r), auto: r.auto_update, hash: r.hash, linked: true });
        }
        for (const n of model().nodes()) {
            if (n.kind !== "component.derive" || !n.id.startsWith("p_")) continue;
            const c = n.component;
            if (typeof c === "string" && !out.has(c)) out.set(c, { key: c, name: c, at: [c], nested: false, path: null, source: null, auto: false, hash: null, linked: false });
        }
        // A part's own parts after it, at any depth; parts unlinked themselves but holding
        // linked ones (`at` through them) sort by their names all the same.
        const order = (p) => p.at.join("\u0000");
        return [...out.values()].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
    }

    function statusOf(p) {
        if (!p.linked) return null;
        const c = checked.get(p.key);
        return c && c.hash === p.hash ? c : { status: "unchecked" };
    }

    // The parts a part's update takes in: it and the ones under it.
    const under = (all, key) => all.filter((p) => p.linked && (p.key === key || p.key.startsWith(`${key}/`)));

    const LABEL = { unchecked: "unchecked", up_to_date: "up to date", changed: "changed", missing: "missing", unreadable: "unreadable" };

    function render() {
        const all = parts();
        listBox.hidden = !all.length && showEl.getAttribute("aria-pressed") !== "true";
        listEl.replaceChildren();
        const changed = all.filter((p) => statusOf(p)?.status === "changed");
        updateAllEl.disabled = !changed.length;
        checkEl.disabled = !all.some((p) => p.linked);
        for (const p of all) {
            const li = document.createElement("li");
            if (p.at.length > 1) { li.className = "nested"; li.style.paddingLeft = `${(p.at.length - 1) * 12}px`; }
            const st = statusOf(p);
            const name = document.createElement("span"); name.className = "name";
            name.textContent = p.at.length > 1 ? p.at.join(" \u203a ") : p.name;
            const chip = document.createElement("span"); chip.className = `chip ${st ? st.status : "embedded"}`;
            chip.textContent = st ? LABEL[st.status] : "embedded";
            if (st?.message) chip.title = st.message;
            const path = document.createElement("span"); path.className = "path";
            path.textContent = p.linked ? p.source : "no link: the copy is the document's own";
            path.title = path.textContent;
            const tools = document.createElement("span"); tools.className = "tools";
            const button = (label, title, fn, disabled = false) => {
                const b = document.createElement("button");
                b.textContent = label; b.title = title; b.disabled = disabled;
                b.addEventListener("click", () => fn());
                tools.append(b);
                return b;
            };
            const deep = p.linked && all.some((q) => q.key.startsWith(`${p.key}/`) && statusOf(q)?.status === "changed");
            if (p.linked) button("update", p.nested ? "take the changed file's new copy into its host's copy" : "take the changed file's new copy in, and its parts' files", () => update([p.key]), st?.status !== "changed" && !deep);
            if (p.nested) {
                // Its host's file's to change: the buttons say so, and do nothing.
                const host = p.at.slice(0, -1).join(" \u203a ");
                const why = `${p.name} is a part inside ${host}: change it in ${host}'s file, then update ${p.at[0]}`;
                for (const label of ["relink", "break", "edit"]) button(label, why, () => {}, true);
            } else {
                button("relink", "link this part to another file (or this one moved)", () => relink(p));
                if (p.linked) button("break", "keep the copy and drop the link: the file is never read again", () => brk(p));
                button("edit", "its bodies, configuration and parameters", () => edit(p));
                button("remove", "take the part and its bodies out of the document", () => remove(p));
            }
            if (p.linked && !p.nested) {
                const auto = document.createElement("label");
                const box = document.createElement("input"); box.type = "checkbox"; box.checked = Boolean(p.auto);
                box.addEventListener("change", () => run({ op: "relink", name: p.name, path: p.path, auto: box.checked }));
                auto.append(box, " auto");
                auto.title = "update this part by itself when the document is opened and its file changed";
                tools.append(auto);
            }
            li.append(name, chip, path, tools);
            listEl.append(li);
        }
    }

    // ---- check and update

    // The rows of `sources` against the document now, set as the parts' statuses. A part whose
    // file has not moved but whose parts' files have been taken in (its copy newer than its
    // file: a deep update of its top part would move nothing) reads up to date.
    function restatus(sources) {
        // The kernel's own sources are the documents; a CAD file is judged by its digest.
        const texts = Object.fromEntries(Object.entries(sources).filter(([, v]) => typeof v === "string"));
        const rows = linkRows(wasm, doc(), texts);
        if (rows.some((r) => sources[sourceOf(r)]?.sha256)) knowCopies();
        for (const r of rows) {
            const file = sources[sourceOf(r)];
            if (!file?.sha256) continue;
            const same = copies.get(r.hash)?.sha256 === file.sha256;
            r.status = same ? "up_to_date" : "changed";
            delete r.message;
        }
        let moves = null;
        if (rows.some((r) => r.status === "changed" && !cadFormat(sourceOf(r)))) try { moves = deepUpdate(wasm, doc(), [{ sources: texts }]).parts; } catch { moves = null; }
        const out = [];
        for (const r of rows) {
            const key = rowKey(r);
            let { status, message } = r;
            if (status === "changed" && !cadFormat(sourceOf(r)) && moves && !Object.hasOwn(moves, Array.isArray(r.at) && r.at.length ? r.at[0] : r.name) && !rows.some((q) => rowKey(q).startsWith(`${key}/`) && q.status === "changed")) {
                status = "up_to_date";
                message = "its copy holds its parts' newer files: nothing else changed in its own";
            }
            checked.set(key, { status, hash: r.hash, message });
            out.push({ ...r, status, message });
        }
        return out;
    }

    // Every linked part's source read, by its key; a nested part's file may name more parts
    // (an update finds them): `more` keys read as well.
    async function readAll(more = []) {
        const sources = {};
        for (const k of [...parts().filter((p) => p.linked).map((p) => p.source), ...more]) if (!Object.hasOwn(sources, k)) sources[k] = await read(k);
        return sources;
    }

    async function check({ ask = true } = {}) {
        if (!hasFolder() && ask && !(await pickFolder()) && !remembered.size) return null;
        const sources = await readAll();
        read_ = sources;
        const rows = restatus(sources);
        render();
        const count = (s) => rows.filter((r) => r.status === s).length;
        const bits = [["changed", "changed"], ["missing", "missing"], ["unreadable", "unreadable"]].filter(([s]) => count(s)).map(([s, w]) => `${count(s)} ${w}`);
        say(bits.length ? `linked parts: ${bits.join(", ")}` : `linked parts: ${plural(rows.length, "part")} up to date`, count("missing") + count("unreadable") > 0);
        return rows;
    }

    // Parts `keys` updated deep (see the header), from the files the last check read, in one
    // commit; `autoOnly`: only the parts set to update by themselves.
    async function update(keys, { autoOnly = false } = {}) {
        const all = parts();
        knowCopies();
        // The changed CAD files among them, converted: a top part's goes in by itself, a nested
        // one's as its source's text in the deep update of its host.
        const tops = {}, nested = {}, failed = [];
        const convertPart = async (key, name, file, was) => {
            try { return await convertFile(name, file, was); } catch (e) { failed.push({ key, message: e.message }); return undefined; }
        };
        for (const p of new Set(keys.flatMap((k) => under(all, k)))) {
            const file = read_[p.source], was = copies.get(p.hash) ?? null;
            if (!file?.sha256 || was?.sha256 === file.sha256 || (autoOnly && !p.auto)) continue;
            if (p.nested && Object.hasOwn(nested, p.source)) continue;
            const made = await convertPart(p.key, p.source, file, was);
            if (made === null) { say("update cancelled: nothing changed"); return false; }
            if (made === undefined) continue;
            if (p.nested) nested[p.source] = made.text; else tops[p.name] = made;
        }
        const jobs = keys.map((k) => {
            const sources = {};
            for (const p of under(all, k)) {
                if (typeof read_[p.source] === "string") sources[p.source] = read_[p.source];
                else if (p.nested && Object.hasOwn(nested, p.source)) sources[p.source] = nested[p.source];
            }
            return { sources };
        }).filter((j) => Object.keys(j.sources).length);
        const deep = () => (jobs.length ? deepUpdate(wasm, doc(), jobs, autoOnly) : { parts: {}, rows: [] });
        let got = deep();
        // A new file may hold parts not read yet: read them, and update again (a few rounds).
        for (let round = 0; round < 4; round++) {
            const want = got.rows.filter((r) => r.status === "missing" && !Object.hasOwn(read_, sourceOf(r))).map(sourceOf);
            if (!want.length) break;
            for (const k of want) read_[k] = await read(k);
            const texts = {};
            for (const k of want) {
                if (typeof read_[k] === "string") { texts[k] = read_[k]; continue; }
                if (!read_[k]?.sha256) continue;
                const made = await convertPart(k, k, read_[k], null);
                if (made === null) { say("update cancelled: nothing changed"); return false; }
                if (made) texts[k] = made.text;
            }
            if (!Object.keys(texts).length) break;
            for (const j of jobs) Object.assign(j.sources, texts);
            got = deep();
        }
        const taken = { ...got.parts, ...Object.fromEntries(Object.entries(tops).map(([n, m]) => [n, m.text])) };
        const names = Object.keys(taken).sort();
        const unread = () => { for (const f of failed) { const p = all.find((q) => q.key === f.key); if (p) checked.set(p.key, { status: "unreadable", hash: p.hash, message: f.message }); } };
        if (!names.length) {
            unread(); render();
            const bad = [...failed.map((f) => ({ name: f.key, status: "unreadable", message: f.message })), ...got.rows.filter((r) => r.status === "unreadable" || r.status === "missing")];
            say(bad.length ? `nothing to update: ${bad.map((r) => `${rowKey(r)} ${r.status}${r.message ? ` (${r.message})` : ""}`).join("; ")}` : "nothing to update", bad.length > 0);
            return false;
        }
        const before = Object.fromEntries(Object.keys(tops).map((n) => [n, copies.get(all.find((p) => p.key === n)?.hash)]));
        const ok = await run({ op: "part_update", parts: taken, bodies: Object.fromEntries(Object.entries(tops).map(([n, m]) => [n, m.info.bodies.map((b) => b.key)])), infos: Object.fromEntries(Object.entries(tops).map(([n, m]) => [n, m.info])) });
        if (ok !== false) {
            for (const r of linkRows(wasm, doc())) if (!isNested(r) && Object.hasOwn(tops, r.name)) copies.set(r.hash, tops[r.name].info);
            restatus(read_);
            unread();
            render();
            const moved = [...got.rows.filter((r) => r.updated).map(rowKey), ...Object.keys(tops)];
            // What a CAD file's new version gained and lost.
            const notes = Object.entries(tops).flatMap(([n, m]) => {
                const now = new Set(m.info.bodies.map((b) => b.key)), was = new Set((before[n]?.bodies ?? []).map((b) => b.key));
                const added = [...now].filter((k) => !was.has(k)).length, gone = [...was].filter((k) => !now.has(k)).length;
                return [added ? `${n} has ${plural(added, "new body", "new bodies")} (edit brings them in)` : null, gone ? `${plural(gone, "body is", "bodies are")} gone from ${n}` : null].filter(Boolean);
            });
            const bad = failed.map((f) => `${f.key} unreadable (${f.message})`);
            say([`updated ${plural(names.length, "linked part")}: ${(moved.length ? moved : names).join(", ")}`, ...notes, ...bad].join("; "), bad.length > 0);
        }
        return ok;
    }

    // Why a picked file cannot be a part, by its name alone; null when it may be.
    function refusedFile({ name, content }) {
        if (content === null) return `a .${meshFormat(name)} file is a mesh: it has no exact bodies to bring in as a part`;
        if (typeof content !== "string" && !hasCad(wasm)) return "this kernel package reads no CAD files";
        return null;
    }

    async function relink(p) {
        const picked = await pickFile();
        if (!picked) return;
        const refusal = refusedFile(picked);
        if (refusal) { say(`relink: ${picked.name}: ${refusal}`, true); return; }
        // A CAD file is converted by the update, which says so if it cannot be.
        if (typeof picked.content === "string") try { partInfo(wasm, picked.content, picked.path); } catch (e) { say(`relink: ${picked.name}: ${e.message}`, true); return; }
        if (!dirHandle && !folderFiles) remembered.set(picked.path, picked.content);
        const ok = await run({ op: "relink", name: p.name, path: picked.path, auto: Boolean(p.auto) });
        if (ok !== false) await check({ ask: false });
    }

    async function brk(p) {
        if (!window.confirm(`Break the link of ${p.name}? Its copy stays in the document, and ${p.path} is never read again.`)) return;
        await run({ op: "unlink", name: p.name });
        checked.delete(p.key);
    }

    async function remove(p) {
        if (!window.confirm(`Remove ${p.name} and its bodies from the document? What is made from them stays, unresolved.`)) return;
        await run({ op: "part_remove", name: p.name });
        checked.delete(p.key);
    }

    // ---- the part dialog

    // `{ name, path, auto, bodies, configuration, params }` the user chose, or null.
    function ask({ title, ok, info, name, path, auto, bodies, configuration, params, editing, note = "", cad = false }) {
        $("part-note").textContent = note;
        $("part-title").textContent = title;
        $("part-ok").textContent = ok;
        $("part-error").textContent = "";
        const nameEl = $("part-name"), pathEl = $("part-path");
        nameEl.value = name; nameEl.disabled = editing;
        pathEl.value = path ?? ""; pathEl.disabled = editing;
        pathEl.closest("label").hidden = editing;
        const bodyBox = $("part-bodies");
        bodyBox.replaceChildren(Object.assign(document.createElement("legend"), { textContent: "bodies" }));
        for (const b of info.bodies) {
            const l = document.createElement("label");
            const box = document.createElement("input"); box.type = "checkbox"; box.value = b.key;
            box.checked = b.ok && (bodies ? bodies.includes(b.key) : !b.off);
            box.disabled = !b.ok;
            if (!b.ok) { l.className = "off"; l.title = b.why; }
            l.append(box, ` ${b.name}${b.note ? ` (${b.note})` : b.name !== b.key && !cad ? ` (${b.key})` : ""}`);
            bodyBox.append(l);
        }
        if (!info.bodies.length) bodyBox.append(Object.assign(document.createElement("span"), { textContent: "the part has no bodies" }));
        $("part-ticks").hidden = info.bodies.length < 9;
        const tick = (on) => { for (const box of bodyBox.querySelectorAll("input:not(:disabled)")) box.checked = on; };
        $("part-all").onclick = () => tick(true);
        $("part-none").onclick = () => tick(false);
        const configRow = $("part-config-row"), configEl = $("part-config");
        configRow.hidden = !info.configurations.length;
        configEl.replaceChildren(new Option("(the part as saved)", ""), ...info.configurations.map((c) => new Option(c, c)));
        configEl.value = configuration ?? "";
        const paramBox = $("part-params");
        paramBox.replaceChildren(Object.assign(document.createElement("legend"), { textContent: "parameters (blank: the part's own)" }));
        const names = Object.keys(info.params);
        paramBox.hidden = !names.length;
        for (const n of names) {
            const l = document.createElement("label");
            const input = document.createElement("input"); input.dataset.param = n;
            input.placeholder = String(info.params[n]);
            input.value = params && params[n] !== undefined ? String(params[n]) : "";
            l.append(`${n} `, input);
            paramBox.append(l);
        }
        $("part-auto").checked = Boolean(auto);
        $("part-auto").closest("label").hidden = editing;
        return new Promise((resolve) => {
            const done = () => {
                dialog.removeEventListener("close", done);
                if (dialog.returnValue !== "ok") { resolve(null); return; }
                const chosen = [...bodyBox.querySelectorAll("input:checked")].map((b) => b.value);
                const ps = {};
                for (const input of paramBox.querySelectorAll("input")) if (input.value.trim() !== "") ps[input.dataset.param] = input.value.trim();
                resolve({ name: nameEl.value.trim(), path: pathEl.value.trim(), auto: $("part-auto").checked, bodies: chosen.map((k) => { const b = info.bodies.find((x) => x.key === k); return { key: k, name: b?.name ?? k, ...(b?.colour ? { colour: b.colour } : {}) }; }), configuration: configEl.value || null, params: ps });
            };
            form.onsubmit = (e) => {
                if (e.submitter?.value !== "ok") return;
                const err = (m) => { e.preventDefault(); $("part-error").textContent = m; };
                if (!editing && !isKey(nameEl.value.trim())) return err("the name takes letters, digits and _, and starts with a letter");
                if (!editing && parts().some((p) => p.name === nameEl.value.trim())) return err(`there is a part ${nameEl.value.trim()} already`);
                if (!editing && !pathEl.value.trim()) return err("the file's path is needed");
                if (!editing && Boolean(cadFormat(pathEl.value.trim())) !== cad) return err(cad ? "the path must name a CAD file (keep its extension)" : "the path names a CAD file, and this is a document");
                if (!bodyBox.querySelector("input:checked")) return err("tick a body to bring in");
            };
            dialog.addEventListener("close", done);
            dialog.returnValue = "";
            dialog.showModal();
        });
    }

    function freeName(base) {
        const taken = new Set(parts().map((p) => p.name));
        if (!taken.has(base)) return base;
        for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
    }

    async function insert() {
        const picked = await pickFile();
        if (!picked) return;
        const refusal = refusedFile(picked);
        if (refusal) { say(`insert part: ${picked.name}: ${refusal}`, true); return; }
        const cad = typeof picked.content !== "string";
        let info, text = picked.content, made = null, note = "";
        try {
            if (cad) {
                made = await convertFile(picked.name, picked.content);
                if (!made) { say("insert part: cancelled"); return; }
                text = made.text;
                info = offerOf(made.info);
                const open = made.info.bodies.filter((b) => b.sheet).length;
                note = [`${plural(made.info.bodies.length, "body", "bodies")}${surfacesOf(open, made.info.bodies.length)}`,
                    made.info.declared ? `in ${made.info.units}` : "the file names no unit: read as millimetres", sizeWords(text.length, wasm)].filter(Boolean).join("; ");
            } else info = partInfo(wasm, text, picked.path);
        } catch (e) { say(`insert part: ${picked.name}: ${e.message}`, true); return; }
        const chosen = await ask({ title: `Insert ${picked.name}`, ok: "insert", info, name: freeName(nameOf(picked.name)), path: picked.path, auto: false, note, cad });
        if (!chosen) return;
        if (!cad && chosen.path !== picked.path) {
            try { partInfo(wasm, text, chosen.path); } catch (e) { say(`insert part: ${picked.name}: ${e.message}`, true); return; }
        }
        if (!dirHandle && !folderFiles) remembered.set(chosen.path, picked.content);
        if (made && sizeWords(text.length)) {
            // Said and drawn before the page stands still for it.
            say(`inserting ${chosen.name}\u2026`);
            await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        }
        const ok = await run({ op: "part", name: chosen.name, path: chosen.path, auto: chosen.auto, text, ...(cad ? { cad: true, info: made.info } : {}), file: picked.name, bodies: chosen.bodies, configuration: chosen.configuration, params: chosen.params });
        if (ok !== false) {
            const r = linkRows(wasm, doc()).find((x) => x.name === chosen.name);
            if (r && made) copies.set(r.hash, made.info);
            if (r) checked.set(chosen.name, { status: chosen.path === picked.path ? "up_to_date" : "unchecked", hash: r.hash });
            render();
            say(`${chosen.name}: ${plural(chosen.bodies.length, "body", "bodies")} linked to ${chosen.path}${cad ? " (F shows all of it)" : ""}`);
        }
    }

    async function edit(p) {
        const cur = partOf(model(), p.name);
        let info;
        knowCopies();
        const cad = copies.get(p.hash);
        try { info = cad ? offerOf(cad) : componentInfo(wasm, doc(), p.name); } catch (e) { say(`edit part: ${e.message}`, true); return; }
        const chosen = await ask({ title: `Edit ${p.name}`, ok: "apply", info, name: p.name, path: p.path, editing: true, bodies: cur?.bodies, configuration: cur?.configuration, params: cur?.params, cad: Boolean(cad) });
        if (!chosen) return;
        await run({ op: "part_edit", name: p.name, bodies: chosen.bodies, configuration: chosen.configuration, params: chosen.params });
    }

    // ---- wiring

    insertEl.addEventListener("click", () => insert());
    showEl.addEventListener("click", () => {
        const on = showEl.getAttribute("aria-pressed") !== "true";
        showEl.setAttribute("aria-pressed", String(on));
        render();
        if (on) listBox.scrollIntoView({ block: "nearest" });
    });
    checkEl.addEventListener("click", () => check());
    updateAllEl.addEventListener("click", () => update(parts().filter((p) => statusOf(p)?.status === "changed").map((p) => p.key)));
    folderEl.addEventListener("click", async () => { if (await pickFolder()) await check({ ask: false }); });

    panel.refresh = () => render();
    panel.opened = async () => {
        checked.clear();
        const linked = parts().filter((p) => p.linked);
        render();
        if (!linked.length) { noteEl.textContent = ""; return; }
        if (!hasFolder()) {
            noteEl.textContent = `${plural(linked.length, "linked part")}: check for changes`;
            say(`this document links ${plural(linked.length, "part")} -- check them in the linked parts list`);
            return;
        }
        noteEl.textContent = "";
        const rows = await check({ ask: false });
        const auto = (rows ?? []).filter((r) => r.status === "changed" && r.auto_update).map(rowKey);
        if (auto.length) await update(auto, { autoOnly: true });
    };
    panel.provide = async (files) => { for (const [k, v] of Object.entries(files ?? {})) remembered.set(k, typeof v === "string" ? v : await contentOf(new Blob([v]), k)); };
    panel.check = () => check({ ask: false });
    panel.update = (keys) => update(keys);
    // A check clears the note.
    checkEl.addEventListener("click", () => { noteEl.textContent = ""; });
    render();
    return panel;
}

