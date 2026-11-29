// The page's commands as document batches: each command reads the nodes it needs (through
// the model, forge-model.js) and emits the ops that write the item layout that file's header
// documents -- `add`, `set`, `remove`, plus a `meta` op when the counters or the next id
// move. No DOM: importable by the page, the worker and node. No geometry: what a sketch tool
// makes of curves is the kernel's (`cadaclysm_blacksmith_profile_*`), and a face's reference
// is forge-picks.js's.
//
//   commandOps(model, cmd, env)   `{ ops, meta? }`: the ops `cmd` (the page's command object,
//                                 as the 0.14 layer's `applyCommand` took it) makes
//                                 on the model's document, and the forge meta when the
//                                 command moved it (write it with `metaOp`). `env` is
//                                 `{ kernel, picks }`, `picks` forge-picks.js's `docPicks`
//                                 (asked only by a command that needs a face's reference).
//                                 Nothing is applied. Throws what the page would throw (an
//                                 item a command names is not there, an unknown op, a
//                                 version-1 file's `state`).
//   command(kernel, model, doc, cmd, env?)
//                                 the command as one commit: `{ op: "batch", ops (+ the meta
//                                 op), message: "forge: <op>" }` applied with
//                                 `document_apply`, the model refreshed with the changed set
//                                 and the batch. `{ changed, op }`: the kernel's changed set
//                                 (parsed) and the batch, which a replica applies as it is
//                                 (forge-scene.js, the worker). An item whose node the kernel
//                                 refuses (a polygon of 2.5 sides) is written as a stand-in
//                                 instead and the batch applied again, as the 0.14 layer did.
//                                 Refused while a preview or a batch is open ("a preview is
//                                 open"): the commit would go into it.
//   commandBatch(kernel, model, doc, cmd, env?)
//                                 the batch `command` would apply, applied to nothing (its ops
//                                 tried in a probe, a refused item stood in): what the worker
//                                 answers a command that needs built geometry with
//   pageItems(model)              every item's page fields off its nodes (`readItem`), what the
//                                 page holds: a held body's plane, pivot, transform and place
//                                 (and the look its node's `meta.colour` gives) filled in
//   itemsAfter(model, cmd, env)   `pageItems` as `cmd`'s ops would leave the document, nothing
//                                 applied (forge-model.js's `over`)
//   sketchFillet(kernel, curves, radius)
//                                 a sketch fillet over item fields: two curves meeting at an
//                                 end -> `{ two: { a, b, arc } }` (each curve's new `{ kind,
//                                 shape }`, the arc's shape) by `profile_fillet_corner`; one
//                                 curve -> `{ one: { kind: "polycurve", shape } }` by
//                                 `profile_from_pieces` -> `profile_round` ->
//                                 `profile_pieces_json`. Refused in the kernel's words.
//   trimmedCurves(kernel, curve, cutters, piece)
//                                 the sketch trim: `curve` (item fields) with piece `piece`
//                                 of its cut by `cutters` taken away, what is left as curve
//                                 definitions (`{ kind, shape }`), by `profile_from_pieces`
//                                 -> `profile_trim_chain` -> `profile_pieces_json`
//   readItem(draft, n) / writeItem(draft, n, fields, at?)
//                                 an item's page fields read off its nodes, and written back
//                                 as nodes (the ops that turn its nodes into those): curves,
//                                 sketches, held items and bodies (`ITEM_CLASSES`)
//   Draft                         the document as a command's ops leave it: node lookups,
//                                 positions and the forge meta, every change an op
//   pieceToNode / pieceFromNode   a polycurve piece, the page's `{ kind, shape }` <-> a
//                                 `curve.polycurve` piece `{ kind, ...shape }` (nurbs <-> spline)
//
// On nodes so far: `add`, `image`, `sketch`, `duplicate`, `delete`, `round`, `merge`, `snip`,
// `explode` (5.3a); the made bodies `surface`, `sweep` (an extrusion or a revolution of a
// curve), `solid`, `revolved`, `lofted`, `swept`, `primitive`, `pipe` (5.3b); the body verbs
// `join`, `cut`, `intersect`, `shell`, `thicken`, `trim`, `face`, `prism`, `press`,
// `rechamfer`, `remove`, `refillet`, `fillet`, `split` (5.3c); `pattern`, `pattern_feature`,
// `mirror` (see Patterns); `move` (bodies moved about a pivot, their places composed;
// `moveBodies`) and `sketch_move` (a sketch's curves moved as a block: `edit` under its own
// name); `params` (the document's parameters and the fields they move, `writeParams`; an
// item's `exprs` is written as `applyExprs` says; a value set while a configuration is active
// is its override, `Draft.param`); `config` (the document's configurations, `writeConfig`);
// `set` / `edit` of curves,
// sketches, held items and every body: a body's in-plane move and its place in the world, a
// rename, a hide (5.3d). `state` (a version-1 file's items, whole) is refused: the page
// sends it for no file it opens, and a forge file of before is not loaded (spec, decision 2;
// test/fixtures/golden/ACCEPTED.md).
//
// Every command first adopts the held items the model lists without a head of their own
// (`adoptHeld`): each gets its head `i<n>` under the number the model shows for it, and the
// next id moves past it, in the command's own batch. The model numbers a headless held
// item from the next id, so without this a command that moves the next id would renumber
// them; with it, a document opened and not touched shows the numbers it keeps.
//
// # How a command writes
//
// A command builds on a `Draft` of the model: `d.add(node, at)`, `d.set(id, fields)`,
// `d.remove(id)`, `d.replace(id, node)` (a node whose kind changes: removed and added again
// at its place, in the same batch) each record one op and keep the draft's order, so a later
// op's `at` is right. An item's fields go through `readItem` / `writeItem`: the writer of its
// class makes the nodes the fields ask for (helpers, then the head), and `writeItem` emits
// the ops between those and the nodes the item has. `nameFor` / `bumpId` work on `d.forge()`,
// the command's copy of the forge meta; touching it marks it moved.
//
// What is where, for this group's items (forge-model.js's header is the contract):
// - A curve is its head `i<n>`, `curve.<kind>` with the shape's fields (`SHAPE_KEYS`; a
//   polycurve's pieces as `curve.polycurve` holds them) and `frame` (its plane: "xy" / "xz" /
//   "yz" for Top / Front / Right, `i<s>` a sketch, `f<b>_<k>` a face plane). `meta.forge`:
//   `kind`, the shape keys no node field holds (`shape.ends` of a polycurve), `plane` where the
//   frame does not give it back (a sketch that is gone: the curve is on Top), and any other
//   field the page keeps (`look`, ...).
// - A sketch is `i<n>_frame` (its plane) and the head `i<n>`, `sketch` `{ frame: "i<n>_frame",
//   forge_constraints? }`; a midplane sketch's faces are `i<n>_mid<k>` (`frame.on_face`) before
//   them. The frame: `frame.offset` (mode `offset`), `frame.tilted` (`angle`), `frame.on_path`
//   (`path`), `frame.on_face` (`face`), `frame.mid` (`mid`), `frame.through_ends` (`points`);
//   Top (`frame.offset` on "xy" by 0) where what it stands on is gone, as the page falls back.
//   `meta.forge`: `kind`, `mode`, and every plane parameter the frame node does not hold
//   (`base` / `offset` / `hinge` / `tilt` / `path` read off the frame where it holds them;
//   `face`, `mid`, `points` -- index picks -- always kept). A face's reference is the frame
//   node's: the command's `faceRefs` where it gives them, else `env.picks.faceRef`.
// - A held item gets a head of its own (adopted, copied, placed): `solid.transform` of the
//   held node (`profile.translate` by 0 for a held profile), `meta.forge` `{ kind: "held" |
//   "held_profile", node, sheet? }`, so the model lists it as `i<n>` and not as the held node.
//   A held body is a body here (below): placed, its head is the world transform of the node.
// - A body is its chain (forge-model.js's header): helpers, the verb, `i<n>_moved`, the
//   world `solid.transform`, the last step named `i<n>`. Its fields:
//   - a drawn body (surface, extrusion, solid, revolution, sweep, loft): its profile
//     `i<n>_src`, `profile.from_curves` over its loops' curve heads (`curves`, `per_loop`)
//     with its `pivot`, and its transform's `scale` -- and `move` / `turn` (degrees): the
//     page moves a drawn body's profile, not what it is swept along or lofted to. A loft's
//     other sections are `i<n>_to` / `i<n>_via<k>`, each with its own pivot and transform
//     (their loops read back off them, the rest kept in `meta.forge.to` / `.via`). The verb
//     on the plane's frame: `sheet.face`, `solid.extrude[_open][_tapered]` (`height`,
//     `taper`), `solid.revolve[_open]_in_plane` (`angle`; `from` / `to` the axis as the item
//     holds it, in sketch coordinates, scaled with the profile about the pivot when scaled),
//     `solid.sweep[_open]` (`path`), `solid.loft[_open]` / `solid.loft_through`. A sheet
//     where the page builds one (`open` on the profile).
//   - a revolution's turn and slide in its plane, and a made body's, are `i<n>_moved`
//     `{ solid, frame, pivot: [px, py, 0], turn: [0, 0, deg], by: [tx, ty, 0] }`.
//   - a quick solid: `solid.<shape>` on the plane's frame (`solid.cuboid` with `anchor:
//     "base"`; a coil `i<n>_circle` -> `i<n>_wire` -> `i<n>_coil` -> `solid.place`), its
//     `dims` read back off it. A pipe: `solid.pipe` (`path`, `dims`).
//   - a body verb reads its parts' heads (`parts`, item ids): `solid.join` (`solids`),
//     `solid.cut` (`target`, `tool`), `solid.common` (`a`, `b`) -- then `solid.merge_flush`
//     `i<n>_flush` when `flush`; `solid.shell` (`thickness`, `open`), `solid.thicken`,
//     `solid.extrude_faces` (a prism's `height`), `sheet.face_sheet` (a face item: its one
//     face); `solid.fillet` / `solid.chamfer` (`style`; `radius` the chamfer's `distance`);
//     a trim `i<n>_tool` `curve.as_nurbs` of its curve, `i<n>_split` `sheet.split_by_curve`
//     along the curve's frame normal (`sheet.split_sheet` by a body tool), `solid.drop_faces`
//     of the split; a split `solid.split_side_by_profile` (a curve cutter: `i<n>_cut`
//     `profile.from_curves` over it, on the curve's plane), `solid.split_side` (a body),
//     `solid.split_side_by_plane` (a plane), with its `side`. Press, refillet, rechamfer and
//     remove read face items: the face's body and reference are copied into their node
//     (`solid.push_pull[_faces]`, `solid.refillet`, `solid.rechamfer`, `solid.unchamfer` /
//     `solid.unfillet`), and written again when the face item is (see Copies). A verb's
//     plane, `pivot` and the page's own fields are its head's meta.
//   - placed (`place` not the identity): the head is `{ solid, frame, pivot: [px + tx, py +
//     ty, 0], turn_in: "world", turn, by_in: "world", by: offset }`, the pivot only when
//     `turn` is not 0. Not placed, the in-plane move (`_moved`) is the last step, so `i<n>`
//     itself: read back as the move (a transform after a verb, not in the world). A drag is
//     one `set` of one node: in the plane `_moved` (or that head), in the world the head --
//     but a body turned in the world pivots where its move took it, so its in-plane drag
//     sets the head's pivot too.
//   - `meta.forge`: `kind`, and every page field the nodes do not give back as it is
//     (`bodyHeld`): `holes`, `axis`, `source`, `from`, a made body's `pivot`, `parts`, a
//     transform whose turn has no degree value giving its radians back bit for bit, ...
//   - a body that cannot be written (a curve, a path or a held node gone, dims of the wrong
//     count) is a stand-in in the 0.14 layer's words; a helper a delete stood in (`was`) is
//     read as the node it was.
// - A new body's pivot is the centre of its curves' exact bounds (`profile_bounds`), as a
//   literal (spec; test/fixtures/golden/ACCEPTED.md).
// - A sketch deleted takes every item whose `plane` is the sketch along (a made body keeps
//   its first part's plane in its meta, with no node on the sketch's frame), as the page did.
// - A stand-in: the head `i<n>` `value.unresolved` `{ type, why }`, the item's page fields
//   whole in `meta.forge`; a stand-in for a node an item reads that went (`delete`, `explode`,
//   ...) keeps its own id, and the node it was as `meta.forge.was`.
//
// # Picks
//
// A face or an edge the page picks is an index (fillet `edges`, shell `open`, trim `drop`, a
// face item's `face`), kept in the head's meta as the page has it; the node holds the
// reference it resolved to (`edgeRefs` / `faceRefs` read back off the node). It is resolved
// when the item is written and what it is made of changed -- its parts or indices, a
// shell's `openRefs`, a face item's `ref` -- without the command giving references of its
// own (`picked`): off the document as it was last evaluated (`env.picks`: the body item's
// head, a trim's `i<n>_split`). Where the page kept its own eight-number reference to a face
// (`openRefs`, `ref`) the face is the one it finds on the body as its verb made it, before
// its flush and its moves. An index the solid does not have refuses the command ("edge 40 is
// not on the solid", the 0.14 layer's words); a source with no result ("`#1` has not been
// built") makes the item a stand-in, written again by a later command that picks. A write
// that leaves the pick alone keeps the references, even where the source has moved since.
// A trim's split runs along its curve's frame: `along`, the curve node's own `frame` (an
// origin plane's key, a sketch, a face plane's frame node), read by the kernel when the split
// evaluates, so it turns with the sketch whatever moves it. A kernel without `along` (before
// 0.15.1; `kernelTakes`) gets the direction as numbers instead: an origin plane's normal, else
// the frame node's -- as last evaluated, or, where this command's ops so far touch the frame or
// what it reads, as those ops leave it (a probe of them, `Draft.frameValue`) -- kept by the
// Copies below. ACCEPTED.md, kernel follow-ups.
//
// # Patterns
//
// - `{ op: "pattern", id, sources: [body ids], type: "circular" | "rectangular" | "along",
//   axis ("x" | "y" | "z" | { origin, dir }), count, angle, symmetric, d1, count1, spacing1,
//   d2, count2, spacing2 (a direction "x" / "y" / "z" or numbers), path (a curve item),
//   spacing, orient, skip, instances: [ids] }`: a group item `id` (kind `pattern`) and an
//   instance item per (placement >= 1, source) from `instances`, instance-major
//   (`writeGroup`). A field left out is the node kind's default. The sources are not
//   consumed. A `set` (or `edit`) of the group writes the group and its instances in one
//   batch: those no longer made go, new ones take the ids its `instances` names (a set that
//   makes more instances than the ids it has is refused). A delete of the group takes its
//   instances along.
// - `{ op: "pattern_feature", id, feature, ...the placement fields }`: a body item (kind
//   `pattern_feature`, `parts: [feature]`) whose verb is `solid.pattern_feature { solid: the
//   cut's target, tool: its tool, op: "cut" | "join", placements: "i<id>_at" }`; the feature
//   is consumed.
// - `{ op: "mirror", id, objects: "bodies" | "feature", sources | feature, plane, operation:
//   "new" | "join", instances, touch? }`, `plane` "top" / "front" / "right", a sketch id or
//   `face:<body>:<k>`. Bodies, new: a group as a pattern's, over `placements.mirror`, each
//   instance "<source> mirror". Bodies, join: one body item (kind `mirror`, one source, which
//   it consumes): `solid.mirror_join { snap: 0.01 }` when the source is a SHEET touching the
//   plane, else -- a solid always, touching or not (the kernel's mirror_join refuses a closed
//   solid on the plane) -- `i<id>_copy` `solid.mirror` and `solid.join` of the two. `touch`
//   is false for a solid; for a sheet the command's when it is a boolean (the page's, off the
//   body's bounds: `touchesPlane`), else read off the evaluated document; the item keeps it,
//   so a write again makes the same nodes. A feature:
//   a `pattern_feature` item over `placements.mirror`.
// - `{ op: "sketch_pattern", live: true, id, sketch, ids, type, centre, count, angle | d1,
//   count (or count1), spacing1, d2, count2, spacing2, exprs?, copies: [ids] }`: a live sketch
//   pattern (`livePattern`): a group item `id` (kind `sketch_pattern`, its `plane` the sketch,
//   `sources` the curves `ids`, `instances` the copy items) whose head is a `value` node
//   holding its first count, and one `pattern_copy` curve item per copy, synced to the count
//   the sketch's session makes when the sketch node is written (`writeSketchNodes`,
//   `syncCopies`). A copy reads the node's copy of its source by place name (`<source
//   entity>#<index>`, `copySwitch`) and keeps its last solved shape in its meta; read back it
//   is a curve of its source's kind with `pattern`, `index` and `source`. The node gets the
//   pattern as a kernel feature (`features`). Without `live`, `sketch_pattern` is the one-shot
//   (`sketchCopies`). A record on a copy (`{ curve: <copy>, at }`) binds the copy's spot in
//   the session (`addFeatures` puts each copy's spots under its item's keys) and is written
//   naming the copy's session entity, `k<id>` (`featureLists`): the node's constraints see
//   the file's entity ids, not the place names, which exist on the evaluated output only. A
//   source of a live pattern reads the node as a constrained curve does (`switchOf`), and
//   keeps the shape the session solves for it.
// - `{ op: "sketch_pattern_edit", id, centre?, count?, angle? | d1?, count?, spacing1?, d2?,
//   count2?, spacing2?, exprs?, copies? }`: live sketch pattern `id` changed (`editPattern`),
//   the fields left out kept, `exprs` merged (a key null goes; a count given as a number takes
//   its expression off), `instances` the `copies` given. The node and the copies follow:
//   copies past the count go, and what read them stands in.
// - On the items the mirror plane is `across` (a body's `plane` is its own plane).
// - `madeTail`'s `axis` and `angle` (a revolution's) are a feature pattern's own fields.
//
// # Copies
//
// A verb's node may hold a copy of a value of another item that no node input carries: a
// trim's split direction (its curve's frame normal, on a kernel without `along`), a split's frame (its curve cutter's
// plane), a press's, refillet's, rechamfer's or remove's face (its face item's body and
// reference). After every command (`rewriteCopies`), each such item that reads an item the
// command wrote -- through `document_readers`, transitive (a trim reads its curve's sketch's
// frame through the curve), or a face item by its parts -- is written again from its own
// fields, in the same batch; the diff writes nothing where the copy still holds. So tilting a
// sketch under a trimmed curve turns the trim's direction with it, as the 0.14 layer's
// rewrite of every node did.
//
// # Readers
//
// A command that removes nodes (`delete`, `merge`, `snip`, `explode`) looks up who reads them
// with `document_readers`. Profile loops (`profile.from_curves` `curves` / `per_loop`) are
// rewritten as the page rewrote them (the arc a fillet adds, the curve a merge makes, the
// curves an explode or a trim leaves). Then every other node still reading what went: a curve
// or a sketch on a plane that went is written again (it falls back to Top, its `plane` kept
// in `meta.forge`); a sketch whose frame stood on what went falls back to Top the same way;
// any other node is a `value.unresolved` stand-in of its output type, `why` "<id>: curve #n
// is gone" (the 0.14 layer's words). A held node no item names any more goes with its last
// item.
import { headId, helperId, itemOfId, isFacePlaneId, CURVE_KINDS, isBodyKind, isMadeKind, isQuickKind, isBody, isSketch, isCurve, isHeldProfile, isPattern, isSketchPattern, isPatternCopy, metaOp, bumpId, heldOf } from "./forge-model.js";
import { bodyNode, facePlaneId, docPicks } from "./forge-picks.js";
import { Q } from "./forge-curves.js";
import { composeMove, turnOf } from "./forge-move.js";
import { buildModel, freeModel, madeByCall, curveName, pruneConstraints, DIMENSIONS, dimensionValue, sketchLists, curveEntities, writeBack, refusalOf } from "./forge-constraints.js";
import { copyCurve, patternArgs, featureCopies, patternCentre, eachCopy, stepLines } from "./forge-constraints.js";
import { references, renameIn, evalAll, overridesFor, geometryOf } from "./forge-exprs.js";
import { heldFields, heldSlots, fieldLabel, cornerRadius, roundMisfit, roundedRectPieces } from "./forge-constraints.js";
import { UNITS } from "./forge-model.js";
import { partOps } from "./forge-links.js";

/// How close the pieces of a curve must meet (the page's `LOOP_TOLERANCE`).
const LOOP_TOLERANCE = 1e-3;
/// How close two curves' ends must be for a sketch fillet to round their corner (the page's
/// `LOOP_TOLERANCE * 10`).
const MEET_TOLERANCE = 1e-2;

const fail = (why) => { throw new Error(why); };

/// Fields the page keeps only while it runs: never written to a node (its `items()` hook
/// dropped them).
const RUNTIME_KEYS = ["cache", "gpu", "job", "dirty", "waiting", "version", "ghostFaces", "sig", "bounds", "beziers", "sketch", "error", "closure", "joined", "jobAt", "sigOut", "waitingSig", "rev"];

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const clone = (v) => (v === null || typeof v !== "object" ? v : structuredClone(v));
const get = (m, k) => (isMap(m) && Object.hasOwn(m, k) ? m[k] : undefined);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const U32_MAX = 4294967295;
const idOf = (v) => (typeof v === "number" && v >= 0 && Number.isInteger(v) && v <= U32_MAX ? v : undefined);
const idsOf = (v) => (Array.isArray(v) ? v.map(idOf).filter((x) => x !== undefined) : []);
const orElse = (v, b) => (v === undefined || v === null ? b : clone(v));

/// A command's value as the page keeps it, less the runtime keys at any depth.
function kept(v) {
    if (Array.isArray(v)) return v.map(kept);
    if (isMap(v)) {
        const out = {};
        for (const [k, x] of Object.entries(v)) if (!RUNTIME_KEYS.includes(k)) out[k] = kept(x);
        return out;
    }
    return v;
}

/// Literal equality, objects by their keys in any order.
function same(a, b) {
    if (a === b) return true;
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (isMap(a)) {
        if (!isMap(b)) return false;
        const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
        return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
    }
    return false;
}

/// One kernel call; its refusal an `Error` in the kernel's words, the export's own
/// `<what>: ` taken off.
function call(kernel, name, ...args) {
    const fn = kernel?.[name];
    if (typeof fn !== "function") throw new Error(`the kernel has no \`${name}\``);
    try {
        return fn(...args);
    } catch (e) {
        const text = String(e?.message ?? e);
        const what = `${name.replace(/^cadaclysm_blacksmith_/, "")}: `;
        throw new Error(text.startsWith(what) ? text.slice(what.length) : text);
    }
}

/// The kinds by name, read once per kernel.
const registries = new WeakMap();
function kindsOf(kernel) {
    let r = registries.get(kernel);
    if (!r) {
        r = new Map(JSON.parse(call(kernel, "cadaclysm_blacksmith_document_kinds")).map((k) => [k.name, k]));
        registries.set(kernel, r);
    }
    return r;
}

// ---------------------------------------------------------------------------------
// Ids and planes.

/// The item a forge node belongs to (`i<n>` or `i<n>_<role>`), else undefined.
function ownerOf(id) {
    const m = typeof id === "string" ? /^i(0|[1-9][0-9]*)(?:_(.+))?$/.exec(id) : null;
    if (!m) return undefined;
    const n = Number(m[1]);
    return n <= U32_MAX ? n : undefined;
}

const ORIGIN_FRAMES = { top: "xy", front: "xz", right: "yz" };
const ORIGIN_PLANES = { xy: "top", xz: "front", yz: "right" };

/// The page's plane a frame field names: an origin plane, a sketch (`i<s>`), a face of a
/// body (`f<b>_<k>`); undefined for anything else.
function planeOfFrame(f) {
    if (typeof f !== "string") return undefined;
    if (Object.hasOwn(ORIGIN_PLANES, f)) return ORIGIN_PLANES[f];
    const s = itemOfId(f);
    if (s !== undefined) return s;
    if (isFacePlaneId(f)) {
        const [b, k] = f.slice(1).split("_");
        return `face:${Number(b)}:${Number(k)}`;
    }
    return undefined;
}

/// A page plane key: `{ origin }`, `{ sketch }` or `{ face: { body, index } }`.
function planeKey(v) {
    if (typeof v === "string") {
        if (Object.hasOwn(ORIGIN_FRAMES, v)) return { origin: v };
        const m = /^face:\+?([0-9]+):\+?([0-9]+)$/.exec(v);
        if (!m) return undefined;
        const body = Number(m[1]), index = Number(m[2]);
        return body <= U32_MAX && index <= U32_MAX ? { face: { body, index } } : undefined;
    }
    if (typeof v === "number" && v >= 0 && Number.isInteger(v)) return { sketch: Math.min(v, U32_MAX) };
    return undefined;
}

// ---------------------------------------------------------------------------------
// Curves and pieces.

/// The shape keys a curve kind's node holds.
const SHAPE_KEYS = {
    line: ["x0", "y0", "x1", "y1"], rect: ["x0", "y0", "x1", "y1"], arc: ["x0", "y0", "xm", "ym", "x1", "y1"], circle: ["cx", "cy", "r"],
    ellipse: ["cx", "cy", "rx", "ry"], polygon: ["cx", "cy", "r", "sides", "angle"], polyline: ["points", "closed"],
    nurbs: ["points", "degree", "weights", "closed"], polycurve: ["pieces", "closed"],
};
const PAGE_CURVE_KINDS = Object.fromEntries(Object.entries(CURVE_KINDS).map(([k, v]) => [v, k]));
const isCurveKind = (k) => Object.hasOwn(CURVE_KINDS, k);
/// An item that is there and a curve (forge-model.js's `isCurve` holds for no item at all).
const curveItem = (it) => it !== undefined && isCurve(it);

/// A polycurve piece as the page holds it (`{ kind, shape }`, `nurbs`) as `curve.polycurve`
/// takes it (`{ kind, ...shape }`, `spline`).
export function pieceToNode(p) {
    const k = get(p, "kind");
    const out = { kind: k === "nurbs" ? "spline" : k === undefined ? null : clone(k) };
    const sh = get(p, "shape");
    if (isMap(sh)) for (const [x, v] of Object.entries(sh)) out[x] = clone(v);
    return out;
}

/// A `curve.polycurve` piece as the page holds it.
export function pieceFromNode(p) {
    if (!isMap(p)) return clone(p);
    const { kind, ...shape } = p;
    return { kind: kind === "spline" ? "nurbs" : kind === undefined ? null : clone(kind), shape: clone(shape) };
}

/// A piece's two ends (node form): a line's or an arc's, a polyline's or spline's first and
/// last point; undefined where it has none.
function pieceEnds(p) {
    if (p.kind === "line" || p.kind === "arc") return [[p.x0, p.y0], [p.x1, p.y1]];
    const pts = p.points;
    return Array.isArray(pts) && pts.length ? [clone(pts[0]), clone(pts[pts.length - 1])] : undefined;
}

/// Whether a chain of pieces (node form, in chain order) ends on its start.
function chainCloses(pieces) {
    const a = pieces.length ? pieceEnds(pieces[0]) : undefined, b = pieces.length ? pieceEnds(pieces[pieces.length - 1]) : undefined;
    return Boolean(a && b) && same(a[0], b[1]);
}

/// The curve a chain of pieces (node form) is, as the page's `chainCurve` makes it: one piece
/// that piece's own kind; lines only a polyline; else a polycurve with its two ends.
function curveOfPieces(pieces, closed = false) {
    if (pieces.length === 1 && !closed) {
        const { kind, shape } = pieceFromNode(pieces[0]);
        return { kind, shape };
    }
    if (pieces.length && pieces.every((p) => p.kind === "line")) {
        const pts = [[pieces[0].x0, pieces[0].y0], ...pieces.map((p) => [p.x1, p.y1])];
        if (closed) pts.pop();
        return { kind: "polyline", shape: { points: pts, closed } };
    }
    return { kind: "polycurve", shape: { pieces: pieces.map(pieceFromNode), closed, ends: endsOf(pieces, closed) } };
}

/// A polycurve's `ends` as the page keeps them: its first piece's start and its last
/// piece's end, `[[0, 0], [0, 0]]` closed.
function endsOf(pieces, closed) {
    if (closed || !pieces.length) return [[0, 0], [0, 0]];
    return [pieceEnds(pieces[0])?.[0] ?? null, pieceEnds(pieces[pieces.length - 1])?.[1] ?? null];
}

/// A curve item's pieces (node form) and whether `profile_from_pieces` is to close them.
function piecesOfCurve(c) {
    const kind = get(c, "kind"), shape = get(c, "shape");
    if (kind === "polycurve") {
        const p = get(shape, "pieces");
        if (!Array.isArray(p)) fail("a polycurve without pieces");
        return { pieces: p.map(pieceToNode), closed: get(shape, "closed") === true };
    }
    if (!isCurveKind(kind)) fail(`no curve kind \`${kind}\``);
    // a rounded rectangle: its sides and corner arcs (forge-constraints.js's `roundedRect`)
    const r = cornerRadius(c);
    if (r && !roundMisfit(shape, r)) return { pieces: roundedRectPieces(shape, r).map(pieceToNode), closed: true };
    const piece = { kind: kind === "nurbs" ? "spline" : kind };
    for (const k of SHAPE_KEYS[kind]) if (get(shape, k) !== undefined) piece[k] = clone(shape[k]);
    return { pieces: [piece], closed: false };
}

/// `f` on a new profile handle, freed after.
export function withProfile(kernel, make, f) {
    const h = make();
    try {
        return f(h);
    } finally {
        call(kernel, "cadaclysm_blacksmith_profile_free", h);
    }
}

/// A curve item as a profile handle (free it).
export function curveProfile(kernel, c) {
    const { pieces, closed } = piecesOfCurve(c);
    return call(kernel, "cadaclysm_blacksmith_profile_from_pieces", JSON.stringify(pieces), closed, LOOP_TOLERANCE);
}

const piecesJson = (kernel, h) => JSON.parse(call(kernel, "cadaclysm_blacksmith_profile_pieces_json", h));

const CLOSED_KINDS = ["rect", "polygon", "circle", "ellipse"];

/// The sketch fillet (see the header). `curves`: item fields (`{ kind, shape }`).
export function sketchFillet(kernel, curves, radius) {
    if (curves.length === 2) {
        const [a, b] = curves;
        if (!a || !b) fail("a fillet of two curves needs both");
        const out = withProfile(kernel, () => curveProfile(kernel, a), (ha) => withProfile(kernel, () => curveProfile(kernel, b), (hb) =>
            JSON.parse(call(kernel, "cadaclysm_blacksmith_profile_fillet_corner", ha, hb, radius, MEET_TOLERANCE))));
        return { two: { a: curveOfPieces(out.a), b: curveOfPieces(out.b), arc: pieceFromNode(out.arc).shape } };
    }
    if (curves.length !== 1 || !curves[0]) fail("a sketch fillet takes one curve or two");
    const c = curves[0], kind = get(c, "kind"), shape = get(c, "shape");
    return withProfile(kernel, () => curveProfile(kernel, c), (h) => {
        const closed = CLOSED_KINDS.includes(kind) ? true
            : kind === "polycurve" ? get(shape, "closed") === true || chainCloses(piecesJson(kernel, h))
                : get(shape, "closed") === true;
        const pieces = withProfile(kernel, () => call(kernel, "cadaclysm_blacksmith_profile_round", h, radius, null, !closed), (r) => piecesJson(kernel, r));
        const out = { pieces: pieces.map(pieceFromNode) };
        // A polyline keeps its own `closed`, as the page handed it on (absent: left out).
        const cl = kind === "polyline" ? get(shape, "closed") : closed;
        if (cl !== undefined) out.closed = cl;
        out.ends = endsOf(pieces, closed);
        return { one: { kind: "polycurve", shape: out } };
    });
}

/// The sketch trim (see the header). `curve`, `cutters`: item fields.
export function trimmedCurves(kernel, curve, cutters, piece) {
    const handles = [];
    try {
        for (const c of cutters) handles.push(curveProfile(kernel, c));
        const hs = Uint32Array.from(handles);
        return withProfile(kernel, () => curveProfile(kernel, curve), (h) => {
            const n = call(kernel, "cadaclysm_blacksmith_profile_trim_count", h, hs, piece, LOOP_TOLERANCE);
            const out = [];
            for (let k = 0; k < n; k++) {
                const pieces = withProfile(kernel, () => call(kernel, "cadaclysm_blacksmith_profile_trim_chain", h, hs, piece, k, LOOP_TOLERANCE), (t) => piecesJson(kernel, t));
                out.push(curveOfPieces(pieces));
            }
            return out;
        });
    } finally {
        for (const h of handles) call(kernel, "cadaclysm_blacksmith_profile_free", h);
    }
}

// ---------------------------------------------------------------------------------
// The draft.

/// The node fields a rename leaves to the forge: a node's meta and a sketch's records (the
/// forge's own, rewritten from its items' fields); and what is never an expression.
const RENAME_KEPT = ["id", "kind", "name", "meta", "forge_constraints"];

/// The document as a command's ops leave it (see the header).
export class Draft {
    constructor(model, env = {}, broken = new Map()) {
        this.model = model;
        this.kernel = model.kernel;
        this.doc = model.doc;
        this.env = env;
        this.broken = broken;          // item -> why: written as a stand-in (the kernel refused its node)
        this.ops = [];
        this.order = model.nodes().map((n) => n.id);
        this.over = new Map();         // id -> node as the ops left it, null: removed
        this.written = new Set();      // the items whose nodes this command wrote
        this._meta = undefined;
        this.skipped = undefined;      // a sketch copy's: the curves it did not copy
    }

    node(id) {
        return this.over.has(id) ? (this.over.get(id) ?? undefined) : this.model.node(id);
    }

    has(id) {
        return this.node(id) !== undefined;
    }

    index(id) {
        return this.order.indexOf(id);
    }

    /// The command's copy of the forge meta; asking for it marks it moved.
    forge() {
        this._meta ??= this.model.forgeMeta();
        return this._meta;
    }

    get metaMoved() {
        return this._meta !== undefined;
    }

    nameFor(kind) {
        return this.model.nameFor(kind, this.forge()).name;
    }

    bump(n) {
        bumpId(this.forge(), n);
    }

    add(node, at = this.order.length) {
        at = Math.min(Math.max(at, 0), this.order.length);
        this.order.splice(at, 0, node.id);
        this.over.set(node.id, node);
        this.ops.push({ op: "add", node, at });
        this._wrote(node.id);
    }

    set(id, fields) {
        const cur = this.node(id) ?? fail(`set: no node \`${id}\``);
        const next = { ...cur };
        for (const [k, v] of Object.entries(fields)) {
            if (v === null) delete next[k];
            else next[k] = clone(v);
        }
        this.over.set(id, next);
        this.ops.push({ op: "set", id, fields });
        this._wrote(id);
    }

    remove(id) {
        const at = this.index(id);
        if (at < 0) fail(`remove: no node \`${id}\``);
        this.order.splice(at, 1);
        this.over.set(id, null);
        this.ops.push({ op: "remove", id });
        this._wrote(id);
    }

    /// Parameter `name` set to `value` (a literal, or "=expression"; null removes it). While a
    /// configuration is active, a value for a parameter the document has is that
    /// configuration's override (the base stays); a new one goes into the base. A removed one
    /// leaves every configuration's override of it too, before it goes (the kernel refuses an
    /// override of a parameter there is not).
    param(name, value) {
        const { list, active } = this.configs();
        if (value !== null && active !== null && Object.hasOwn(this.baseParams(), name)) {
            this.setConfigs(list.map((c) => (c.name === active ? { ...c, params: { ...c.params, [name]: value } } : c)), active);
            return;
        }
        if (value === null && list.some((c) => Object.hasOwn(c.params, name))) {
            this.setConfigs(list.map((c) => (Object.hasOwn(c.params, name) ? { ...c, params: Object.fromEntries(Object.entries(c.params).filter(([k]) => k !== name)) } : c)), active);
        }
        this.ops.push({ op: "param", name, value });
        (this.paramsSet ??= {})[name] = value;
    }

    /// The configurations as this command's ops so far leave them: `{ list, active }`, the
    /// kernel's list (`configsOf`) and the active one's name (null: the document as written).
    configs() {
        this._configs ??= configsOf(this.kernel, this.doc);
        return this._configs;
    }

    /// The configurations set to `list` and `active`: a `configurations` op when the list
    /// changed, a `configuration` op when the active one did. The kernel checks a
    /// `configuration` op's name as it applies it (and undo applies the inverses backwards), so
    /// a list that changes under an active name that changes or goes is written between
    /// `configuration: null` and the new name: each op, forwards and backwards, names one there is.
    setConfigs(list, active) {
        const was = this.configs();
        const listed = JSON.stringify(list) !== JSON.stringify(was.list);
        let now = was.active;
        if (listed && now !== null && (active !== now || !list.some((c) => c.name === now))) {
            this.ops.push({ op: "configuration", name: null });
            now = null;
        }
        if (listed) this.ops.push({ op: "configurations", configurations: clone(list) });
        if (active !== now) this.ops.push({ op: "configuration", name: active });
        this._configs = { list: clone(list), active };
    }

    /// Parameter `from` renamed `to`: the kernel's `param_rename`, which rewrites every
    /// reference in the nodes' expression fields, the parameters and the variants. The draft
    /// mirrors it on its nodes (`renameIn` on every `=` text outside a node's meta and its
    /// `forge_constraints`, which are the forge's own to rewrite) and its parameters, so the
    /// command's reads after it see the new name.
    renameParam(from, to) {
        const params = this.baseParams();
        this.ops.push({ op: "param_rename", from, to });
        const walk = (v, moved) => {
            if (typeof v === "string") {
                const r = v.startsWith("=") ? renameIn(v, from, to) : v;
                if (r !== v) moved.at = true;
                return r;
            }
            if (Array.isArray(v)) return v.map((x) => walk(x, moved));
            if (isMap(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, moved)]));
            return v;
        };
        for (const id of this.order) {
            const nd = this.node(id);
            if (!nd) continue;
            const moved = { at: false };
            const next = Object.fromEntries(Object.entries(nd).map(([k, v]) => [k, RENAME_KEPT.includes(k) ? v : walk(v, moved)]));
            if (moved.at) this.over.set(id, next);
        }
        this.paramsSet ??= {};
        for (const [name, v] of Object.entries(params)) {
            const r = typeof v === "string" && v.startsWith("=") ? renameIn(v, from, to) : v;
            if (name === from) this.paramsSet[to] = r;
            else if (r !== v) this.paramsSet[name] = r;
        }
        this.paramsSet[from] = null;
        // The kernel's op renames the configurations' overrides too: the draft's copy follows.
        const { list, active } = this.configs();
        this._configs = { list: list.map((c) => (Object.hasOwn(c.params, from) ? { ...c, params: Object.fromEntries(Object.entries(c.params).map(([k, v]) => [k === from ? to : k, v])) } : c)), active };
    }

    /// The document's own parameters as this command's ops so far leave them
    /// (`document_params` with what it set laid over): no configuration's overrides.
    baseParams() {
        const out = JSON.parse(call(this.kernel, "cadaclysm_blacksmith_document_params", this.doc));
        for (const [name, v] of Object.entries(this.paramsSet ?? {})) {
            if (v === null) delete out[name];
            else out[name] = v;
        }
        return out;
    }

    /// The parameters as this command's ops so far leave them and as they evaluate -- the
    /// base (`baseParams`) with the active configuration's overrides laid over -- and `set` (a
    /// command's map, a null taking one away) over those.
    params(set = {}) {
        const out = this.baseParams();
        const { list, active } = this.configs();
        if (active !== null) for (const [name, v] of Object.entries(list.find((c) => c.name === active)?.params ?? {})) if (Object.hasOwn(out, name)) out[name] = v;
        for (const [name, v] of Object.entries(set)) {
            if (v === null) delete out[name];
            else out[name] = v;
        }
        return out;
    }

    /// An op that is no node's (a linked part's `component` or `link` op, forge-links.js),
    /// recorded as it is.
    raw(op) {
        this.ops.push(clone(op));
    }

    /// Node `id` as `node`, whose kind differs: removed, and added again at its place.
    replace(id, node) {
        const at = this.index(id);
        this.remove(id);
        this.add(node, at);
    }

    _wrote(id) {
        const n = ownerOf(id);
        if (n !== undefined) this.written.add(n);
    }

    /// The ids of item `n`'s nodes (its helpers and its head), in document order.
    nodesOf(n) {
        return this.order.filter((id) => ownerOf(id) === n);
    }

    /// Item `n` as the model lists it, while its nodes are still in the draft; undefined
    /// for none (or one this command removed). One whose head this command wrote (a new
    /// item, an adopted held one) as that head says.
    item(n) {
        const it = this.model.item(n);
        if (it && !this.over.has(headId(n))) return this.has(it.of !== undefined ? it.node : headId(n)) ? it : undefined;
        const head = this.node(headId(n));
        if (!head) return undefined;
        const kind = head.meta?.forge?.kind;
        return { id: n, head, helpers: [], kind: typeof kind === "string" ? kind : (PAGE_CURVE_KINDS[head.kind] ?? ""), name: head.name };
    }

    /// The nodes that read node `id` (`transitive`: and what reads those), as the document
    /// has them before this command.
    readers(id, transitive = false) {
        if (this.model.node(id) === undefined) return [];
        return JSON.parse(call(this.kernel, "cadaclysm_blacksmith_document_readers", this.doc, id, transitive));
    }

    /// `++counters[kind]`, the number alone (a name the page writes with another label).
    count(kind) {
        const m = this.forge();
        this.model.nameFor(kind, m);
        return m.counters[kind];
    }

    /// The face reference of face `k` of body item `b`, off the evaluated document.
    faceRef(b, k) {
        return this._picks(`face ${k} of #${b}`).faceRef(b, k);
    }

    /// The reference of edge `k` of body item `b`, off the evaluated document.
    edgeRef(b, k) {
        return this._picks(`edge ${k} of #${b}`).edgeRef(b, k);
    }

    /// The reference of face `k` of node `id`'s result, off the evaluated document.
    nodeFaceRef(id, k) {
        return this._picks(`face ${k} of \`${id}\``).nodeFaceRef(id, k);
    }

    /// The face of node `id`'s result the page's own reference (eight numbers) finds, -1 none.
    findFace(id, ref, hint) {
        return this._picks(`a face of \`${id}\``).findFace(id, ref, hint);
    }

    /// Frame node `id`'s twelve numbers: as the document last evaluated it, or -- where this
    /// command's ops so far touch it or what it reads -- as they leave it, through a probe
    /// of those ops (its result read while the probe is open, then ended). A probe the
    /// kernel refuses (an op of an item that will stand in) reads the last evaluation.
    frameValue(id) {
        if (this._touches(id)) {
            const batch = JSON.stringify({ op: "batch", ops: this.ops });
            let statuses;
            try {
                statuses = JSON.parse(call(this.kernel, "cadaclysm_blacksmith_document_probe", this.doc, batch, JSON.stringify([id])));
            } catch {
                statuses = undefined;
            }
            if (statuses !== undefined) {
                try {
                    const st = Array.isArray(statuses) ? statuses.find((x) => x?.id === id) : undefined;
                    if (st && st.state !== "ok") fail(`\`${id}\` has not been built`);
                    return JSON.parse(call(this.kernel, "cadaclysm_blacksmith_document_value", this.doc, id));
                } finally {
                    call(this.kernel, "cadaclysm_blacksmith_document_probe_end", this.doc);
                }
            }
        }
        return this._picks(`the frame \`${id}\``).frameValue(id);
    }

    /// Node `id`'s value (`document_value`, parsed) as this command's ops so far leave it:
    /// read in a probe of them, then ended. Refused in the kernel's words, or "`id`: <its
    /// error>" where it does not evaluate.
    probeValue(id) {
        const batch = JSON.stringify({ op: "batch", ops: this.ops });
        const statuses = JSON.parse(call(this.kernel, "cadaclysm_blacksmith_document_probe", this.doc, batch, JSON.stringify([id])));
        try {
            const st = Array.isArray(statuses) ? statuses.find((x) => x?.id === id) : undefined;
            if (st && st.state !== "ok") fail(`${id}: ${st.error ?? st.state}`);
            return JSON.parse(call(this.kernel, "cadaclysm_blacksmith_document_value", this.doc, id));
        } finally {
            call(this.kernel, "cadaclysm_blacksmith_document_probe_end", this.doc);
        }
    }

    /// Body item `n`'s bounds (`bounds64`: six numbers) off the evaluated document.
    bounds(n) {
        return this._picks(`the bounds of #${n}`).bounds(n);
    }

    /// Body item `n`'s result kind ("solid", "sheet", "none", ...) off the evaluated document.
    resultKind(n) {
        return this._picks(`the result of #${n}`).resultKind(n);
    }

    /// Whether this command's ops so far add, set or remove node `id` or a node it reads.
    _touches(id) {
        if (!this.ops.length) return false;
        const touched = new Set(this.ops.map((o) => (o.op === "add" ? o.node.id : o.id)));
        if (touched.has(id) || this.model.node(id) === undefined) return true;
        const inputs = JSON.parse(call(this.kernel, "cadaclysm_blacksmith_document_inputs", this.doc, id, true));
        return inputs.some((x) => touched.has(x));
    }

    _picks(what) {
        return this.env?.picks ?? fail(`no geometry: ${what}`);
    }
}

/// A delete of items `doomed` that a field or a parameter follows (an expression naming one
/// of their nodes) is refused, naming the bodies and the followers ("Top plate is followed by
/// Standoff height, gap"), unless the command's `replace` rows cover every follower: `{ id,
/// key, value }` writes item `id`'s field `key` as the number `value` and drops its
/// expression, `{ param, value }` sets the parameter to `value`; both before anything goes.
function followersGo(d, cmd, doomed) {
    const gone = new Set(doomed);
    const hits = (text) => references(text).map(ownerOf).filter((n) => n !== undefined && gone.has(n));
    const followed = new Set(), followers = [];
    for (const it of d.model.items()) {
        if (it.of !== undefined || gone.has(it.id) || !d.item(it.id)) continue;
        const c = readItem(d, it.id);
        for (const [key, text] of exprEntries(c)) {
            const h = hits(text);
            if (!h.length) continue;
            h.forEach((n) => followed.add(n));
            followers.push({ tag: `${it.id}|${key}`, label: fieldName(c, key) });
        }
    }
    for (const [name, v] of Object.entries(d.params())) {
        const h = typeof v === "string" ? hits(v) : [];
        if (!h.length) continue;
        h.forEach((n) => followed.add(n));
        followers.push({ tag: `param|${name}`, label: name });
    }
    if (!followers.length) return;
    const rows = orElse(get(cmd, "replace"), []);
    if (!Array.isArray(rows)) fail("delete: `replace` is not a list");
    const covered = new Set(rows.map((r) => (get(r, "param") !== undefined ? `param|${r.param}` : `${idOf(get(r, "id"))}|${get(r, "key")}`)));
    const left = followers.filter((f) => !covered.has(f.tag));
    if (left.length) {
        const names = doomed.filter((n) => followed.has(n)).map((n) => nameText(readItem(d, n).name));
        fail(`${names.join(", ")} is followed by ${left.map((f) => f.label).join(", ")}`);
    }
    for (const row of rows) {
        const value = num(get(row, "value")) ?? fail("delete: a `replace` row without a number `value`");
        if (get(row, "param") !== undefined) {
            d.param(String(row.param), value);
            continue;
        }
        const n = idOf(get(row, "id"));
        if (n === undefined || !d.item(n) || gone.has(n)) fail(`delete: #${n ?? "?"} is not an item that stays`);
        const key = String(get(row, "key"));
        const c = readItem(d, n);
        if (key.startsWith("dim:")) {
            writeDimensionRow(d, n, c, Number(key.slice(4)), { expr: null });
            continue;
        }
        setKey(d, c, key, value);
        c.exprs = mergeExprs(c.exprs, { [key]: null });
        writeAny(d, n, c);
    }
}

// ---------------------------------------------------------------------------------
// Items: their page fields off their nodes, and back.

/// What reads the page's frame field `plane` resolves to, for item `n` writing it: a frame
/// literal, or a face plane's node (`pending` gets it when it is new).
function frameFor(d, plane, pending) {
    const k = planeKey(plane);
    if (!k) return "xy";
    if (k.origin) return ORIGIN_FRAMES[k.origin];
    if (k.sketch !== undefined) return isSketch(d.item(k.sketch)) ? headId(k.sketch) : "xy";
    const { body, index } = k.face;
    if (!isBody(d.item(body))) return "xy";
    const id = facePlaneId(body, index);
    if (!d.has(id) && !pending.some((p) => p.id === id)) {
        pending.push({ id, kind: "frame.on_face", solid: bodyNode(d.model, body), face: d.faceRef(body, index) });
    }
    return id;
}

/// The head's own keys, its page fields' name and hidden flag.
function headOf(n, kind, fields) {
    const out = { id: headId(n), kind };
    if (typeof fields.name === "string") out.name = fields.name;
    if (fields.hidden === true) out.hidden = true;
    return out;
}

/// Fields the head node holds outside `meta.forge`.
const OWN = ["id", "name", "hidden"];

/// A stand-in for a node whose input went (`meta.forge.was`, see the header) as the node it
/// was; any other node as it is.
function wasNode(nd) {
    const was = nd?.kind === "value.unresolved" ? nd.meta?.forge?.was : undefined;
    if (!isMap(was)) return nd;
    const { was: _, ...forge } = nd.meta.forge;
    const out = { ...clone(was), id: nd.id };
    const meta = { ...nd.meta, forge };
    if (Object.keys(forge).length || Object.keys(meta).length > 1) out.meta = meta;
    return out;
}

/// The page fields of a stand-in, off its head.
function readStandIn(n, head) {
    const mf = clone(head.meta?.forge ?? {});
    delete mf.was;
    return { ...mf, id: n, name: head.name, hidden: head.hidden === true };
}

/// The head kinds of a curve that reads its sketch's solved node (`switchOf`).
const SWITCHED_KINDS = ["curve.from_sketch", "curve.from_sketch_chain"];
const isSwitched = (nd) => isMap(nd) && SWITCHED_KINDS.includes(nd.kind);

/// Whether curve item `n` (fields `c`) reads its sketch's solved node, and how: it lies on a
/// sketch; its kind is a line, an arc, a circle, an open NURBS (one entity: `curve.from_sketch`)
/// or a rectangle, a polygon, a polyline (their sides: `curve.from_sketch_chain`); a record of
/// the sketch names it, applied or red, or it is a source of a live pattern on the sketch (a
/// record on a copy moves the source in the node: `isPatternSource`); and the sketch's
/// session holds it (`curveEntities` describes it, as `buildModel` adds it). `{ sketch, kind,
/// entity, reversed }` or `{ sketch, kind, entities, closed }`; undefined where it stays a
/// plain `curve.*`.
function switchOf(d, n, c) {
    const s = typeof c.plane === "number" && isSketch(d.item(c.plane)) ? c.plane : undefined;
    if (s === undefined || !isMap(c.shape)) return undefined;
    const chain = ["rect", "polygon", "polyline"].includes(c.kind);
    if (!chain && !["line", "arc", "circle", "nurbs", "ellipse"].includes(c.kind)) return undefined;
    // an ellipse is the kernel's only where a field holds an expression (`curveEntities`)
    if (c.kind === "ellipse" && !heldFields(c).length) return undefined;
    if (c.kind === "nurbs" && c.shape.closed) return undefined;
    // a polygon whose sides follow an expression is the node's own polygon (Correction 2): its
    // sides by place name, `<ring>#side<k>`, as many as its evaluated count (`followSides`)
    if (isLivePolygon(c)) {
        const sides = Math.max(3, Math.round(num(c.shape.sides) ?? 3));
        return { sketch: headId(s), kind: "curve.from_sketch_chain", entities: Array.from({ length: sides }, (_, k) => `${n}:ring#side${k}`), closed: true };
    }
    const records = readItem(d, s, { raw: true }).constraints;
    const named = Array.isArray(records) && records.some((k) => isMap(k) && Array.isArray(k.refs) && k.refs.some((r) => get(r, "curve") === n));
    if (!named && !isPatternSource(d, s, n) && !heldFields(c).length && !cornerRadius(c)) return undefined;
    let got;
    try {
        got = curveEntities(d.kernel, { ...c, id: n });
    } catch {
        return undefined;
    }
    const sketch = headId(s);
    if (chain) {
        const entities = got.chain ?? got.entities.filter((e) => e.line && /:side:\d+$/.test(e.id)).map((e) => e.id);
        return { sketch, kind: "curve.from_sketch_chain", entities, closed: c.kind !== "polyline" || c.shape.closed === true };
    }
    return got.reversed ? { sketch, kind: "curve.from_sketch", entity: `${n}:curve`, reversed: true } : { sketch, kind: "curve.from_sketch", entity: `${n}:curve` };
}

/// Whether curve `n` is among the `sources` of a live pattern on sketch `s` (a `sketch_pattern`
/// group with its `value` head, as `liveFeatures` reads them).
function isPatternSource(d, s, n) {
    for (const id of d.order) {
        const g = ownerOf(id);
        if (g === undefined || id !== headId(g) || !isSketchPattern(d.item(g)) || d.node(id)?.kind !== "value") continue;
        const f = readItem(d, g, { raw: true });
        if (f.plane === s && idsOf(f.sources).includes(n)) return true;
    }
    return false;
}

/// Whether curve fields `c` are a polygon whose `sides` follows an expression (`exprs.sides`):
/// on a sketch, a live polygon of its node (`liveFeatures`).
const isLivePolygon = (c) => isMap(c) && c.kind === "polygon" && isMap(c.shape) && isText(get(c.exprs, "sides"));

/// Polygon fields `c` with `shape.sides` its `exprs.sides` evaluated at `params` (the
/// draft's when not given): the page's `sides` holds the count the node solves. Refused
/// "<name>: `sides` must be a whole number, 3 or more", or "<name> sides: <error>" where the
/// expression does not evaluate. Anything else as it is. Whether it changed.
function followSides(d, c, params = undefined) {
    if (!isLivePolygon(c)) return false;
    const text = c.exprs.sides;
    let got;
    try {
        const now = kernelParams(d);
        [got] = evalAll(d.kernel, d.doc, [text], overridesFor(now, params ?? d.params()));
    } catch (e) {
        got = { error: messageOf(e) };
    }
    const name = nameText(c.name);
    if (got?.error !== undefined || typeof got?.value !== "number") fail(`${name} sides: ${got?.error ?? "not a number"}`);
    if (!(Number.isInteger(got.value) && got.value >= 3)) fail(`${name}: \`sides\` must be a whole number, 3 or more`);
    if (got.value > 64) fail(`${name}: \`sides\` must be at most 64`);
    if (c.shape.sides === got.value) return false;
    c.shape = { ...c.shape, sides: got.value };
    return true;
}

/// Curve fields `c` with each held field (`heldFields`: a field typed as an expression) at its
/// expression's value at `params` (the draft's when not given), so the page's session holds
/// it where the node's kernel does. Refused "<name> <field>: <error>" where one does not
/// evaluate, or gives a radius that is not positive. Whether it changed.
function followHeld(d, c, params = undefined) {
    const held = heldFields(c);
    if (!held.length) return false;
    let got;
    try {
        const now = kernelParams(d);
        got = evalAll(d.kernel, d.doc, held.map((h) => h.text), overridesFor(now, params ?? d.params()));
    } catch (e) {
        got = held.map(() => ({ error: messageOf(e) }));
    }
    const shape = clone(c.shape);
    let changed = false;
    held.forEach((h, i) => {
        const g = got[i], what = `${nameText(c.name)} ${fieldLabel(h.key)}`;
        if (g?.error !== undefined || typeof g?.value !== "number" || !Number.isFinite(g.value)) fail(`${what}: ${g?.error ?? "not a number"}`);
        if (h.which === "r" && !(g.value > 0)) fail(`${what} = ${g.value}: a radius must be positive`);
        if (h.which === "len" && !(g.value > 0)) fail(`${what} = ${g.value}: a semi-axis must be positive`);
        if (h.which === "round" && !(g.value >= 0)) fail(`${what} = ${g.value}: a corner radius cannot be negative`);
        const path = h.key.split(".").slice(1), last = path.pop();
        const holder = path.reduce((v, p) => v?.[Array.isArray(v) ? Number(p) : p], shape);
        if (!holder) return;
        const at = Array.isArray(holder) ? Number(last) : last;
        if (holder[at] !== g.value) { holder[at] = g.value; changed = true; }
    });
    const misfit = c.kind === "rect" ? roundMisfit(shape, cornerRadius({ kind: "rect", shape })) : "";
    if (misfit) fail(`${nameText(c.name)}: ${misfit}`);
    if (changed) c.shape = shape;
    return changed;
}

/// Curve `c`'s `exprs` keys checked where they are written (`set`, a `params` row): each one
/// holding a text must be a field that takes one (`heldSlots`), else refused "<op>: <name>
/// <field> takes a number" -- a closed spline's and a polycurve's say why.
function checkHeldKeys(op, c, exprs) {
    const slots = heldSlots(c);
    for (const [key, text] of Object.entries(exprs ?? {})) {
        // a polygon whose sides follow a parameter is the kernel's polygon: its angle a number
        if (typeof text === "string" && key === "shape.angle" && (isLivePolygon(c) || isText(exprs.sides))) fail(`${op}: ${nameText(c.name)} angle takes a number while its sides follow a parameter`);
        if (isText(text) && key === "sides" && isText(get(c.exprs, "shape.angle")) && exprs["shape.angle"] !== null) fail(`${op}: ${nameText(c.name)} sides take a number while its angle follows a parameter`);
        if (typeof text !== "string" || key === "sides" || Object.hasOwn(slots, key)) continue;
        if (!key.startsWith("shape.")) continue;
        const why = c.kind === "nurbs" && c.shape?.closed ? ": a closed spline cannot follow a parameter"
            : c.kind === "polycurve" ? ": a polycurve cannot follow a parameter" : "";
        fail(`${op}: ${nameText(c.name)} ${fieldLabel(key)} takes a number${why}`);
    }
}

/// A command that changes which fields of sketch `s`'s curves are held (`heldFields`; the model's
/// heads as they were against `curves`, the draft's at their values) is refused where the new
/// holds fight the sketch: a hold the session refuses ("Circle 1 cx: <the kernel's words>"),
/// or a record the session applied before and refuses now ("Circle 1 r: over-constrained: it
/// fights Sketch 1 › radius 3"). `sketch` the sketch with its records, `features` its live ones.
function heldRefusal(d, s, sketch, curves, features) {
    const was = (c) => { const e = d.model.node(headId(c.id))?.meta?.forge?.exprs; return isMap(e) ? e : undefined; };
    const keys = (c, e) => heldFields({ ...c, exprs: e }).map((h) => `${h.key}=${h.text}`).sort().join("|");
    const changed = curves.filter((c) => keys(c, c.exprs) !== keys(c, was(c)));
    if (!changed.length) return;
    const fields = (c) => {
        const before = new Set(heldFields({ ...c, exprs: was(c) }).map((h) => `${h.key}=${h.text}`));
        const now = heldFields(c).filter((h) => !before.has(`${h.key}=${h.text}`));
        return `${nameText(c.name)} ${(now.length ? now : heldFields(c)).map((h) => fieldLabel(h.key)).join(", ")}`;
    };
    let m0, m1;
    try {
        m0 = buildModel(d.kernel, sketch, curves.map((c) => ({ ...c, exprs: was(c) })), { features });
    } catch {
        m0 = null;   // the sketch did not build before: nothing to compare
    }
    try {
        try {
            m1 = buildModel(d.kernel, sketch, curves, { features });
        } catch (e) {
            fail(typeof e === "string" ? e : `${fields(changed[0])}: ${messageOf(e)}`);
        }
        if (!m0) return;
        const now = new Set(m1.applied.filter((id) => m1.kernelOf.has(id)));
        const lost = m0.applied.filter((id) => m0.kernelOf.has(id) && !now.has(id));
        if (!lost.length) return;
        const k = (sketch.constraints ?? []).find((x) => x.id === lost[0]);
        fail(`${fields(changed[0])}: over-constrained: it fights ${k ? dimLabel(readItem(d, s, { raw: true }), k) : `constraint ${lost[0]}`}`);
    } finally {
        if (m0) freeModel(d.kernel, m0);
        if (m1) freeModel(d.kernel, m1);
    }
}

/// `curves` (raw page fields) with their held fields at `params` (`followHeld`, on copies).
function heldCurves(d, curves, params = undefined) {
    return curves.map((c) => {
        if (!heldFields(c).length) return c;
        const x = { ...c };
        followHeld(d, x, params);
        return x;
    });
}

/// `curves` for a session with live `features`: each live polygon's shape at its feature's
/// evaluated `sides`, so the session's readings and the polygon's spots agree.
function sidedCurves(curves, features) {
    const sides = new Map(features.filter((f) => f.kind === "polygon").map((f) => [f.curve, f.sides]));
    return sides.size ? curves.map((c) => (sides.has(c.id) && c.shape.sides !== sides.get(c.id) ? { ...c, shape: { ...c.shape, sides: sides.get(c.id) } } : c)) : curves;
}

/// A live sketch pattern's copy, as page fields: a curve's (its source's kind, its shape the
/// session's last) with the numbers `pattern`, `index` and `source`.
const isCopyFields = (c) => isMap(c) && typeof c.pattern === "number" && isCurveKind(c.kind);

/// What copy `c` (page fields) of a live sketch pattern reads (Decision 2): the sketch node's
/// copy of its source by place name, `<source entity>#<index>` -- `curve.from_sketch` over
/// `<source>:curve#<k>` for a line, an arc (reversed as `switchOf` says), a circle, an open
/// NURBS; `curve.from_sketch_chain` over `<source>:side:<i>#<k>` for a rectangle, a polygon, a
/// polyline (a rectangle turned is a closed polyline over the rectangle's sides). The names
/// are the source's entity names, which the copy's own kind and shape give again
/// (`curveEntities` keyed by the source). Undefined where it reads nothing.
function copySwitch(d, c) {
    const s = typeof c.plane === "number" && isSketch(d.item(c.plane)) ? c.plane : undefined;
    const src = idOf(c.source), k = c.index;
    if (s === undefined || !isMap(c.shape) || src === undefined || !(Number.isInteger(k) && k >= 1)) return undefined;
    const chain = ["rect", "polygon", "polyline"].includes(c.kind);
    if (!chain && (!["line", "arc", "circle", "nurbs"].includes(c.kind) || (c.kind === "nurbs" && c.shape.closed))) return undefined;
    let got;
    try {
        got = curveEntities(d.kernel, { kind: c.kind, shape: c.shape, id: src });
    } catch {
        return undefined;
    }
    const sketch = headId(s);
    if (chain) {
        const entities = (got.chain ?? got.entities.filter((e) => e.line && /:side:\d+$/.test(e.id)).map((e) => e.id)).map((id) => `${id}#${k}`);
        return { sketch, kind: "curve.from_sketch_chain", entities, closed: c.kind !== "polyline" || c.shape.closed === true };
    }
    return got.reversed ? { sketch, kind: "curve.from_sketch", entity: `${src}:curve#${k}`, reversed: true } : { sketch, kind: "curve.from_sketch", entity: `${src}:curve#${k}` };
}

/// A live sketch pattern's copy (`pattern_copy`): its head the switched node `copySwitch`
/// gives, `meta.forge` `{ kind: "pattern_copy", curve: <its curve kind>, shape (whole), plane?
/// (where its sketch does not give it), pattern, index, source, ... }`. Read back, its page
/// kind is its curve kind. One that reads nothing is a stand-in.
const patternCopyClass = {
    read(d, n, head) {
        const mf = head.meta?.forge ?? {};
        const out = { id: n, name: head.name, kind: mf.curve, plane: Object.hasOwn(mf, "plane") ? clone(mf.plane) : planeOfFrame(head.sketch ?? head.frame ?? "xy"), shape: clone(mf.shape ?? {}) };
        for (const [k, v] of Object.entries(mf)) if (!["kind", "curve", "plane", "shape"].includes(k)) out[k] = clone(v);
        out.hidden = head.hidden === true;
        return out;
    },
    write(d, n, c) {
        const sw = copySwitch(d, c);
        if (!sw) return [standIn(n, c, "curve", `${headId(n)}: copy ${nameText(c.index)} of curve #${nameText(c.source)} reads no sketch`)];
        const { kind, ...fields } = sw;
        const head = { ...headOf(n, kind, c), ...fields };
        const mf = { kind: "pattern_copy", curve: c.kind };
        if (c.plane !== undefined && !same(planeOfFrame(sw.sketch), c.plane)) mf.plane = clone(c.plane);
        mf.shape = Object.fromEntries(Object.entries(c.shape).filter(([, v]) => v !== undefined).map(([k, v]) => [k, clone(v)]));
        for (const [k, v] of Object.entries(c)) if (v !== undefined && ![...OWN, "kind", "plane", "shape"].includes(k)) mf[k] = clone(v);
        head.meta = { forge: mf };
        return [head];
    },
};

const curveClass = {
    read(d, n, head) {
        const mf = head.meta?.forge ?? {};
        if (mf.kind === "pattern_copy") return patternCopyClass.read(d, n, head);
        const kind = typeof mf.kind === "string" ? mf.kind : PAGE_CURVE_KINDS[head.kind];
        const shape = {};
        for (const k of SHAPE_KEYS[kind] ?? []) {
            if (head[k] === undefined) continue;
            shape[k] = k === "pieces" && Array.isArray(head[k]) ? head[k].map(pieceFromNode) : clone(head[k]);
        }
        Object.assign(shape, clone(mf.shape ?? {}));
        // a switched head (`switchOf`) has no frame: its plane is its sketch, its shape all in the meta
        const out = { id: n, name: head.name, kind, plane: Object.hasOwn(mf, "plane") ? clone(mf.plane) : planeOfFrame(head.frame ?? head.sketch ?? "xy"), shape };
        for (const [k, v] of Object.entries(mf)) if (!["kind", "plane", "shape"].includes(k)) out[k] = clone(v);
        out.hidden = head.hidden === true;
        return out;
    },
    write(d, n, c, pending) {
        if (isCopyFields(c)) return patternCopyClass.write(d, n, c);
        const kind = c.kind;
        if (!isCurveKind(kind)) return [standIn(n, c, "curve", `${headId(n)}: no item kind \`${kind}\``)];
        const head = headOf(n, CURVE_KINDS[kind], c);
        const shape = isMap(c.shape) ? c.shape : {};
        const mfShape = {};
        for (const [k, v] of Object.entries(shape)) {
            if (v === undefined) continue;
            if (SHAPE_KEYS[kind].includes(k)) head[k] = k === "pieces" && Array.isArray(v) ? v.map(pieceToNode) : clone(v);
            else mfShape[k] = clone(v);
        }
        head.frame = frameFor(d, c.plane, pending);
        const mf = { kind };
        if (c.plane !== undefined && !same(planeOfFrame(head.frame), c.plane)) mf.plane = clone(c.plane);
        if (Object.keys(mfShape).length) mf.shape = mfShape;
        for (const [k, v] of Object.entries(c)) if (v !== undefined && ![...OWN, "kind", "plane", "shape"].includes(k)) mf[k] = clone(v);
        head.meta = { forge: mf };
        const sw = switchOf(d, n, c);
        if (!sw) return [head];
        // read off the sketch's solved node: the whole shape in the meta, no frame of its own
        const { kind: swKind, ...fields } = sw;
        const out = { ...headOf(n, swKind, c), ...fields };
        const whole = Object.fromEntries(Object.entries(shape).filter(([, v]) => v !== undefined).map(([k, v]) => [k, clone(v)]));
        const { shape: _, ...rest } = mf;
        out.meta = { forge: { kind: rest.kind, ...(Object.hasOwn(rest, "plane") ? { plane: rest.plane } : {}), shape: whole, ...Object.fromEntries(Object.entries(rest).filter(([k]) => k !== "kind" && k !== "plane")) } };
        return [out];
    },
};

/// The plane parameters a sketch frame node holds, as the page's fields.
function frameParams(f) {
    if (!f) return {};
    switch (f.kind) {
        case "frame.offset": {
            const base = Object.hasOwn(ORIGIN_PLANES, f.base ?? "xy") ? ORIGIN_PLANES[f.base ?? "xy"] : undefined;
            return base === undefined ? {} : { base, offset: f.offset ?? 0 };
        }
        case "frame.tilted": return { hinge: itemOfId(f.hinge), tilt: f.tilt };
        case "frame.on_path": return { path: itemOfId(f.path) };
        default: return {};
    }
}

/// The page's own copy of a face's reference: `faceRefs[k]` where the command gave it.
const givenRef = (c, k) => (Array.isArray(c.faceRefs) && isMap(c.faceRefs[k]) ? clone(c.faceRefs[k]) : undefined);

/// A sketch's frame node `i<n>_frame` (forge.js `planeInfo`) and the `i<n>_mid<k>` faces a
/// midplane stands between: Top where what it stands on is gone, as the page falls back.
function sketchFrame(d, n, c, pending) {
    const id = helperId(n, "frame");
    const fallback = () => [{ id, kind: "frame.offset", base: "xy", offset: 0 }];
    const curve = (v) => {
        const i = idOf(v);
        return i !== undefined && curveItem(d.item(i)) ? headId(i) : undefined;
    };
    switch (typeof c.mode === "string" ? c.mode : "") {
        case "offset": {
            const o = num(c.offset);
            return Object.hasOwn(ORIGIN_FRAMES, c.base) && o !== undefined ? [{ id, kind: "frame.offset", base: ORIGIN_FRAMES[c.base], offset: o }] : fallback();
        }
        case "angle": {
            const h = curve(c.hinge), t = num(c.tilt);
            return h !== undefined && t !== undefined ? [{ id, kind: "frame.tilted", hinge: h, tilt: t }] : fallback();
        }
        case "path": {
            const p = curve(c.path);
            return p !== undefined ? [{ id, kind: "frame.on_path", path: p }] : fallback();
        }
        case "face": {
            const b = idOf(get(c.face, "body"));
            if (b === undefined || !isBody(d.item(b))) return fallback();
            const k = idOf(get(c.face, "index"));
            const ref = givenRef(c, 0) ?? (k !== undefined ? d.faceRef(b, k) : fail(`${id}: a pick has no reference`));
            return [{ id, kind: "frame.on_face", solid: bodyNode(d.model, b), face: ref }];
        }
        case "mid": {
            if (!Array.isArray(c.mid) || c.mid.length !== 2) return fallback();
            const out = [], frames = [];
            for (let k = 0; k < 2; k++) {
                const r = c.mid[k];
                let fr;
                if (isMap(r)) {
                    const b = idOf(get(r, "body"));
                    if (b !== undefined && isBody(d.item(b))) {
                        const i = idOf(get(r, "index"));
                        const ref = givenRef(c, k) ?? (i !== undefined ? d.faceRef(b, i) : fail(`${helperId(n, `mid${k}`)}: a pick has no reference`));
                        fr = helperId(n, `mid${k}`);
                        out.push({ id: fr, kind: "frame.on_face", solid: bodyNode(d.model, b), face: ref });
                    }
                } else if (idOf(r) !== n) {
                    const key = planeKey(r);
                    fr = key ? frameFor(d, r, pending) : undefined;
                    if (fr === "xy" && !(key?.origin)) fr = undefined;   // a plane that is gone
                }
                if (fr === undefined) return fallback();
                frames.push(fr);
            }
            return [...out, { id, kind: "frame.mid", a: frames[0], b: frames[1] }];
        }
        case "points": {
            if (!Array.isArray(c.points)) return fallback();
            const curves = [], ends = [];
            for (const p of c.points) {
                const ci = idOf(get(p, "curve")), e = num(get(p, "end"));
                const it = ci === undefined ? undefined : d.item(ci);
                if (!curveItem(it) || (e !== 0 && e !== 1) || same(readItem(d, ci).plane, n)) return fallback();
                curves.push(headId(ci));
                ends.push(e);
            }
            return [{ id, kind: "frame.through_ends", curves, ends }];
        }
        default: return fallback();
    }
}

const SKETCH_NODE_HELD = ["constraints", "faceRefs"];
/// The sketch node fields the forge's session of the sketch gives (`writeSketchNodes`).
const SKETCH_NODE_LISTS = ["entities", "constraints", "features"];

const sketchClass = {
    read(d, n, head) {
        const mf = head.meta?.forge ?? {};
        const frame = d.node(typeof head.frame === "string" ? head.frame : "");
        const out = { id: n, name: head.name, kind: "sketch", ...frameParams(frame) };
        for (const [k, v] of Object.entries(mf)) if (k !== "kind") out[k] = clone(v);
        if (head.forge_constraints !== undefined) out.constraints = clone(head.forge_constraints);
        out.hidden = head.hidden === true;
        return out;
    },
    write(d, n, c, pending) {
        checkRecordExprs(d, d.op ?? "edit", n, c);
        const frames = sketchFrame(d, n, c, pending);
        applyExprs(d, frames, c);
        const held = frameParams(frames[frames.length - 1]);
        const head = headOf(n, "sketch", c);
        head.frame = helperId(n, "frame");
        if (c.constraints !== undefined) head.forge_constraints = clone(c.constraints);
        const mf = { kind: "sketch" };
        for (const [k, v] of Object.entries(c)) {
            if (v === undefined || [...OWN, "kind", ...SKETCH_NODE_HELD].includes(k)) continue;
            if (Object.hasOwn(held, k) && same(held[k], v)) continue;
            mf[k] = clone(v);
        }
        head.meta = { forge: mf };
        // the node's lists are `writeSketchNodes`' to write: kept as they are here
        const cur = d.node(head.id);
        for (const k of SKETCH_NODE_LISTS) if (cur?.[k] !== undefined) head[k] = clone(cur[k]);
        return [...frames, head];
    },
};

/// A held item placed on the page: a head of its own over the held node.
const heldClass = {
    read(d, n, head) {
        const mf = head.meta?.forge ?? {};
        const out = { id: n, name: head.name };
        for (const [k, v] of Object.entries(mf)) out[k] = clone(v);
        out.hidden = head.hidden === true;
        return out;
    },
    write(d, n, c) {
        const profile = c.kind === "held_profile";
        const head = headOf(n, profile ? "profile.translate" : "solid.transform", c);
        if (profile) Object.assign(head, { profile: c.node, by: [0, 0] });
        else head.solid = c.node;
        const mf = {};
        for (const [k, v] of Object.entries(c)) if (v !== undefined && !OWN.includes(k)) mf[k] = clone(v);
        head.meta = { forge: mf };
        return [head];
    },
};

// ---------------------------------------------------------------------------------
// Bodies.

/// Degrees -> radians, as the page's `transform.angle` is read back off a node's degrees.
const toRadians = (d) => d * Math.PI / 180;

const bits = new DataView(new ArrayBuffer(8));
/// The double one ulp from `v`, up or down.
function nextToward(v, up) {
    if (v === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
    bits.setFloat64(0, v);
    const b = bits.getBigUint64(0);
    bits.setBigUint64(0, (v > 0) === up ? b + 1n : b - 1n);
    return bits.getFloat64(0);
}

/// The degrees a node holds for the page's `rad` radians: the double nearest
/// `rad * 180 / PI` whose `toRadians` is `rad` bit for bit (a few ulps either side), so the
/// page reads its own angle back; the nearest itself when none is.
function degreesFor(rad) {
    const d0 = rad * (180 / Math.PI);
    if (!Number.isFinite(d0) || toRadians(d0) === rad) return d0;
    let up = d0, down = d0;
    for (let k = 0; k < 16; k++) {
        up = nextToward(up, true);
        if (toRadians(up) === rad) return up;
        down = nextToward(down, false);
        if (toRadians(down) === rad) return down;
    }
    return d0;
}

/// `len` finite numbers, else undefined.
function nums(l, len) {
    return Array.isArray(l) && l.length === len && l.every((x) => num(x) !== undefined) ? l.slice() : undefined;
}

const still = () => ({ tx: 0, ty: 0, angle: 0, scale: 1 });
const noPlace = () => ({ offset: [0, 0, 0], turn: [0, 0, 0] });

/// The bodies drawn from profiles (their move is their profile's, a revolution's excepted).
const DRAWN = ["surface", "extrusion", "solid", "revolution", "sweep", "loft"];

/// Whether a body builds a sheet (the 0.14 layer's `bodyIsSheet`).
function bodyIsSheet(c) {
    switch (c.kind) {
        case "surface": case "extrusion": case "trim": case "face": return true;
        case "held": return Boolean(c.sheet);
        case "revolution": return c.sheet !== false;
        case "loft": case "sweep": return Boolean(c.sheet);
        default: return false;
    }
}

/// A body's transform as numbers (absent ones the identity's).
function moveOf(c) {
    const t = get(c, "transform");
    return { tx: num(get(t, "tx")) ?? 0, ty: num(get(t, "ty")) ?? 0, angle: num(get(t, "angle")) ?? 0, scale: num(get(t, "scale")) ?? 1 };
}

/// A body's place, when it is three and three numbers.
function placeOfBody(c) {
    const p = get(c, "place");
    const offset = nums(get(p, "offset"), 3), turn = nums(get(p, "turn"), 3);
    return offset && turn ? { offset, turn } : undefined;
}

/// The page's `isPlaced`: a place whose offset or turn is not 0.
function isPlaced(c) {
    const p = placeOfBody(c);
    return p !== undefined && [...p.offset, ...p.turn].some((v) => v !== 0);
}

/// Whether a body moves in its plane after its verb (`_moved`): a made body, or a
/// revolution (its axis stays in sketch coordinates), whose tx, ty or angle is not 0. A
/// drawn body's other moves are its profile's (`profile.from_curves`), as the page moves
/// the profile and not what it is swept along or lofted to.
function movesAfter(c) {
    if (!(isMadeKind(c.kind) || c.kind === "revolution")) return false;
    const t = moveOf(c);
    return t.tx !== 0 || t.ty !== 0 || t.angle !== 0;
}

/// A body item that cannot be written: its stand-in's `why`.
class Refuse extends Error {}
const refuse = (why) => { throw new Refuse(why); };

/// The quick solids' kinds, their dims' count and their node's fields.
const QUICK = {
    box: [3, (d) => ({ kind: "solid.cuboid", x: d[0], y: d[1], z: d[2], anchor: "base" })],
    cylinder: [2, (d) => ({ kind: "solid.cylinder", r: d[0], h: d[1] })],
    cone: [2, (d) => ({ kind: "solid.cone", r: d[0], h: d[1] })],
    pyramid: [3, (d) => ({ kind: "solid.pyramid", sides: d[0], r: d[1], h: d[2] })],
    sphere: [1, (d) => ({ kind: "solid.sphere", r: d[0] })],
    torus: [2, (d) => ({ kind: "solid.torus", major: d[0], minor: d[1] })],
};

/// The pivot a new body over curves takes: the centre of their profiles' exact bounds
/// (`profile_bounds`), refused as the page refused a curve that is not there.
function pivotOver(kernel, curves) {
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const c of curves) {
        const b = withProfile(kernel, () => curveProfile(kernel, c), (h) => call(kernel, "cadaclysm_blacksmith_profile_bounds", h));
        lo = [Math.min(lo[0], b[0]), Math.min(lo[1], b[1])];
        hi = [Math.max(hi[0], b[2]), Math.max(hi[1], b[3])];
    }
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2].map((v) => (Number.isFinite(v) ? v : null));
}

/// The loops a profile field holds, as lists of ids.
const loopsOf = (v) => (Array.isArray(v) ? v.map(idsOf) : undefined);

/// The `profile.from_curves` node `id` over `holder`'s loops (or a version-1 source's
/// curves, written as `<id>_c<k>` curve nodes on `frame`, pushed to `pre`), with its pivot
/// and scale -- and its move and turn when `moves` (a drawn body's own, a loft section's).
function profileNode(d, id, holder, frame, open, moves, pre) {
    const nd = { id, kind: "profile.from_curves" };
    const loops = get(holder, "loops"), src = get(holder, "source");
    if (Array.isArray(loops)) {
        const curves = [], per = [];
        for (const l of loops) {
            if (!Array.isArray(l)) refuse(`${id}: a loop is not a list`);
            for (const k of l) {
                const i = idOf(k);
                if (i === undefined || !curveItem(d.item(i)) || classOf(d.item(i).kind) !== "curve") refuse(`${id}: curve #${i ?? "?"} is gone`);
                curves.push(headId(i));
            }
            per.push(l.length);
        }
        nd.curves = curves;
        nd.per_loop = per;
    } else if (isMap(src)) {
        const cs = get(src, "curves");
        if (!Array.isArray(cs)) refuse(`${id}: a source without curves`);
        nd.curves = cs.map((c, k) => {
            const kind = get(c, "kind");
            if (!isCurveKind(kind)) refuse(`${id}: no curve kind \`${kind}\``);
            const cid = `${id}_c${k}`;
            const out = { id: cid, kind: CURVE_KINDS[kind] };
            const shape = get(c, "shape");
            for (const key of SHAPE_KEYS[kind]) if (get(shape, key) !== undefined) out[key] = key === "pieces" && Array.isArray(shape[key]) ? shape[key].map(pieceToNode) : clone(shape[key]);
            out.frame = frame;
            pre.push(out);
            return cid;
        });
        const per = get(src, "perLoop");
        if (Array.isArray(per)) nd.per_loop = clone(per);
    } else refuse(`${id}: no loops and no source`);
    const p = nums(get(holder, "pivot"), 2);
    if (p) nd.pivot = p;
    const t = moveOf(holder);
    if (moves && (t.tx !== 0 || t.ty !== 0)) nd.move = [t.tx, t.ty];
    if (moves && t.angle !== 0) nd.turn = degreesFor(t.angle);
    if (t.scale !== 1) nd.scale = t.scale;
    if (open) nd.open = true;
    return nd;
}

// ---------------------------------------------------------------------------------
// The body verbs: bodies made of other bodies (see the header's Picks).

/// The body verbs' item kinds.
const VERBS = ["join", "cut", "intersect", "shell", "thicken", "trim", "prism", "press", "refillet", "rechamfer", "remove", "fillet", "face", "split", "instance", "pattern_feature", "mirror", "annotate"];

/// The normal of each origin plane's frame, as the kernel's `xy` / `xz` / `yz` have it.
const ORIGIN_NORMALS = { xy: [0, 0, 1], xz: [0, -1, 0], yz: [1, 0, 0] };

/// The page's own face reference (a shell's `openRefs` entry, a face item's `ref`): eight
/// finite numbers, the kind not negative; else undefined.
function pageRef(l) {
    if (!Array.isArray(l) || l.length !== 8 || !l.every((x) => num(x) !== undefined)) return undefined;
    return l[0] >= 0 ? l.slice() : undefined;
}

/// A geometric question a write asks of the evaluated document: a node that has not been
/// built makes the item a stand-in in those words; any other refusal (an index the solid
/// does not have) refuses the command, as the 0.14 layer did.
function asked(base, f) {
    try {
        return f();
    } catch (e) {
        if (!(e instanceof Refuse) && /has not been built/.test(e.message)) refuse(`${base}: ${e.message}`);
        throw e;
    }
}

/// Item `n`'s fields before this write, undefined for a new item.
function priorFields(d, n) {
    if (!d.node(headId(n))) return undefined;
    try {
        return readItem(d, n);
    } catch {
        return undefined;
    }
}

/// The references an index pick resolves to (see the header's Picks): the item's own
/// (`c[refsKey]`) where what the pick is made of (`sig`) did not change, or the command gave
/// new ones; else each index of `indices` resolved by `one(index, k)`.
function picked(d, n, c, indices, refsKey, sig, one) {
    const base = headId(n);
    const ids = Array.isArray(indices) ? indices.map(idOf) : undefined;
    if (!ids || ids.includes(undefined)) refuse(`${base}: a pick is not a list of indices`);
    const given = get(c, refsKey);
    if (Array.isArray(given)) {
        const prev = priorFields(d, n);
        if (!prev || sig.every((k) => same(get(prev, k), get(c, k))) || !same(get(prev, refsKey), given)) return clone(given);
    }
    // Resolved afresh: the item's fields (writeItem's copy) take them, so its head's meta
    // keeps none of the old ones.
    const refs = ids.map((k, i) => asked(base, () => one(k, i)));
    if (given !== undefined) c[refsKey] = clone(refs);
    return refs;
}

/// The node a body part of item `base` reads: an item's head (a held item's own node while
/// it has none); refused where it is not a body.
function bodyPart(d, base, p) {
    if (isMap(p)) refuse(`${base}: a version-1 part is not on nodes`);
    const i = idOf(p);
    if (i === undefined) refuse(`${base}: no body`);
    const it = d.item(i);
    if (!isBody(it)) refuse(`${base}: body #${i} is gone`);
    return it.of !== undefined && !d.has(headId(i)) ? it.node : headId(i);
}

/// Face `k` of body item `src` as a reference; where the page kept its own reference to it
/// (`page`), the face that reference finds on the body as its verb made it (before its
/// flush and its moves) -- the 0.14 layer's rule.
function faceOfPart(d, src, k, page) {
    const forge = pageRef(page);
    let at = k;
    if (forge) {
        const unmoved = [helperId(src, "flush"), helperId(src, "inner")].find((id) => d.has(id)) ?? bodyNode(d.model, src) ?? headId(src);
        at = d.findFace(unmoved, forge, k <= 0x7fffffff ? k : -1);
        if (at < 0) fail(`the face (${k + 1} when it was picked) is no longer on the solid`);
    }
    return d.faceRef(src, at);
}

/// Whether the kernel's `kind` takes a parameter `name` (`document_kinds`, read once per kernel).
const kindParams = new WeakMap();
export function kernelTakes(kernel, kind, name) {
    let byKind = kindParams.get(kernel);
    if (!byKind) {
        byKind = new Map(JSON.parse(kernel.cadaclysm_blacksmith_document_kinds()).map((k) => [k.name, new Set(k.params.map((p) => p.name))]));
        kindParams.set(kernel, byKind);
    }
    return byKind.get(kind)?.has(name) ?? false;
}

/// A frame field's normal: an origin plane's, else its frame node's as the document last
/// evaluated it (a sketch `i<s>`: its `i<s>_frame`). A literal: see the header's Picks.
function frameNormal(d, base, frame) {
    if (frame === undefined) return ORIGIN_NORMALS.xy.slice();
    if (Object.hasOwn(ORIGIN_NORMALS, frame)) return ORIGIN_NORMALS[frame].slice();
    const s = itemOfId(frame);
    const id = s !== undefined ? helperId(s, "frame") : frame;
    const v = asked(base, () => d.frameValue(id));
    return nums(v, 12)?.slice(9, 12) ?? refuse(`${base}: \`${id}\` is not a frame`);
}

/// What reads a page plane resolves to (`frameFor`), or undefined where it is gone.
function planeFrame(d, plane, pending) {
    const k = planeKey(plane);
    if (!k) return undefined;
    if (k.origin) return ORIGIN_FRAMES[k.origin];
    if (k.sketch !== undefined) return isSketch(d.item(k.sketch)) ? headId(k.sketch) : undefined;
    return isBody(d.item(k.face.body)) ? frameFor(d, plane, pending) : undefined;
}

// ---------------------------------------------------------------------------------
// Patterns and mirrors: placements (see the header's Patterns).

/// The page fields a pattern's placements are made of (a command's, an item's).
const PLACEMENT_KEYS = ["type", "axis", "count", "angle", "symmetric", "d1", "count1", "spacing1", "d2", "count2", "spacing2", "path", "spacing", "orient", "skip", "across"];

/// The world axes a circular pattern turns about, as the origin frames whose z they are; Y
/// has none (`xz`'s z is -Y), so it is a `frame.at` helper as a picked axis is.
const AXIS_FRAMES = { x: "yz", z: "xy" };
const DIRECTIONS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/// A direction field: "x" / "y" / "z", or two or three numbers (a third 0 when two).
function directionOf(v) {
    if (typeof v === "string" && Object.hasOwn(DIRECTIONS, v)) return DIRECTIONS[v].slice();
    if (Array.isArray(v) && v.length === 2) v = [...v, 0];
    return nums(v, 3);
}

/// Whether a page plane (`top`, a sketch, `face:<b>:<k>`) names a plane that is there.
function planeThere(d, plane) {
    const k = planeKey(plane);
    if (!k) return false;
    if (k.origin) return true;
    if (k.sketch !== undefined) return isSketch(d.item(k.sketch));
    return isBody(d.item(k.face.body));
}

/// A pattern's placements as nodes (`c.type`): its helpers -- `i<n>_axis` (`frame.at`, an axis
/// as numbers), `i<n>_path` (`curve.as_nurbs` of a path curve) -- then `i<n>_at`
/// `placements.<type>`. A field left out (or null) is the kind's default. Refused in the
/// command's words (`what`: "pattern", ...) where the fields cannot make them: the page
/// asked for something that is not a pattern, not an item that cannot be built.
function placementNodes(d, n, c, what, pending) {
    const out = [];
    const nd = { id: helperId(n, "at") };
    const has = (k) => c[k] !== undefined && c[k] !== null;
    const whole = (k, min) => {
        const v = num(c[k]);
        if (v === undefined || !Number.isInteger(v) || v < min) fail(`${what}: \`${k}\` must be a whole number, ${min} or more`);
        return v;
    };
    const tail = () => {
        if (has("symmetric")) nd.symmetric = c.symmetric === true;
        if (has("skip")) {
            const skip = Array.isArray(c.skip) ? c.skip.map(idOf) : undefined;
            if (!skip || skip.includes(undefined)) fail(`${what}: \`skip\` is not a list of indices`);
            if (skip.includes(0)) fail(`${what}: the original (instance 0) cannot be skipped`);
            if (skip.length) nd.skip = skip;
        }
    };
    switch (c.type) {
        case "circular": {
            nd.kind = "placements.circular";
            const axis = has("axis") ? c.axis : "z";
            if (typeof axis === "string" && Object.hasOwn(AXIS_FRAMES, axis)) nd.axis = AXIS_FRAMES[axis];
            else {
                const [origin, dir] = axis === "y" ? [[0, 0, 0], [0, 1, 0]] : [nums(get(axis, "origin"), 3), nums(get(axis, "dir"), 3)];
                if (!origin || !dir || !(Math.hypot(...dir) > 0)) fail(`${what}: the axis is not x, y, z or a point and a direction`);
                out.push({ id: helperId(n, "axis"), kind: "frame.at", origin, normal: dir });
                nd.axis = helperId(n, "axis");
            }
            nd.count = whole("count", 2);
            if (has("angle")) {
                const a = num(c.angle);
                if (a === undefined || !(a > 0) || a > 360) fail(`${what}: the angle must be more than 0 and at most 360`);
                nd.angle = a;
            }
            tail();
            break;
        }
        case "rectangular": {
            nd.kind = "placements.rectangular";
            const d1 = directionOf(c.d1) ?? fail(`${what}: \`d1\` is not a direction`);
            if (!(Math.hypot(...d1) > 0)) fail(`${what}: a zero direction (\`d1\`)`);
            nd.direction1 = d1;
            nd.count1 = whole("count1", 1);
            nd.spacing1 = num(c.spacing1) ?? fail(`${what}: \`spacing1\` is not a number`);
            if (has("d2")) {
                const d2 = directionOf(c.d2) ?? fail(`${what}: \`d2\` is not a direction`);
                if (!(Math.hypot(...d2) > 0)) fail(`${what}: a zero direction (\`d2\`)`);
                nd.direction2 = d2;
            }
            if (has("count2")) nd.count2 = whole("count2", 1);
            if (has("spacing2")) nd.spacing2 = num(c.spacing2) ?? fail(`${what}: \`spacing2\` is not a number`);
            if (nd.count1 * (nd.count2 ?? 1) < 2) fail(`${what}: \`count\` must be a whole number, 2 or more`);
            tail();
            break;
        }
        case "along": {
            nd.kind = "placements.along";
            const p = idOf(c.path), it = p === undefined ? undefined : d.item(p);
            if (!curveItem(it) || classOf(it.kind) !== "curve") fail(`${what}: the path is not a curve`);
            out.push({ id: helperId(n, "path"), kind: "curve.as_nurbs", curve: headId(p) });
            nd.path = helperId(n, "path");
            nd.count = whole("count", 2);
            if (has("spacing")) nd.spacing = num(c.spacing) ?? fail(`${what}: \`spacing\` is not a number`);
            if (has("orient")) {
                if (c.orient !== "fixed" && c.orient !== "path") fail(`${what}: \`orient\` is not fixed or path`);
                nd.orient = c.orient;
            }
            tail();
            break;
        }
        case "mirror":
            nd.kind = "placements.mirror";
            if (!planeThere(d, c.across)) fail(`${what}: no plane`);
            nd.plane = planeFrame(d, c.across, pending);
            break;
        default:
            fail(`${what}: \`type\` is not circular, rectangular, along or mirror`);
    }
    out.push(nd);
    return out;
}

/// The page fields a pattern's placement nodes give back (`get`: its nodes by id).
function placementsHeld(get, n) {
    const at = get(helperId(n, "at"));
    const out = {};
    if (!at) return out;
    const put = (k, v) => { if (v !== undefined) out[k] = clone(v); };
    const tail = () => { put("symmetric", at.symmetric); put("skip", at.skip); };
    switch (at.kind) {
        case "placements.circular": {
            out.type = "circular";
            const axis = at.axis ?? "xy";
            if (axis === "xy") out.axis = "z";
            else if (axis === "yz") out.axis = "x";
            else {
                const f = get(axis);
                if (f?.kind === "frame.at") out.axis = same(f.origin, [0, 0, 0]) && same(f.normal, [0, 1, 0]) ? "y" : { origin: clone(f.origin), dir: clone(f.normal) };
            }
            put("count", at.count);
            put("angle", at.angle);
            tail();
            break;
        }
        case "placements.rectangular":
            out.type = "rectangular";
            put("d1", at.direction1);
            put("count1", at.count1);
            put("spacing1", at.spacing1);
            put("d2", at.direction2);
            put("count2", at.count2);
            put("spacing2", at.spacing2);
            tail();
            break;
        case "placements.along":
            out.type = "along";
            put("path", itemOfId(get(at.path)?.curve));
            put("count", at.count);
            put("spacing", at.spacing);
            put("orient", at.orient);
            tail();
            break;
        case "placements.mirror":
            out.type = "mirror";
            put("across", planeOfFrame(at.plane));
            break;
    }
    return out;
}

/// The mirror's snap (`solid.mirror_join`) and how near the plane a body's bounds must come
/// for a mirror join to be one body (`touchesPlane`), in mm.
const MIRROR_SNAP = 0.01;

/// Whether a box (`bounds64`'s six numbers) touches the plane through `origin` square to
/// `normal`: every corner on one side of it (within `tol`), the nearest within `tol`. A
/// mirror join's choice: `solid.mirror_join` when it does, else a mirror and a join.
export function touchesPlane(bounds, origin, normal, tol = MIRROR_SNAP) {
    const len = Math.hypot(...normal);
    if (!(len > 0) || !Array.isArray(bounds) || bounds.length !== 6) return false;
    const ds = [];
    for (const x of [bounds[0], bounds[3]]) for (const y of [bounds[1], bounds[4]]) for (const z of [bounds[2], bounds[5]]) {
        ds.push(((x - origin[0]) * normal[0] + (y - origin[1]) * normal[1] + (z - origin[2]) * normal[2]) / len);
    }
    const side = ds.every((v) => v >= -tol) || ds.every((v) => v <= tol);
    return side && Math.min(...ds.map(Math.abs)) <= tol;
}

/// A page plane's origin and normal: an origin plane's own, else its frame node's twelve
/// numbers as the document last evaluated them.
function planeAt(d, base, plane) {
    const f = planeFrame(d, plane, []);
    if (f === undefined) fail(`${base}: no plane`);
    if (Object.hasOwn(ORIGIN_NORMALS, f)) return { origin: [0, 0, 0], normal: ORIGIN_NORMALS[f].slice() };
    const s = itemOfId(f);
    const id = s !== undefined ? helperId(s, "frame") : f;
    const v = nums(d.frameValue(id), 12) ?? fail(`${base}: \`${id}\` is not a frame`);
    return { origin: v.slice(0, 3), normal: v.slice(9, 12) };
}

/// A body pattern's group item (kind `pattern`): `i<n>_at` (and its helpers), the head `i<n>`
/// `solid.pattern { solids, placements, combine: "separate" }` -- a list of bodies, not a
/// body. Its instances are items of their own (`writeGroup`).
const patternClass = {
    read(d, n, head) {
        const mf = head.meta?.forge ?? {};
        const out = { id: n, name: head.name, kind: "pattern", ...patternHeld((id) => wasNode(d.node(id)), n, head) };
        for (const [k, v] of Object.entries(mf)) if (k !== "kind") out[k] = clone(v);
        out.hidden = head.hidden === true;
        return out;
    },
    write(d, n, c, pending) {
        const what = c.type === "mirror" ? "mirror" : "pattern";
        const sources = Array.isArray(c.sources) ? c.sources : [];
        let nodes;
        const mark = pending.length;
        try {
            const solids = sources.map((s) => bodyPart(d, headId(n), s));
            if (!solids.length) refuse(`${headId(n)}: nothing to ${what}`);
            nodes = placementNodes(d, n, c, what, pending);
            nodes.push({ ...headOf(n, "solid.pattern", c), solids, placements: helperId(n, "at"), combine: "separate" });
        } catch (e) {
            if (!(e instanceof Refuse)) throw e;
            pending.length = mark;
            return [standIn(n, c, "solid", e.message)];
        }
        applyExprs(d, nodes, c);
        const head = nodes[nodes.length - 1];
        const byId = new Map(nodes.map((x) => [x.id, x]));
        const held = patternHeld((id) => byId.get(id), n, head);
        const mf = { kind: "pattern" };
        for (const [k, v] of Object.entries(c)) if (v !== undefined && ![...OWN, "kind"].includes(k) && !same(held[k], v)) mf[k] = clone(v);
        head.meta = { forge: mf };
        return nodes;
    },
};

/// The page fields a pattern group's nodes give back.
function patternHeld(get, n, head) {
    const out = placementsHeld(get, n);
    const ids = Array.isArray(head.solids) ? head.solids.map(itemOfId) : undefined;
    if (ids && !ids.includes(undefined)) out.sources = ids;
    return out;
}

/// A pattern group `n` written as `c` asks, with its instances: one instance item per
/// (placement p >= 1, source s), in instance-major order, numbered from `c.instances` --
/// `solid.nth { list: "i<n>", index: p * S + s }`, named "<source> <p+1>" ("<source> mirror"
/// for a mirror). An instance already there keeps its own fields (a look, a move, a name),
/// renamed only when it is now another placement or source; the ones no longer made go, as a
/// delete takes them. The placements' count is the kernel's: `i<n>_at` read in a probe of
/// this command's ops. All in the command's one batch.
function writeGroup(d, n, c) {
    const what = c.type === "mirror" ? "mirror" : "pattern";
    const prior = priorFields(d, n);
    const ids = idsOf(c.instances);
    writeItem(d, n, c);
    const at = helperId(n, "at");
    if (!d.has(at) || d.node(headId(n))?.kind !== "solid.pattern") return;   // a stand-in: its instances wait
    const count = num(d.probeValue(at)?.count) ?? fail(`${what}: \`${at}\` is not placements`);
    const sources = idsOf(c.sources), S = sources.length;
    const want = (count - 1) * S;
    if (ids.length < want) fail(`${what}: fewer \`instances\` ids than instances`);
    const keep = ids.slice(0, want);
    if (!same(keep, ids)) writeItem(d, n, { ...c, instances: keep });
    let pos = d.index(headId(n)) + 1;
    keep.forEach((m, k) => {
        const p = Math.floor(k / S) + 1, s = k % S;
        const src = readItem(d, sources[s]);
        const index = p * S + s;
        const name = what === "mirror" ? `${nameText(src.name)} mirror` : `${nameText(src.name)} ${p + 1}`;
        const prev = d.item(m)?.kind === "instance" ? readItem(d, m) : undefined;
        let f;
        if (prev && prev.pattern === n) {
            f = { ...prev, index, source: src.id };
            if (prev.index !== index || prev.source !== src.id) f.name = name;
        } else {
            d.bump(m);
            f = { id: m, name, kind: "instance" };
            if (src.plane !== undefined) f.plane = clone(src.plane);
            Object.assign(f, { parts: [], pivot: pivotOf(src), transform: still() });
            madeTail(f, true);
            Object.assign(f, { pattern: n, index, source: src.id });
            if (src.look) f.look = clone(src.look);   // a copy keeps its source's appearance, as in Fusion
        }
        writeItem(d, m, f, pos);
        pos = d.index(headId(m)) + 1;
    });
    // The instances no longer made: the ids past the ones kept, and the old list's.
    const old = [...ids.slice(want), ...idsOf(prior?.instances)].filter((m) => !keep.includes(m));
    const doomed = [...new Set(old)].filter((m) => d.item(m)?.kind === "instance" && readItem(d, m).pattern === n);
    if (doomed.length) {
        const gone = [];
        for (const m of doomed) for (const id of d.nodesOf(m)) { d.remove(id); gone.push(id); }
        orphanReaders(d, gone);
    }
}

// ---------------------------------------------------------------------------------
// Live sketch patterns.

/// A live sketch pattern's group (`sketch_pattern`, on a sketch: its `plane`; Decision 4): its
/// head a `value` node holding its first count (`count`: a circular count, or a rectangular
/// pattern's first), as the number or as its `exprs.count` text; `meta.forge` every other
/// field -- `sources`, `type`, `centre` / `angle` or `d1`, `spacing1`, `d2`, `count2`,
/// `spacing2`, `exprs`, `instances` (the copy items, in the kernel's order), and `count` too
/// where the value is a text (its last value). The node's `features` count is the authority:
/// the head only gives the item a node that undo, rename and delete already handle. Its copies
/// are items of their own (`syncCopies`).
const sketchPatternClass = {
    read(d, n, head) {
        const mf = head.meta?.forge ?? {};
        const out = { id: n, name: head.name, kind: "sketch_pattern" };
        for (const [k, v] of Object.entries(mf)) if (k !== "kind") out[k] = clone(v);
        if (typeof head.value === "number") out.count = head.value;
        else if (typeof head.value === "string" && head.value.startsWith("=")) out.exprs = { ...(isMap(out.exprs) ? out.exprs : {}), count: head.value };
        out.hidden = head.hidden === true;
        return out;
    },
    write(d, n, c) {
        const text = get(c.exprs, "count");
        const value = typeof text === "string" && text.startsWith("=") ? text : num(c.count);
        if (value === undefined) return [standIn(n, c, "number", `${headId(n)}: a pattern without a count`)];
        const head = { ...headOf(n, "value", c), value };
        const mf = { kind: "sketch_pattern" };
        for (const [k, v] of Object.entries(c)) if (v !== undefined && ![...OWN, "kind", ...RUNTIME_KEYS].includes(k) && !(k === "count" && v === value)) mf[k] = clone(v);
        head.meta = { forge: mf };
        return [head];
    },
};

/// Sketch `s`'s live features (forge-constraints.js `addFeatures`' form, a pattern's `items`
/// its copy items), in document order:
/// each `sketch_pattern` on it, and each polygon on it whose `sides` follows an expression
/// (Correction 2). A count with an expression is evaluated at `params` (the draft's when not
/// given; one that does not give a number leaves the stored count), and its text goes in
/// `exprs` for the node. `{ features, exprs: Map<item, { count?, count2?, sides? }>, groups:
/// [pattern item] }`.
function liveFeatures(d, s, params = undefined) {
    const features = [], exprs = new Map(), groups = [], asks = [];
    const ask = (f, key, field, text) => {
        if (typeof text !== "string" || !text.startsWith("=")) return;
        if (!exprs.has(f.item)) exprs.set(f.item, {});
        exprs.get(f.item)[key] = text;
        asks.push({ f, field, text });
    };
    for (const id of d.order) {
        const n = ownerOf(id);
        if (n === undefined || id !== headId(n)) continue;
        const it = d.item(n), head = d.node(id);
        if (isSketchPattern(it) && head?.kind === "value") {
            const g = readItem(d, n, { raw: true });
            if (g.plane !== s) continue;
            const sources = idsOf(g.sources);
            let f;
            if (g.type === "circular") f = { item: n, kind: "circular", sources, centre: isMap(g.centre) ? clone(g.centre) : null, count: g.count, angle: g.angle };
            else if (g.type === "rectangular") f = { item: n, kind: "rectangular", sources, d1: clone(g.d1), count1: g.count, spacing1: g.spacing1, d2: clone(g.d2), count2: g.count2 ?? 1, spacing2: g.spacing2 };
            else continue;
            f.items = idsOf(g.instances);   // its copy items, for records on them
            ask(f, "count", f.kind === "circular" ? "count" : "count1", get(g.exprs, "count"));
            if (f.kind === "rectangular") ask(f, "count2", "count2", get(g.exprs, "count2"));
            features.push(f);
            groups.push(n);
        } else if (curveItem(it) && it.kind === "polygon") {
            const c = readItem(d, n, { raw: true });
            const text = get(c.exprs, "sides");
            if (c.plane !== s || typeof text !== "string" || !text.startsWith("=")) continue;
            const f = { item: n, kind: "polygon", curve: n, sides: Math.max(3, Math.round(num(get(c.shape, "sides")) ?? 3)) };
            ask(f, "sides", "sides", text);
            features.push(f);
        }
    }
    if (asks.length) {
        let got;
        try {
            const now = kernelParams(d);
            got = evalAll(d.kernel, d.doc, asks.map((a) => a.text), overridesFor(now, params ?? d.params()));
        } catch {
            got = [];
        }
        asks.forEach((a, i) => {
            if (typeof got[i]?.value === "number" && got[i].error === undefined) a.f[a.field] = got[i].value;
        });
    }
    return { features, exprs, groups };
}

/// A refusal of a sketch's session over its live features (`addFeatures`' "<kind> <item>:
/// <words>") in the item's name ("Pattern 1: <words>"); anything else as it is.
function featureRefusal(d, e) {
    const m = typeof e === "string" ? /^(?:circular|rectangular|polygon) (\d+): ([\s\S]*)$/.exec(e) : null;
    if (!m) return e instanceof Error ? e : new Error(String(e));
    const n = Number(m[1]);
    const name = d.item(n) ? nameText(readItem(d, n, { raw: true }).name) : `#${n}`;
    return new Error(`${name}: ${m[2]}`);
}

/// Sketch pattern `n` (fields `c`)'s copy items synced to the copies its sketch's session
/// made (`d.liveCopies`, from `writeSketchNodes`), as `writeGroup` syncs a body pattern's
/// instances: one `pattern_copy` item per copy in the kernel's order (copy-major, then
/// source), numbered from `c.instances` -- named "<source> <index + 1>" (Decision 3), its
/// shape the session's, reading `<source entity>#<index>` (`patternCopyClass`). A copy
/// already there keeps its own fields (a name, a look, hidden), renamed only when it is now
/// another index or source; the ones no longer made go, and what read them is made whole
/// again (`orphanReaders`). Refused where `instances` has fewer ids than copies ("Pattern 2:
/// fewer `copies` ids than copies"). All in the command's one batch.
function syncCopies(d, n, c) {
    const made = d.liveCopies?.get(n);
    if (!made) return;
    const ids = idsOf(c.instances);
    if (ids.length < made.length) fail(`${nameText(c.name)}: fewer \`copies\` ids than copies`);
    const keep = ids.slice(0, made.length);
    if (!same(keep, ids)) writeItem(d, n, { ...c, instances: keep });
    let pos = d.index(headId(n)) + 1;
    made.forEach((cp, k) => {
        const m = keep[k];
        const src = readItem(d, cp.source, { raw: true });
        const name = `${nameText(src.name)} ${cp.index + 1}`;
        const prev = isPatternCopy(d.item(m)) ? readItem(d, m, { raw: true }) : undefined;
        let f;
        if (prev && prev.pattern === n) {
            f = { ...prev, kind: cp.kind, shape: kept(cp.shape), index: cp.index, source: cp.source };
            if (prev.index !== cp.index || prev.source !== cp.source) f.name = name;
        } else {
            d.bump(m);
            f = { id: m, name, kind: cp.kind, plane: c.plane, shape: kept(cp.shape), pattern: n, index: cp.index, source: cp.source };
            if (cp.extra?.construction === true) f.construction = true;
            if (src.look) f.look = clone(src.look);
            f.hidden = false;
        }
        writeItem(d, m, f, pos);
        pos = d.index(headId(m)) + 1;
    });
    // The copies no longer made: every copy item of this pattern not kept.
    const doomed = [];
    for (const id of d.order) {
        const m = ownerOf(id);
        if (m === undefined || id !== headId(m) || keep.includes(m) || !isPatternCopy(d.item(m))) continue;
        if (readItem(d, m, { raw: true }).pattern === n) doomed.push(m);
    }
    if (doomed.length) {
        const gone = [];
        for (const m of doomed) for (const id of d.nodesOf(m)) { d.remove(id); gone.push(id); }
        orphanReaders(d, gone);
    }
}

/// A live sketch pattern (`sketch_pattern` with `live: true`): the group item `id` (kind
/// `sketch_pattern`, after its last source) over curves `ids` of sketch `sketch`, with the
/// command's placement (circular: `centre`, `count`, `angle`; rectangular: `d1`, `count` --
/// or `count1` --, `spacing1`, `d2`, `count2`, `spacing2`), its `exprs` (`{ count?, count2?
/// }`, evaluated for the checks) and `instances` the command's `copies`. Its copies are
/// written with the sketch's node (`writeSketchNodes`, `syncCopies`). Refused in the
/// one-shot's words, and where a source is a pattern's copy, a polygon whose sides follow an
/// expression (Decision 2), a closed NURBS, or `copies` has fewer ids than copies.
function livePattern(d, cmd) {
    const op = "sketch_pattern";
    const n = cmdId(cmd, "id", op);
    const ids = idsOf(get(cmd, "ids"));
    if (!ids.length) fail(`${op}: nothing to pattern`);
    if (new Set(ids).size !== ids.length) fail(`${op}: a curve is picked twice`);
    const s = idOf(get(cmd, "sketch"));
    if (s === undefined || !d.item(s) || !isSketch(d.item(s))) fail(`${op}: \`sketch\` is not a sketch`);
    for (const m of ids) {
        const c = d.item(m) ? readItem(d, m, { raw: true }) : undefined;
        if (!c || !isCurveFields(c) || c.plane !== s) fail(`${op}: #${m} is not a curve on sketch #${s}`);
        if (isPatternCopy(d.item(m))) fail(`${op}: ${curveName(c)} is a pattern's copy, which cannot be patterned`);
        if (!COPIED_KINDS.includes(c.kind)) fail(`${op}: ${curveName(c)} is a ${c.kind}, which cannot be copied`);
        if (c.kind === "nurbs" && get(c.shape, "closed") === true) fail(`${op}: ${curveName(c)} is a closed NURBS, which a live pattern cannot copy yet`);
        if (c.kind === "polygon" && typeof get(c.exprs, "sides") === "string") fail("Pattern: a polygon with a sides expression cannot be patterned yet");
    }
    const exprs = isMap(get(cmd, "exprs")) ? kept(cmd.exprs) : undefined;
    if (exprs) knownNames(d, op, Object.values(exprs));
    const g = { id: n, name: d.nameFor("sketch_pattern"), kind: "sketch_pattern", plane: s, sources: ids, type: get(cmd, "type") };
    const copies = placePattern(d, op, g, cmd, exprs);
    const reserved = idsOf(get(cmd, "copies"));
    if (reserved.length < copies * ids.length) fail(`${g.name}: fewer \`copies\` ids than copies`);
    g.instances = reserved.slice(0, copies * ids.length);
    g.hidden = false;
    d.bump(n);
    writeItem(d, n, g, Math.max(...ids.map((m) => d.index(headId(m)))) + 1);
}

/// Pattern group fields `g` (its `type` set) given their placement: each field `src` (a
/// command) gives, else `g`'s own -- circular `centre`, `count`, `angle`; rectangular `d1`,
/// `count` (or `count1`), `spacing1`, `d2`, `count2`, `spacing2` --, a count with an
/// expression in `exprs` its value now. Checked in the one-shot's words (`op`); `exprs` set
/// on `g` (or taken off). Returns the copies each source gets.
function placePattern(d, op, g, src, exprs) {
    const pick = (k) => (get(src, k) !== undefined ? get(src, k) : get(g, k));
    // a count: its expression's value where it has one, else the number given
    const countOf = (key, given) => {
        const text = get(exprs, key);
        if (typeof text !== "string" || !text.startsWith("=")) return given;
        const now = kernelParams(d);
        const [got] = evalAll(d.kernel, d.doc, [text], overridesFor(now, d.params()));
        if (got.error !== undefined || typeof got.value !== "number") fail(`${op}: \`${key}\` ${text}: ${got.error ?? "not a number"}`);
        return got.value;
    };
    let copies;
    if (g.type === "circular") {
        const count = countOf("count", num(pick("count"))), angle = num(pick("angle"));
        if (count === undefined || !Number.isInteger(count) || count < 2) fail(`${op}: \`count\` must be a whole number, 2 or more`);
        if (angle === undefined || !(angle > 0) || angle > 360) fail(`${op}: the angle must be more than 0 and at most 360`);
        const centre = pick("centre");
        Object.assign(g, { centre: isMap(centre) ? kept(centre) : null, count, angle });
        copies = count - 1;
    } else if (g.type === "rectangular") {
        const axis = (k) => {
            const given = k === 1 ? num(get(src, "count")) ?? num(get(src, "count1")) ?? num(get(g, "count")) : num(pick("count2"));
            const c = countOf(k === 1 ? "count" : "count2", given ?? 1);
            if (!Number.isInteger(c) || c < 1) fail(`${op}: \`count${k}\` must be a whole number, 1 or more`);
            const dir = pick(`d${k}`), sp = num(pick(`spacing${k}`)) ?? 0;
            const [x, y] = Array.isArray(dir) ? [num(dir[0]) ?? NaN, num(dir[1]) ?? NaN] : [NaN, NaN];
            if (c > 1 && !(Math.hypot(x, y) > 0)) fail(`${op}: a zero direction (\`d${k}\`)`);
            if (c > 1 && !(Math.abs(sp) > 0)) fail(`${op}: a zero spacing (\`spacing${k}\`)`);
            return { c, d: Array.isArray(dir) ? kept(dir) : [1, 0], sp };
        };
        const a = axis(1), b = axis(2);
        if (a.c * b.c < 2) fail(`${op}: \`count\` must be 2 or more`);
        Object.assign(g, { d1: a.d, count: a.c, spacing1: a.sp, d2: b.d, count2: b.c, spacing2: b.sp });
        copies = a.c * b.c - 1;
    } else fail(`${op}: \`type\` is not circular or rectangular`);
    if (exprs && Object.keys(exprs).length) g.exprs = exprs;
    else delete g.exprs;
    return copies;
}

/// A live sketch pattern changed (`sketch_pattern_edit`): group `id` rewritten with the
/// placement fields the command gives (`placePattern`; the rest kept), its `exprs` merged (a
/// key set to null goes; a count given as a number takes its expression off), and its
/// `instances` the command's `copies` where it gives them. The sketch node and the copies
/// follow in the same command (`writeSketchNodes`, `syncCopies`): copies past the count go,
/// and what read them stands in (`orphanReaders`). Refused in the one-shot's words, and where
/// the ids are fewer than the copies ("Pattern 1: fewer `copies` ids than copies").
function editPattern(d, cmd) {
    const op = "sketch_pattern_edit";
    const n = cmdId(cmd, "id", op);
    if (!d.item(n) || !isSketchPattern(d.item(n))) fail(`${op}: #${n} is not a sketch pattern`);
    const g = readItem(d, n, { raw: true });
    const patch = isMap(get(cmd, "exprs")) ? kept(cmd.exprs) : undefined;
    if (patch) knownNames(d, op, Object.values(patch));
    let exprs = patch ? mergeExprs(g.exprs, patch) : isMap(g.exprs) ? { ...g.exprs } : undefined;
    // a count typed as a number over an expression: the expression goes
    const plain = (key, given) => {
        if (exprs && given.some((k) => get(cmd, k) !== undefined) && !Object.hasOwn(patch ?? {}, key)) delete exprs[key];
    };
    plain("count", ["count", "count1"]);
    plain("count2", ["count2"]);
    if (exprs && !Object.keys(exprs).length) exprs = undefined;
    const copies = placePattern(d, op, g, cmd, exprs);
    const reserved = get(cmd, "copies") !== undefined ? idsOf(get(cmd, "copies")) : idsOf(g.instances);
    const want = copies * idsOf(g.sources).length;
    if (reserved.length < want) fail(`${nameText(g.name)}: fewer \`copies\` ids than copies`);
    g.instances = reserved;
    writeItem(d, n, g);
}

/// Sketch pattern fields `g` (raw) with their counts their expressions' values at the draft's
/// parameters (`placePattern`, refused in its words under the group's name: "Pattern 1:
/// `count` must be a whole number, 2 or more"), and refused where `instances` has fewer ids
/// than copies ("Pattern 1: fewer `copies` ids than copies").
function followCounts(d, g) {
    const name = nameText(g.name);
    const copies = placePattern(d, name, g, {}, isMap(g.exprs) ? g.exprs : undefined);
    if (idsOf(g.instances).length < copies * idsOf(g.sources).length) fail(`${name}: fewer \`copies\` ids than copies`);
}

/// A body verb's steps (its helpers pushed to `pre`), before its flush and its moves.
function verbSteps(d, n, c, pending, pre, numOr) {
    const base = headId(n), kind = c.kind;
    const ps = get(c, "parts");
    const parts = Array.isArray(ps) ? ps : [];
    const part = (k) => bodyPart(d, base, parts[k]);
    const src = idOf(parts[0]);
    // A face item a verb reads (press, refillet, ...): the body it is on, its reference.
    const faceItem = (k) => {
        const i = idOf(parts[k]);
        if (i === undefined) refuse(`${base}: no face`);
        if (!d.item(i)) refuse(`${base}: face #${i} is gone`);
        return readItem(d, i);
    };
    const faceBody = (k) => {
        const fp = get(faceItem(k), "parts");
        if (!Array.isArray(fp)) refuse(`${base}: the face has no body`);
        return bodyPart(d, base, fp[0]);
    };
    const faceRefOf = (k) => {
        const f = faceItem(k), r = get(f, "faceRefs");
        return Array.isArray(r) && isMap(r[0]) ? clone(r[0]) : refuse(`${base}: face #${f.id} has no reference`);
    };
    switch (kind) {
        case "join":
            return [{ kind: "solid.join", solids: parts.map((_, k) => part(k)) }];
        case "cut":
            return [{ kind: "solid.cut", target: part(0), tool: part(1) }];
        case "intersect":
            return [{ kind: "solid.common", a: part(0), b: part(1) }];
        case "shell": {
            const solid = part(0), thickness = numOr("thickness");
            const pages = Array.isArray(c.openRefs) ? c.openRefs : [];
            const open = picked(d, n, c, get(c, "open"), "faceRefs", ["parts", "open", "openRefs"], (k, i) => faceOfPart(d, src, k, pages[i]));
            return [{ kind: "solid.shell", solid, thickness, open }];
        }
        case "thicken":
            return [{ kind: "solid.thicken", sheet: part(0), thickness: numOr("thickness") }];
        case "trim": {
            // A curve tool: the curve as a NURBS, the sheet split along its frame's normal.
            const sheet = part(0);
            const t = idOf(parts[1]), it = t === undefined ? undefined : d.item(t);
            const split = helperId(n, "split");
            if (curveItem(it) && classOf(it.kind) === "curve") {
                const tool = helperId(n, "tool");
                pre.push({ id: tool, kind: "curve.as_nurbs", curve: headId(t) });
                const frame = d.node(headId(t))?.frame;
                const run = kernelTakes(d.kernel, "sheet.split_by_curve", "along") ? { along: frame ?? "xy" } : { direction: frameNormal(d, base, frame) };
                pre.push({ id: split, kind: "sheet.split_by_curve", sheet, curve: tool, ...run });
            } else pre.push({ id: split, kind: "sheet.split_sheet", sheet, tool: part(1) });
            const faces = picked(d, n, c, get(c, "drop"), "faceRefs", ["parts", "drop"], (k) => d.nodeFaceRef(split, k));
            return [{ kind: "solid.drop_faces", solid: split, faces }];
        }
        case "prism":
            return [{ kind: "solid.extrude_faces", sheet: part(0), height: numOr("height") }];
        case "press": {
            const solid = faceBody(0);
            if (parts.length === 1) return [{ kind: "solid.push_pull", solid, face: faceRefOf(0), distance: numOr("height") }];
            return [{ kind: "solid.push_pull_faces", solid, faces: parts.map((_, k) => faceRefOf(k)), distance: numOr("height") }];
        }
        case "refillet": case "rechamfer": case "remove": {
            const solid = faceBody(0), face = faceRefOf(0);
            if (kind === "refillet") return [{ kind: "solid.refillet", solid, face, radius: numOr("radius") }];
            if (kind === "rechamfer") return [{ kind: "solid.rechamfer", solid, face, distance: numOr("radius") }];
            return [{ kind: get(c, "what") === "chamfer" ? "solid.unchamfer" : "solid.unfillet", solid, face }];
        }
        case "face": {
            const solid = part(0);
            const [face] = picked(d, n, c, [get(c, "face")], "faceRefs", ["parts", "face", "ref"], (k) => faceOfPart(d, src, k, get(c, "ref")));
            return [{ kind: "sheet.face_sheet", solid, face }];
        }
        case "annotate": {
            // Each PMI entry one `solid.pmi` step, chained: the first reads the body, every
            // later one the step before (CHAINED). No entry yet: the body passed through.
            const solid = part(0);
            const entries = Array.isArray(get(c, "pmi")) ? c.pmi : [];
            if (!entries.length) return [{ kind: "solid.transform", solid }];
            return entries.map((e, i) => {
                if (!isMap(e)) refuse(`${base}: PMI entry ${i + 1} is not an object`);
                // The references: the entry's own, else its index picks resolved off the body.
                const refsOf = (key, refsKey, one) => {
                    const given = get(e, refsKey);
                    if (Array.isArray(given)) return clone(given);
                    const ids = Array.isArray(get(e, key)) ? e[key].map(idOf) : [];
                    if (ids.includes(undefined)) refuse(`${base}: PMI entry ${i + 1}: a pick is not a list of indices`);
                    const refs = ids.map((k) => asked(base, () => one(k)));
                    e[refsKey] = clone(refs);
                    return refs;
                };
                const faces = refsOf("faces", "faceRefs", (k) => faceOfPart(d, src, k));
                const edges = refsOf("edges", "edgeRefs", (k) => d.edgeRef(src, k));
                const step = { kind: "solid.pmi", item: orElse(get(e, "item"), "note"), faces, edges };
                if (i + 1 < entries.length) step.role = `pmi${i}`;
                if (i === 0) step.solid = solid;
                for (const k of ["label", "type", "datums", "modifiers", "text"]) if (typeof get(e, k) === "string") step[k] = e[k];
                for (const k of ["value", "lower", "upper"]) if (num(get(e, k)) !== undefined) step[k] = e[k];
                if (num(get(e, "origin")) !== undefined) step.origin_count = e.origin;
                return step;
            });
        }
        case "fillet": {
            const solid = part(0);
            const edges = picked(d, n, c, get(c, "edges"), "edgeRefs", ["parts", "edges", "edgeNumbering"], (k) => d.edgeRef(src, k));
            if (get(c, "style") === "chamfer") return [{ kind: "solid.chamfer", solid, edges, distance: numOr("radius") }];
            return [{ kind: "solid.fillet", solid, edges, radius: numOr("radius") }];
        }
        case "split": {
            const solid = part(0);
            const side = orElse(get(c, "side"), 0);
            const cutter = get(c, "cutter");
            const t = idOf(cutter), it = t === undefined ? undefined : d.item(t);
            if (curveItem(it) && classOf(it.kind) === "curve") {
                // A curve: the profile it is, cut square to its plane.
                const cut = helperId(n, "cut");
                pre.push({ id: cut, kind: "profile.from_curves", curves: [headId(t)] });
                return [{ kind: "solid.split_side_by_profile", solid, profile: cut, frame: frameFor(d, readItem(d, t).plane, pending), side }];
            }
            if (isBody(it)) return [{ kind: "solid.split_side", solid, tool: headId(t), side }];
            // A plane: an origin plane's key, a sketch's, a face's -- or gone.
            const plane = planeFrame(d, cutter, pending) ?? refuse(`${base}: the cutter is gone`);
            return [{ kind: "solid.split_side_by_plane", solid, plane, side }];
        }
        case "instance": {
            // One body of a pattern group's list.
            const g = idOf(get(c, "pattern")), it = g === undefined ? undefined : d.item(g);
            if (!isPattern(it)) refuse(`${base}: pattern #${g ?? "?"} is gone`);
            return [{ kind: "solid.nth", list: headId(g), index: numOr("index") }];
        }
        case "pattern_feature": {
            // The feature's tool placed again on its target: its target and its tool read, not
            // its result (placement 0 is the identity, so the pattern holds the feature).
            const f = idOf(parts[0]), it = f === undefined ? undefined : d.item(f);
            if (!it) refuse(`${base}: feature #${f ?? "?"} is gone`);
            const fc = readItem(d, f);
            if (fc.kind !== "cut" && fc.kind !== "join") refuse(`${base}: #${f} is not a cut or a join`);
            const fp = Array.isArray(fc.parts) ? fc.parts : [];
            if (fp.length !== 2) refuse(`${base}: #${f} is not of two bodies`);
            const solid = bodyPart(d, base, fp[0]), tool = bodyPart(d, base, fp[1]);
            pre.push(...placementNodes(d, n, c, "pattern_feature", pending));
            return [{ kind: "solid.pattern_feature", solid, tool, op: fc.kind, placements: helperId(n, "at") }];
        }
        case "mirror": {
            // Joined to its mirror: in one when it is a sheet touching the plane (`touch`,
            // decided when the command was made), else -- every solid -- a mirrored copy
            // `i<n>_copy` and a join.
            const solid = part(0);
            const plane = planeFrame(d, get(c, "across"), pending) ?? refuse(`${base}: the plane is gone`);
            if (get(c, "touch") === true) return [{ kind: "solid.mirror_join", solid, plane, snap: MIRROR_SNAP }];
            pre.push({ id: helperId(n, "copy"), kind: "solid.mirror", solid, plane });
            return [{ kind: "solid.join", solids: [solid, helperId(n, "copy")] }];
        }
        default:
            return refuse(`${base}: no body kind \`${kind}\``);
    }
}

/// The page fields a verb's nodes give back (`get`: the item's nodes by id): its parts
/// where the verb names them, its numbers, and the references its picks resolved to.
function verbHeld(get, n, verb, vk) {
    const out = {};
    if (!verb) return out;
    const put = (k, v) => { if (v !== undefined) out[k] = clone(v); };
    const parts = (l) => {
        const ids = Array.isArray(l) ? l.map(itemOfId) : undefined;
        if (ids && !ids.includes(undefined)) out.parts = ids;
    };
    switch (vk) {
        case "solid.join": {
            // A mirror's join: its source and its mirrored copy.
            const copy = get(helperId(n, "copy"));
            if (copy?.kind === "solid.mirror") {
                parts([copy.solid]);
                put("across", planeOfFrame(copy.plane));
                out.touch = false;
            } else parts(verb.solids);
            break;
        }
        case "solid.cut": parts([verb.target, verb.tool]); break;
        case "solid.common": parts([verb.a, verb.b]); break;
        case "solid.shell": parts([verb.solid]); put("thickness", verb.thickness); put("faceRefs", verb.open); break;
        case "solid.thicken": parts([verb.sheet]); put("thickness", verb.thickness); break;
        case "solid.drop_faces": {
            const split = get(helperId(n, "split"));
            const tool = split?.kind === "sheet.split_by_curve" ? get(helperId(n, "tool"))?.curve : split?.tool;
            if (split) parts([split.sheet, tool]);
            put("faceRefs", verb.faces);
            break;
        }
        case "solid.extrude_faces": parts([verb.sheet]); put("height", verb.height); break;
        case "solid.push_pull": case "solid.push_pull_faces": put("height", verb.distance); break;
        case "solid.refillet": put("radius", verb.radius); break;
        case "solid.rechamfer": put("radius", verb.distance); break;
        case "sheet.face_sheet": parts([verb.solid]); if (isMap(verb.face)) out.faceRefs = [clone(verb.face)]; break;
        case "solid.fillet": parts([verb.solid]); put("edgeRefs", verb.edges); put("radius", verb.radius); break;
        // An annotation's chain: its first step reads the body.
        case "solid.pmi": parts([(get(helperId(n, "pmi0")) ?? verb).solid]); break;
        case "solid.chamfer": parts([verb.solid]); put("edgeRefs", verb.edges); put("radius", verb.distance); break;
        case "solid.split_side": parts([verb.solid]); put("side", verb.side); put("cutter", itemOfId(verb.tool)); break;
        case "solid.split_side_by_plane": parts([verb.solid]); put("side", verb.side); put("cutter", planeOfFrame(verb.plane)); break;
        case "solid.nth": put("pattern", itemOfId(verb.list)); put("index", verb.index); break;
        case "solid.pattern_feature": Object.assign(out, placementsHeld(get, n)); break;
        case "solid.mirror_join": parts([verb.solid]); put("across", planeOfFrame(verb.plane)); out.touch = true; break;
        case "solid.split_side_by_profile": {
            parts([verb.solid]);
            put("side", verb.side);
            const cs = get(helperId(n, "cut"))?.curves;
            if (Array.isArray(cs) && cs.length === 1) put("cutter", itemOfId(cs[0]));
            break;
        }
    }
    return out;
}

/// The page fields a body's nodes give back (`get`: its nodes by id), less what only its
/// head's meta holds.
function bodyHeld(get, n, head, kind) {
    const out = {};
    const inner = get(helperId(n, "inner")), flush = get(helperId(n, "flush"));
    const world = head.kind === "solid.transform" && head.turn_in === "world" ? head : undefined;
    // Not placed, the in-plane move is the last step: `i<n>` itself (a transform after a
    // verb that does not turn in the world; a held body's own head has no verb under it).
    const moved = get(helperId(n, "moved")) ?? (head.kind === "solid.transform" && !world && (inner || flush) ? head : undefined);
    const verb = inner ?? (world || moved || flush ? undefined : head);
    const src = get(helperId(n, "src"));
    // A split by a curve's frame is the curve's plane, not the body's.
    const frame = (verb?.kind === "solid.split_side_by_profile" ? undefined : verb?.frame) ?? moved?.frame ?? world?.frame;
    if (frame !== undefined) {
        const p = planeOfFrame(frame);
        if (p !== undefined) out.plane = p;
    }
    if (src?.kind === "profile.from_curves") {
        const l = loopsOfNode(src);
        if (l) out.loops = l;
        const p = nums(src.pivot, 2);
        if (p) out.pivot = p;
    }
    if (out.pivot === undefined && moved) {
        const p = nums(moved.pivot, 3);
        if (p) out.pivot = p.slice(0, 2);
    }
    const t = still();
    if (moved) {
        const by = nums(moved.by, 3), turn = nums(moved.turn, 3);
        if (by) [t.tx, t.ty] = by;
        if (turn) t.angle = toRadians(turn[2]);
    } else if (src?.kind === "profile.from_curves") {
        const mv = nums(src.move, 2);
        if (mv) [t.tx, t.ty] = mv;
        if (num(src.turn) !== undefined) t.angle = toRadians(src.turn);
    }
    if (src?.kind === "profile.from_curves" && num(src.scale) !== undefined) t.scale = src.scale;
    out.transform = t;
    out.place = world ? { offset: clone(world.by ?? [0, 0, 0]), turn: clone(world.turn ?? [0, 0, 0]) } : noPlace();
    const vk = verb?.kind ?? "";
    if (kind === "held") return out;
    if (VERBS.includes(kind)) {
        Object.assign(out, verbHeld(get, n, verb, vk));
        if (flush?.kind === "solid.merge_flush") out.flush = true;
        return out;
    }
    if (vk.startsWith("solid.extrude")) {
        out.height = clone(verb.distance);
        out.taper = vk.endsWith("_tapered") ? clone(verb.taper) : 0;
    } else if (vk.startsWith("solid.revolve")) {
        out.angle = clone(verb.angle ?? 360);
        out.sheet = vk.includes("_open");
    } else if (vk === "solid.sweep" || vk === "solid.sweep_open") {
        out.path = itemOfId(verb.path);
        out.sheet = vk === "solid.sweep_open";
    } else if (vk === "solid.loft" || vk === "solid.loft_open") {
        out.sheet = vk === "solid.loft_open";
    } else if (vk === "solid.loft_through") {
        out.sheet = verb.solid === false;
    } else if (vk === "solid.pipe") {
        out.path = itemOfId(verb.path);
        out.dims = [clone(verb.radius), clone(verb.thickness ?? 0)];
    } else if (vk === "solid.place") {
        const circle = get(helperId(n, "circle")), wire = get(helperId(n, "wire")), coil = get(helperId(n, "coil"));
        if (circle && wire && coil) out.dims = [clone(wire.by?.[0]), clone(circle.r), clone(coil.pitch), clone(coil.turns)];
    } else if (Object.hasOwn(QUICK, kind) && QUICK[kind][1]([0, 0, 0]).kind === vk) {
        const k = QUICK[kind][1]([0, 0, 0]);
        out.dims = Object.keys(k).filter((x) => x !== "kind" && x !== "anchor").map((x) => clone(verb[x]));
    }
    return out;
}

/// The steps that read the one before as their `solid`.
const CHAINED = ["solid.transform", "solid.merge_flush", "solid.pmi"];

/// A body's nodes (see the header): its helpers, then its chain, the last step `i<n>`.
function bodyNodes(d, n, c, pending) {
    const kind = c.kind, base = headId(n);
    const made = isMadeKind(kind);
    const sheet = bodyIsSheet(c);
    const after = movesAfter(c), placed = isPlaced(c);
    const t = moveOf(c);
    const frame = !made || isQuickKind(kind) || after || placed ? frameFor(d, c.plane, pending) : undefined;
    const pre = [], steps = [];
    const numOr = (k) => num(get(c, k)) ?? refuse(`${base}: \`${k}\` is not a number`);
    const src = helperId(n, "src");
    const path = () => {
        const i = idOf(get(c, "path"));
        return i !== undefined && curveItem(d.item(i)) && classOf(d.item(i).kind) === "curve" ? headId(i) : refuse(`${base}: path #${i ?? "?"} is gone`);
    };
    if (!made) {
        const open = kind === "extrusion" ? true : kind === "revolution" || kind === "sweep" ? sheet : kind === "loft" ? sheet && !(Array.isArray(c.via) && c.via.length) : false;
        if (!DRAWN.includes(kind)) refuse(`${base}: no body kind \`${kind}\``);
        pre.push(profileNode(d, src, c, frame, open, kind !== "revolution", pre));
        switch (kind) {
            case "surface":
                steps.push({ kind: "sheet.face", profile: src, frame });
                break;
            case "extrusion": case "solid": {
                const tapered = Boolean(get(c, "taper"));
                const k = (kind === "extrusion" ? "solid.extrude_open" : "solid.extrude") + (tapered ? "_tapered" : "");
                const v = { kind: k, profile: src, frame, distance: numOr("height") };
                if (tapered) v.taper = numOr("taper");
                steps.push(v);
                break;
            }
            case "revolution": {
                const axis = get(c, "axis");
                let a = nums(Array.isArray(axis) ? axis[0] : undefined, 2), b = nums(Array.isArray(axis) ? axis[1] : undefined, 2);
                if (!Array.isArray(axis) || axis.length !== 2 || !a || !b) refuse(`${base}: no axis`);
                // The profile scaled about the pivot: the axis with it (a turn and a slide
                // are `_moved`'s, after).
                const p = nums(get(c, "pivot"), 2);
                if (t.scale !== 1 && p) [a, b] = [a, b].map((q) => [p[0] + t.scale * (q[0] - p[0]), p[1] + t.scale * (q[1] - p[1])]);
                steps.push({ kind: sheet ? "solid.revolve_open_in_plane" : "solid.revolve_in_plane", profile: src, frame, from: a, to: b, angle: numOr("angle") });
                break;
            }
            case "sweep":
                steps.push({ kind: sheet ? "solid.sweep_open" : "solid.sweep", profile: src, frame, path: path() });
                break;
            case "loft": {
                const to = get(c, "to");
                if (!isMap(to)) refuse(`${base}: a loft without \`to\``);
                const toId = helperId(n, "to");
                const toFrame = frameFor(d, get(to, "plane"), pending);
                pre.push(profileNode(d, toId, to, toFrame, open, true, pre));
                if (Array.isArray(c.via) && c.via.length) {
                    const profiles = [src], frames = [frame];
                    c.via.forEach((v, k) => {
                        const vid = helperId(n, `via${k}`);
                        const vf = frameFor(d, get(v, "plane"), pending);
                        pre.push(profileNode(d, vid, v, vf, false, true, pre));
                        profiles.push(vid);
                        frames.push(vf);
                    });
                    profiles.push(toId);
                    frames.push(toFrame);
                    steps.push({ kind: "solid.loft_through", profiles, frames, solid: !sheet });
                } else steps.push({ kind: sheet ? "solid.loft_open" : "solid.loft", a: src, frame_a: frame, b: toId, frame_b: toFrame });
                break;
            }
        }
    } else if (kind === "pipe") {
        const dims = nums(get(c, "dims"), 2) ?? refuse(`${base}: a pipe's dims are two numbers`);
        steps.push({ kind: "solid.pipe", path: path(), radius: dims[0], thickness: dims[1] });
    } else if (kind === "held") {
        if (typeof c.node !== "string" || !d.has(c.node)) refuse(`${base}: the held node \`${c.node}\` is gone`);
    } else if (isQuickKind(kind)) {
        const dims = get(c, "dims");
        if (!Array.isArray(dims)) refuse(`${base}: a quick solid without dims`);
        const count = kind === "coil" ? 4 : QUICK[kind][0];
        if (dims.length !== count) refuse(`${base}: ${kind}: ${count} dimensions, not ${dims.length}`);
        if (kind === "coil") {
            // A round wire of radius `section` resting on the plane at the coil's radius,
            // coiled about the plane's normal.
            const [radius, section, pitch, turns] = dims;
            pre.push({ id: helperId(n, "circle"), kind: "profile.circle", r: section });
            pre.push({ id: helperId(n, "wire"), kind: "profile.translate", profile: helperId(n, "circle"), by: [radius, section] });
            pre.push({ id: helperId(n, "coil"), kind: "solid.coil", section: helperId(n, "wire"), pitch, turns });
            steps.push({ kind: "solid.place", solid: helperId(n, "coil"), frame });
        } else steps.push({ ...QUICK[kind][1](dims), frame });
    } else if (VERBS.includes(kind)) {
        steps.push(...verbSteps(d, n, c, pending, pre, numOr));
        if (["join", "cut", "intersect"].includes(kind) && Boolean(get(c, "flush"))) steps.push({ role: "flush", kind: "solid.merge_flush" });
    } else refuse(`${base}: no body kind \`${kind}\``);
    // The in-plane move, then the place in the world.
    const pivot = nums(get(c, "pivot"), 2) ?? [0, 0];
    const input = kind === "held" ? c.node : undefined;
    if (after) steps.push({ role: "moved", kind: "solid.transform", frame, pivot: [pivot[0], pivot[1], 0], turn: [0, 0, degreesFor(t.angle)], by: [t.tx, t.ty, 0] });
    if (placed) {
        const p = placeOfBody(c);
        // Turned about the body's pivot where its in-plane move took it; not turned, no pivot,
        // so an in-plane drag of a body only slid in the world sets its move alone.
        const pv = p.turn.some((v) => v !== 0) ? { pivot: [pivot[0] + t.tx, pivot[1] + t.ty, 0] } : {};
        steps.push({ role: "placed", kind: "solid.transform", frame, ...pv, turn_in: "world", turn: p.turn, by_in: "world", by: p.offset });
    }
    // A held body with nothing to do still has a head of its own.
    if (!steps.length) steps.push({ kind: "solid.transform" });
    let prev = input;
    const chain = steps.map((st, k) => {
        const { role, ...fields } = st;
        const id = k + 1 === steps.length ? base : helperId(n, role ?? "inner");
        const nd = { id, kind: fields.kind };
        if (prev !== undefined && CHAINED.includes(fields.kind)) nd.solid = prev;
        for (const [key, v] of Object.entries(fields)) if (key !== "kind") nd[key] = clone(v);
        prev = id;
        return nd;
    });
    return [...pre, ...chain];
}

// ---------------------------------------------------------------------------------
// Expressions: page fields typed as expressions (forge-exprs.js). An item's `exprs`
// (`{ key: "=text" }`, the key a page field's path: "height", "dims.1", "place.turn.2", and
// X / Y / Z for a body's place in the world) rides in its head's `meta.forge` as any page
// field. A direct field -- one page field that is exactly one node field -- also holds its
// text in that node, so the document is parametric for every reader; its number still rides
// in the meta (the node no longer gives it back), and the page works on numbers. Any other
// key is forge-resolved: the page recomputes its number when a parameter changes.

/// The node a body's place in the world is: its `placed` step (none while the place is the
/// identity).
const placedOf = (nodes) => nodes.find((nd) => nd.kind === "solid.transform" && nd.turn_in === "world");
const verbOf = (nodes, kind) => nodes.find((nd) => (typeof kind === "string" ? nd.kind === kind : kind(nd.kind)));
const fieldAt = (nd, ...path) => (nd ? [nd, path, 0] : undefined);
const isExtrude = (k) => k.startsWith("solid.extrude") && k !== "solid.extrude_faces";

/// X / Y / Z: the placed step's `by[i]`, less the plane's point (`worldPivotOf`), as the
/// page's row is that point plus the place's offset. The place's turns: its `turn[i]`.
const PLACE_KEYS = { X: 0, Y: 1, Z: 2 };
const PLACE_DIRECT = {
    ...Object.fromEntries(Object.entries(PLACE_KEYS).map(([key, i]) => [key, (nodes, c, d) => {
        const nd = placedOf(nodes);
        return nd ? [nd, ["by", i], worldPivotOf(d, c, headId(c.id))[i]] : undefined;
    }])),
    ...Object.fromEntries([0, 1, 2].map((i) => [`place.turn.${i}`, (nodes) => fieldAt(placedOf(nodes), "turn", i)])),
};

/// The direct fields by page kind: `(nodes, c, d) => [node, path, k]` (the node field
/// holds `=(text) - k`; k is 0 but for X / Y / Z), or undefined where the item's nodes have
/// no such field. A verb is found by its kind, as `bodyHeld` reads it. A coil's wire is not
/// direct (it is two node fields: the circle's radius, the wire's lift).
const helperOf = (nodes, c, role) => nodes.find((nd) => nd.id === helperId(c.id, role));
const DIRECT = {
    ...Object.fromEntries(Object.entries(QUICK).map(([kind, [, make]]) => {
        const node = make([0, 0, 0]);
        const fields = Object.keys(node).filter((x) => x !== "kind" && x !== "anchor");
        return [kind, Object.fromEntries(fields.map((f, k) => [`dims.${k}`, (nodes) => fieldAt(verbOf(nodes, node.kind), f)]))];
    })),
    coil: { "dims.0": (nodes, c) => fieldAt(helperOf(nodes, c, "wire"), "by", 0), "dims.2": (nodes, c) => fieldAt(helperOf(nodes, c, "coil"), "pitch"), "dims.3": (nodes, c) => fieldAt(helperOf(nodes, c, "coil"), "turns") },
    pipe: { "dims.0": (nodes) => fieldAt(verbOf(nodes, "solid.pipe"), "radius"), "dims.1": (nodes) => fieldAt(verbOf(nodes, "solid.pipe"), "thickness") },
    solid: { height: (nodes) => fieldAt(verbOf(nodes, isExtrude), "distance"), taper: (nodes) => fieldAt(verbOf(nodes, isExtrude), "taper") },
    revolution: { angle: (nodes) => fieldAt(verbOf(nodes, (k) => k.startsWith("solid.revolve")), "angle") },
    shell: { thickness: (nodes) => fieldAt(verbOf(nodes, "solid.shell"), "thickness") },
    thicken: { thickness: (nodes) => fieldAt(verbOf(nodes, "solid.thicken"), "thickness") },
    fillet: { radius: (nodes) => fieldAt(verbOf(nodes, "solid.fillet"), "radius") ?? fieldAt(verbOf(nodes, "solid.chamfer"), "distance") },
    sketch: { offset: (nodes) => fieldAt(verbOf(nodes, "frame.offset"), "offset"), tilt: (nodes) => fieldAt(verbOf(nodes, "frame.tilted"), "tilt") },
    pattern: Object.fromEntries(["count", "angle", "spacing", "count1", "spacing1", "count2", "spacing2"].map((k) => [k, (nodes, c) => fieldAt(helperOf(nodes, c, "at"), k)])),
};
DIRECT.extrusion = DIRECT.solid;

/// Item `c`'s direct expressions written into `nodes` (its class's, before its head's meta
/// is filled, so the meta keeps the numbers): each node field that holds a number now holds
/// its text. A key with no direct field, or a field the nodes lack, stays in the meta only.
function applyExprs(d, nodes, c) {
    if (!isMap(c.exprs)) return;
    const body = classOf(c.kind) === "body";
    for (const [key, text] of Object.entries(c.exprs)) {
        if (typeof text !== "string" || !text.startsWith("=")) continue;
        const to = get(get(DIRECT, c.kind), key) ?? (body ? get(PLACE_DIRECT, key) : undefined);
        let target;
        try {
            target = to?.(nodes, c, d);
        } catch {
            target = undefined;   // a plane whose point cannot be had: forge-resolved
        }
        if (!target) continue;
        const [nd, path, k] = target;
        const last = path[path.length - 1];
        const holder = path.slice(0, -1).reduce((v, p) => v?.[p], nd);
        if (!holder || num(holder[last]) === undefined) continue;
        holder[last] = k ? `=(${text.slice(1)}) ${k < 0 ? "+" : "-"} ${Math.abs(k)}` : text;
    }
}

/// Page field `key` of item `c` (an `exprs` key: a dotted path, "dims.1", "place.turn.2")
/// set to `value`; X / Y / Z the body's place in the world, as the panel's rows are: its
/// plane's point (`worldPivotOf`) plus its place's offset.
function setKey(d, c, key, value) {
    if (Object.hasOwn(PLACE_KEYS, key)) {
        const place = placeOfBody(c) ?? noPlace();
        place.offset[PLACE_KEYS[key]] = value - worldPivotOf(d, c, headId(c.id))[PLACE_KEYS[key]];
        c.place = place;
        return;
    }
    const path = key.split(".");
    let holder = c;
    for (const k of path.slice(0, -1)) {
        holder = Array.isArray(holder) ? holder[Number(k)] : get(holder, k);
        if (!isMap(holder) && !Array.isArray(holder)) fail(`params: #${c.id} has no \`${key}\``);
    }
    const last = path[path.length - 1];
    if (Array.isArray(holder) && !(Number.isInteger(Number(last)) && Number(last) >= 0 && Number(last) < holder.length)) fail(`params: #${c.id} has no \`${key}\``);
    holder[Array.isArray(holder) ? Number(last) : last] = value;
}

/// The parameters as the document evaluates them now: the active configuration's overrides
/// laid over its own (`document_configuration`'s `params`). What `document_eval`'s overrides
/// are laid over.
function kernelParams(d) {
    return JSON.parse(call(d.kernel, "cadaclysm_blacksmith_document_configuration", d.doc)).params;
}

/// Document `doc`'s configurations: `{ list, active }`, the list as the file writes it
/// (`document_configurations`: `{ name, params, suppressed?, hidden?, label?, ... }`, in
/// document order) and the active one's name, or null for the document as written.
export function configsOf(kernel, doc) {
    const list = JSON.parse(call(kernel, "cadaclysm_blacksmith_document_configurations", doc));
    const active = JSON.parse(call(kernel, "cadaclysm_blacksmith_document_configuration", doc)).name ?? null;
    return { list: list.map((c) => ({ ...c, params: isMap(c.params) ? c.params : {} })), active };
}

/// `{ op: "config", action, name?, to?, param?, values? }`: the document's configurations (the
/// kernel's own: a name and parameter overrides, `configsOf`), one commit each.
///   add     a configuration `name` with the active one's overrides (and its suppressed and
///           hidden maps; none from the document as written), made the active one
///   rename  configuration `name` called `to` (the active name with it)
///   delete  configuration `name` (the document as written, when it was the active one)
///   switch  configuration `name` made the active one (null: the document as written)
///   reset   the active configuration's override of parameter `param` dropped
/// Each writes the `configurations` / `configuration` ops (`Draft.setConfigs`), the keys the
/// forge does not edit (suppressed, hidden, label, material, ...) as they were. `values`: the
/// page fields the change moves, `params`' rows (`writeParams`), and what follows a parameter
/// (a live polygon's sides, a sketch pattern's counts) follows it the same way. Refused, in
/// the forge's words: a name empty or taken, a configuration there is not, a reset with none
/// active or of a parameter it does not change.
function writeConfig(d, cmd) {
    const before = d.params();
    const { list, active } = d.configs();
    const action = get(cmd, "action");
    const known = (name) => {
        if (!list.some((c) => c.name === name)) fail(`config: no configuration ${name}`);
        return name;
    };
    const fresh = (name) => {
        const n = typeof name === "string" ? name.trim() : "";
        if (!n) fail("config: a configuration needs a name");
        if (list.some((c) => c.name === n)) fail(`config: there is a configuration called ${n}`);
        return n;
    };
    switch (action) {
        case "add": {
            const name = fresh(get(cmd, "name"));
            const from = list.find((c) => c.name === active);
            const c = { name, params: clone(from?.params ?? {}) };
            for (const k of ["suppressed", "hidden"]) if (from?.[k] !== undefined) c[k] = clone(from[k]);
            d.setConfigs([...list, c], name);
            break;
        }
        case "rename": {
            const name = known(get(cmd, "name"));
            const to = fresh(get(cmd, "to"));
            d.setConfigs(list.map((c) => (c.name === name ? { ...c, name: to } : c)), active === name ? to : active);
            break;
        }
        case "delete": {
            const name = known(get(cmd, "name"));
            d.setConfigs(list.filter((c) => c.name !== name), active === name ? null : active);
            break;
        }
        case "switch": {
            const name = get(cmd, "name") ?? null;
            d.setConfigs(list, name === null ? null : known(name));
            break;
        }
        case "reset": {
            if (active === null) fail("config: no configuration is active");
            const param = get(cmd, "param");
            const c = list.find((x) => x.name === active);
            if (typeof param !== "string" || !Object.hasOwn(c.params, param)) fail(`config: ${active} does not change ${param}`);
            d.setConfigs(list.map((x) => (x === c ? { ...x, params: Object.fromEntries(Object.entries(x.params).filter(([k]) => k !== param)) } : x)), active);
            break;
        }
        default:
            fail(`config: no action \`${action}\``);
    }
    writeParams(d, { values: orElse(get(cmd, "values"), []) }, before);
}

/// `{ op: "params", set, values }`: parameters set (`set`: name -> a literal, "=expression",
/// or null to remove it) and the page fields they move (`values`: `{ id, key, value?, expr?,
/// instances? }`, each item's field `key` set to the number `value`, its `exprs[key]` to
/// `expr` -- null takes it off -- where given; a pattern re-made with its instances, as `set`
/// re-makes it, `instances` the ids a larger count takes), in one commit: the parameters set
/// first, the items written, the removed parameters last. A row keyed `dim:<record id>` on a
/// sketch sets that record's `expr` only (null takes it off): its value follows its
/// expression. A sketch pattern takes rows `count` (and `count2` when rectangular) and its
/// `copies`, the ids a larger count takes (refused "Pattern 1: fewer `copies` ids than
/// copies"); a polygon's `sides` row is its shape's, following its expression
/// (`followSides`). A `set` moves every live polygon and every sketch pattern whose count
/// reads it, a bad count refused in the forge's words (`followSides`, `followCounts`).
/// No curve and no record value is written for a parameter: the sketch nodes
/// re-solve in the document, and the forge reads them back (`solvedOf`); the sketches a
/// change reaches are checked (`checkSketches`). Refused where a removed parameter is still
/// named by an item's `exprs`, naming the items by their page names; a dimension still naming
/// one is refused by the kernel's validate, in its words.
///
/// `before`: the parameters as they evaluated before the command (a `config` command's, which
/// has changed them by then); the draft's now when not given. Every parameter whose value
/// differs from it moves what reads it, as one `set` does.
function writeParams(d, cmd, given = undefined) {
    const set = orElse(get(cmd, "set"), {});
    if (!isMap(set)) fail("params: `set` is not a map of parameters");
    const rows = orElse(get(cmd, "values"), []);
    if (!Array.isArray(rows)) fail("params: `values` is not a list");
    const before = given ?? d.params();
    const rename = get(cmd, "rename");
    if (rename !== undefined) renameParam(d, rename, set);
    knownNames(d, "params", [...Object.values(set), ...rows.map((row) => get(row, "expr"))], set);
    for (const [name, v] of Object.entries(set)) if (v !== null) d.param(name, kept(v));
    // The names whose value moves: those set, and those a configuration change moved.
    const after = d.params();
    const moved = new Set([...Object.keys(set), ...Object.keys(after).filter((n) => Object.hasOwn(before, n) && JSON.stringify(before[n]) !== JSON.stringify(after[n]))]);
    for (const row of rows) {
        const n = idOf(get(row, "id"));
        if (n === undefined || !d.item(n)) fail(`params: #${n ?? get(row, "id") ?? "?"} is not an item`);
        const key = get(row, "key");
        if (typeof key !== "string" || !key) fail(`params: #${n}: a row without a \`key\``);
        const c = readItem(d, n);
        const dim = /^dim:(0|[1-9][0-9]*)$/.exec(key);
        if (dim) {
            writeDimensionRow(d, n, c, Number(dim[1]), row);
            continue;
        }
        // A sketch pattern's rows are its counts: `count`, and `count2` on a rectangular one.
        const counted = isSketchPattern(d.item(n));
        if (counted && key !== "count" && !(key === "count2" && c.type === "rectangular")) fail(`params: ${nameText(c.name)} has no \`${key}\``);
        // A polygon's `sides` is its shape's.
        const sided = key === "sides" && c.kind === "polygon" && isMap(c.shape);
        if (get(row, "value") !== undefined) {
            const v = num(row.value) ?? fail(`params: #${n} \`${key}\` is not a number`);
            if (sided) c.shape = { ...c.shape, sides: v };
            else setKey(d, c, key, v);
        }
        if (Object.hasOwn(row, "expr")) {
            if (typeof row.expr === "string") checkFollows(d, "params", c, { [key]: row.expr }, d.params(set));
            if (isCurveKind(c.kind)) checkHeldKeys("params", c, { [key]: row.expr });
            c.exprs = mergeExprs(c.exprs, { [key]: row.expr });
        }
        if (isCurveKind(c.kind)) followHeld(d, c, d.params(set));
        // A pattern's instances follow its count: the ids a larger count takes, as `set`'s.
        if (isPattern(d.item(n)) && get(row, "instances") !== undefined) c.instances = idsOf(row.instances);
        if (counted) {
            // its copies' ids, as `sketch_pattern_edit`'s; its counts the expressions' values
            if (get(row, "copies") !== undefined) c.instances = idsOf(row.copies);
            followCounts(d, c);
        }
        if (sided) followSides(d, c);
        writeAny(d, n, c);
    }
    const gone = Object.keys(set).filter((name) => set[name] === null);
    for (const name of gone) {
        const items = d.model.items().map((it) => it.id).filter((n) => d.item(n)).map((n) => readItem(d, n));
        const users = new Set(items.filter((c) => isMap(c.exprs) && Object.values(c.exprs).some((e) => typeof e === "string" && references(e).includes(name))).map((c) => nameText(c.name)));
        if (users.size) fail(`${name} is used by ${[...users].join(", ")}`);
    }
    // A polygon whose sides follow an expression takes its new count (`followSides`): its
    // outline names that many sides of the node.
    if (moved.size) {
        for (const it of d.model.items()) {
            if (it.of !== undefined || !d.item(it.id) || !curveItem(d.item(it.id))) continue;
            const c = readItem(d, it.id, { raw: true });
            if (followSides(d, c)) writeAny(d, it.id, c);
        }
        // A sketch pattern whose count reads a parameter set takes its new count, and its
        // copies follow (`syncCopies`): a larger count needs the rows' `copies`.
        for (const it of d.model.items()) {
            if (it.of !== undefined || !d.item(it.id) || !isSketchPattern(d.item(it.id))) continue;
            const g = readItem(d, it.id, { raw: true });
            const texts = isMap(g.exprs) ? [g.exprs.count, g.exprs.count2] : [];
            const reads = namesRead(texts, d.params());
            if (![...moved].some((name) => reads.has(name))) continue;
            const was = [g.count, g.count2];
            followCounts(d, g);
            if (!same(was, [g.count, g.count2])) writeAny(d, it.id, g);
        }
    }
    const next = d.params(Object.fromEntries(Object.entries(set).map(([name, v]) => [name, v === null ? null : kept(v)])));
    // A field whose parameters now reach a body it did not reach before: checked as if typed.
    if (moved.size) {
        for (const it of d.model.items()) {
            if (it.of !== undefined || !d.item(it.id)) continue;
            const c = readItem(d, it.id);
            for (const [key, text] of exprEntries(c)) {
                if (typeof text !== "string" || JSON.stringify(geometryOf(text, next)) === JSON.stringify(geometryOf(text, before))) continue;
                if (key.startsWith("dim:") || !isDirectKey(c, key)) noGeometry("params", fieldName(c, key), text, next);
                cannotFollow(d, "params", c, text, next);
            }
        }
    }
    checkSketches(d, before, next);
    for (const name of gone) d.param(name, null);
}

/// `params`' `rename: { from, to }`: the kernel's `param_rename` (refused in its words, tried
/// alone first), then the forge's own records -- every item's `exprs` and every sketch
/// record's `expr` -- renamed with `renameIn` (which renames as the kernel does) and written in
/// the same commit. A `set` of either name in the same command is refused.
function renameParam(d, rename, set) {
    const from = get(rename, "from"), to = get(rename, "to");
    if (typeof from !== "string" || typeof to !== "string") fail("params: `rename` takes `from` and `to`, two names");
    for (const name of [from, to]) if (Object.hasOwn(set, name)) fail(`params: a rename and a \`set\` of \`${name}\` in one command`);
    const op = JSON.stringify({ op: "batch", ops: [...d.ops, { op: "param_rename", from, to }] });
    try {
        call(d.kernel, "cadaclysm_blacksmith_document_probe", d.doc, op, "[]");
    } catch (e) {
        fail(`params: ${e.message}`);
    }
    call(d.kernel, "cadaclysm_blacksmith_document_probe_end", d.doc);
    d.renameParam(from, to);
    for (const it of d.model.items()) {
        if (it.of !== undefined || !d.item(it.id)) continue;
        const c = readItem(d, it.id);
        let moved = false;
        const named = (e) => {
            if (typeof e !== "string") return e;
            const r = renameIn(e, from, to);
            if (r !== e) moved = true;
            return r;
        };
        if (isMap(c.exprs)) c.exprs = Object.fromEntries(Object.entries(c.exprs).map(([k, e]) => [k, named(e)]));
        if (Array.isArray(c.constraints)) c.constraints = c.constraints.map((k) => (isMap(k) && typeof k.expr === "string" ? { ...k, expr: named(k.expr) } : k));
        // A direct field reads back off its node, which the kernel renamed: its meta copy is stale.
        const stored = d.node(headId(it.id))?.meta?.forge?.exprs;
        if (moved || (isMap(stored) && !same(stored, c.exprs))) writeAny(d, it.id, c);
    }
}

/// A `params` row `dim:<id>` on sketch `n` (its fields `c`): record `id`'s `expr` set, or
/// taken off by a null; a `value` is refused (it follows the expression). The row writes the
/// record; the sketch's node follows it (`writeSketchNodes`).
function writeDimensionRow(d, n, c, id, row) {
    if (!isSketch(d.item(n))) fail(`params: #${n} is not a sketch`);
    if (get(row, "value") !== undefined) fail("params: a dimension's value follows its expression");
    const list = Array.isArray(c.constraints) ? c.constraints : [];
    const at = list.findIndex((k) => isMap(k) && k.id === id);
    if (at < 0) fail(`params: ${nameText(c.name)} has no dimension ${id}`);
    const k = clone(list[at]);
    if (Object.hasOwn(row, "expr")) {
        if (row.expr === null) delete k.expr;
        else k.expr = clone(row.expr);
    }
    c.constraints = list.map((x, i) => (i === at ? k : clone(x)));
    writeItem(d, n, c);
}

/// The names the expressions `texts` read, through the parameters of `params` (`{ name:
/// literal or "=expr" }`) they read, however deep.
function namesRead(texts, params) {
    const out = new Set(), todo = [...texts];
    while (todo.length) {
        const t = todo.pop();
        if (typeof t !== "string" || !t.startsWith("=")) continue;
        for (const name of references(t)) {
            if (out.has(name)) continue;
            out.add(name);
            if (Object.hasOwn(params, name)) todo.push(params[name]);
        }
    }
    return out;
}

/// The extent of the curves `curves` (the larger side of the box of their sketch entities).
function extentOf(kernel, curves) {
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    const grow = (x, y, r = 0) => { lo = [Math.min(lo[0], x - r), Math.min(lo[1], y - r)]; hi = [Math.max(hi[0], x + r), Math.max(hi[1], y + r)]; };
    for (const c of curves) {
        let got;
        try {
            got = curveEntities(kernel, c);
        } catch {
            continue;
        }
        const at = new Map(got.entities.filter((e) => e.point).map((e) => [e.id, e.point]));
        for (const e of got.entities) {
            if (e.point) grow(...e.point);
            else if (e.circle) grow(...at.get(e.circle[0]), e.circle[1]);
        }
    }
    return Number.isFinite(lo[0]) ? Math.max(hi[0] - lo[0], hi[1] - lo[1]) : 0;
}

/// The parameter check of a `params` command (parameters `before` -> `next`): each sketch
/// whose node's expressions read a parameter the command changes is built at both
/// (`solvedOf`). The session at the new values must apply exactly the records the one at the
/// old values applied, else refused naming the first record that differs ("Sketch 1 ›
/// diameter 3 = -4: a radius or a diameter must be positive"); no plain curve on it may move
/// beyond 1e-9 of the sketch's extent ("plate_r moves Ellipse 1, which cannot follow a
/// parameter"); and its head joins `d.sketchesWritten`, so the guard probes its node too. A
/// sketch reading a parameter the command removes is the kernel's validate's to refuse. An
/// expression that does not evaluate is refused "<label>: <error>".
function checkSketches(d, before, next) {
    const changed = [...new Set([...Object.keys(before), ...Object.keys(next)])].filter((name) => JSON.stringify(before[name]) !== JSON.stringify(next[name]));
    if (!changed.length) return;
    const now = kernelParams(d);
    for (const it of d.model.items()) {
        if (it.of !== undefined || !isSketch(it) || !d.item(it.id)) continue;
        const s = it.id, head = d.node(headId(s));
        if (head?.kind !== "sketch" || !holdsExpr(head)) continue;
        const c = readItem(d, s, { raw: true });
        const links = (Array.isArray(c.constraints) ? c.constraints : []).filter(isLink);
        const heldOn = curvesOnSketch(d, s, true).filter((x) => isCurveKind(x.kind) && heldFields(x).length);
        const reads = namesRead([...links.map((k) => k.expr), ...heldOn.flatMap((x) => heldFields(x).map((h) => h.text))], { ...before, ...next });
        const hit = changed.filter((name) => reads.has(name));
        if (!hit.length || hit.some((name) => !Object.hasOwn(next, name))) continue;
        const got = evalAll(d.kernel, d.doc, links.map((k) => k.expr), overridesFor(now, next));
        links.forEach((k, i) => { if (got[i].error !== undefined) fail(`${dimLabel(c, k)}: ${got[i].error}`); });
        for (const x of heldOn) followHeld(d, { ...x }, next);
        const was = solvedOf(d, s, before), is = solvedOf(d, s, next);
        if (!was || !is) continue;
        const shown = new Map(links.map((k, i) => [k.id, Math.round(got[i].value * 1000) / 1000]));
        const k = is.records.find((x) => was.applied.includes(x.id) !== is.applied.includes(x.id));
        if (k) {
            const text = is.refused.find((r) => r.id === k.id)?.text ?? "the sketch does not solve";
            fail(`${dimLabel(c, k)}${shown.has(k.id) ? ` = ${shown.get(k.id)}` : ""}: ${text}`);
        }
        const tol = 1e-9 * Math.max(1, extentOf(d.kernel, is.curves));
        for (const x of is.curves) {
            if (isSwitched(d.node(headId(x.id)))) continue;
            const a = curveEntities(d.kernel, { ...x, shape: was.shapes.get(x.id) ?? x.shape }).entities;
            const b = curveEntities(d.kernel, { ...x, shape: is.shapes.get(x.id) ?? x.shape }).entities;
            const moved = a.some((e, i) => e.point && Math.hypot(e.point[0] - b[i].point[0], e.point[1] - b[i].point[1]) > tol);
            if (moved) fail(`${hit[0]} moves ${curveName(x)}, which cannot follow a parameter`);
        }
        d.sketchesWritten ??= new Set();
        d.sketchLists ??= new Map();
        d.sketchesWritten.add(headId(s));
        d.sketchLists.set(s, { lists: is.lists, curves: is.curves, records: is.records });
        // A rounded rectangle's corner points move with its radius: the node's positions at the
        // new values, else the kernel's solve, started where they were, slides its free corners.
        if (is.curves.some((x) => cornerRadius(x)) && !same(head.entities, is.lists.entities)) d.set(headId(s), { entities: is.lists.entities });
    }
}

/// Every name the expressions `texts` refer to is a parameter the document has, one `set`
/// gives it (`set`: a command's map, a null taking one away), or a node: refused in so many
/// words otherwise. Without it the kernel refuses the node the text is written into, and the
/// command's retry makes its item a stand-in.
function knownNames(d, op, texts, set = {}) {
    const exprs = texts.filter((e) => typeof e === "string" && e.startsWith("="));
    if (!exprs.length) return;
    const have = new Set(Object.keys(d.params(set)));
    for (const e of exprs) for (const name of references(e)) if (!have.has(name) && !d.has(name)) fail(`${op}: \`${name}\` is not a parameter`);
}

/// A dimension record as messages name it: "Sketch 1 › diameter 3".
const dimLabel = (c, k) => `${nameText(c.name)} › ${String(get(k, "kind")).replace(/_/g, " ")} ${get(k, "id")}`;

/// Sketch `c`'s records' expressions checked where they are written (`sketchClass.write`):
/// each record that differs from the one with its id the model's head holds (absent counts
/// as different) and has an `expr` must be a dimension that drives, its text beginning "=",
/// every name in it known (`knownNames`). A record the command leaves as it was is not
/// checked again, so another client's dangling name blocks no unrelated edit.
function checkRecordExprs(d, op, n, c) {
    if (!Array.isArray(c.constraints)) return;
    const stored = d.model.node(headId(n))?.forge_constraints;
    const before = new Map((Array.isArray(stored) ? stored : []).filter(isMap).map((k) => [k.id, k]));
    const texts = [];
    for (const k of c.constraints) {
        if (!isMap(k) || !Object.hasOwn(k, "expr")) continue;
        if (before.has(k.id) && same(before.get(k.id), k)) continue;
        if (!DIMENSIONS.has(k.kind)) fail(`${op}: ${dimLabel(c, k)} is not a dimension: it takes no expression`);
        if (k.driving === false) fail(`${op}: ${dimLabel(c, k)} is driven: a driven dimension takes no expression`);
        if (typeof k.expr !== "string" || !k.expr.startsWith("=")) fail(`${op}: ${dimLabel(c, k)}: an expression begins with =`);
        noGeometry(op, dimLabel(c, k), k.expr, d.params());
        texts.push(k.expr);
    }
    knownNames(d, op, texts);
}

/// A forge-resolved field (`label`) may not read geometry: refused naming the path.
function noGeometry(op, label, text, params) {
    const [path] = geometryOf(text, params);
    if (path !== undefined) fail(`${op}: ${label} follows parameters, not a body (${path})`);
}

/// Whether `key` of item `c` is a direct field: one node field the document keeps live.
export const isDirectKey = (c, key) => get(get(DIRECT, c.kind), key) !== undefined || (classOf(c.kind) === "body" && get(PLACE_DIRECT, key) !== undefined);

/// The page's row labels of the quick solids' `dims` (forge.js `DIMS`).
const DIM_LABELS = { box: ["width", "depth", "height"], cylinder: ["radius", "height"], sphere: ["radius"], cone: ["radius", "height"], pyramid: ["sides", "radius", "height"],
    torus: ["radius", "tube"], coil: ["radius", "wire", "pitch", "turns"], pipe: ["radius", "wall"] };

/// A field as messages name it, as the page does: "Box 1 width", "Top plate Z",
/// "Sketch 1 › diameter 3".
function fieldName(c, key) {
    const dim = /^dim:(\d+)$/.exec(key);
    if (dim) return dimLabel(c, (Array.isArray(c.constraints) ? c.constraints : []).find((k) => isMap(k) && k.id === Number(dim[1])) ?? { kind: "dimension", id: Number(dim[1]) });
    if (key.startsWith("shape.")) return `${nameText(c.name)} ${fieldLabel(key)}`;
    const m = /^dims\.(\d+)$/.exec(key), turn = /^place\.turn\.(\d)$/.exec(key);
    const label = (m && DIM_LABELS[c.kind]?.[Number(m[1])]) ?? (turn ? `turn ${"XYZ"[Number(turn[1])]}°` : key === "transform.scale" ? "scale" : key);
    return `${nameText(c.name)} ${label}`;
}

/// Item `c`'s expressions `exprs` (key -> text) checked before they are written: a
/// forge-resolved one reads no body (`noGeometry`), and none follows a body that is `c`
/// itself or is built from it (`cannotFollow`).
function checkFollows(d, op, c, exprs, params) {
    for (const [key, text] of Object.entries(exprs ?? {})) {
        if (typeof text !== "string") continue;
        if (!isDirectKey(c, key)) noGeometry(op, fieldName(c, key), text, params);
        cannotFollow(d, op, c, text, params);
    }
}

/// Item `c` may not follow a body that is itself, or one whose nodes read any of its nodes
/// (the kernel's cycle, said before anything is written, in names).
function cannotFollow(d, op, c, text, params) {
    for (const path of geometryOf(text, params)) {
        const head = path.split(".")[0];
        const t = ownerOf(head);
        if (t === undefined) continue;
        if (t === c.id) fail(`${op}: ${nameText(c.name)} cannot follow itself`);
        if (d.model.node(head) === undefined) continue;
        const inputs = JSON.parse(call(d.kernel, "cadaclysm_blacksmith_document_inputs", d.doc, head, true));
        if (inputs.some((x) => ownerOf(x) === c.id)) {
            const it = d.item(t);
            const name = it ? nameText(readItem(d, t).name) : head;
            fail(`${op}: ${name} is built from ${nameText(c.name)}: ${nameText(c.name)} cannot follow it`);
        }
    }
}

/// Every forge expression of item `c`, as [key, text]: its `exprs`, then a sketch's records'
/// (`dim:<id>`).
function exprEntries(c) {
    const out = isMap(c.exprs) ? Object.entries(c.exprs) : [];
    if (Array.isArray(c.constraints)) for (const k of c.constraints) if (isMap(k) && typeof k.expr === "string") out.push([`dim:${k.id}`, k.expr]);
    return out;
}

/// `exprs` with `patch`'s keys over it, a null one taken out; undefined when none is left
/// (`patch` null: none).
function mergeExprs(cur, patch) {
    if (patch === null) return undefined;
    const out = isMap(cur) ? { ...cur } : {};
    if (isMap(patch)) for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined) delete out[k];
        else out[k] = clone(v);
    }
    return Object.keys(out).length ? out : undefined;
}

/// A made body (and a held one placed on the page): its nodes, its head's meta every page
/// field the nodes do not give back.
const bodyClass = {
    read(d, n, head) {
        const mf = head.meta?.forge ?? {};
        const out = { id: n, name: head.name, kind: mf.kind, ...bodyHeld((id) => wasNode(d.node(id)), n, head, mf.kind) };
        for (const [k, v] of Object.entries(mf)) if (k !== "kind") out[k] = clone(v);
        // A loft's sections keep their loops in their own profile nodes.
        if (isMap(out.to)) {
            const l = wasNode(d.node(helperId(n, "to")));
            const loops = l?.kind === "profile.from_curves" ? loopsOfNode(l) : undefined;
            if (loops && Array.isArray(out.to.loops)) out.to.loops = loops;
        }
        if (Array.isArray(out.via)) out.via.forEach((v, k) => {
            const l = wasNode(d.node(helperId(n, `via${k}`)));
            const loops = l?.kind === "profile.from_curves" ? loopsOfNode(l) : undefined;
            if (loops && isMap(v) && Array.isArray(v.loops)) v.loops = loops;
        });
        out.hidden = head.hidden === true;
        return out;
    },
    write(d, n, c, pending) {
        let nodes;
        const mark = pending.length;
        try {
            nodes = bodyNodes(d, n, c, pending);
        } catch (e) {
            if (!(e instanceof Refuse)) throw e;
            pending.length = mark;
            return [standIn(n, c, bodyIsSheet(c) ? "sheet" : "solid", e.message)];
        }
        applyExprs(d, nodes, c);
        const head = nodes[nodes.length - 1];
        if (typeof c.name === "string") head.name = c.name;
        if (c.hidden === true) head.hidden = true;
        const byId = new Map(nodes.map((x) => [x.id, x]));
        const held = bodyHeld((id) => byId.get(id), n, head, c.kind);
        const mf = { kind: c.kind };
        for (const [k, v] of Object.entries(c)) if (v !== undefined && ![...OWN, "kind"].includes(k) && !same(held[k], v)) mf[k] = clone(v);
        head.meta = { forge: mf };
        return nodes;
    },
};

/// Item classes by the page's kind: each `{ read(d, n, head), write(d, n, fields, pending) }`.
/// The body verbs (5.3c) add their kinds to the body class.
export const ITEM_CLASSES = { curve: curveClass, sketch: sketchClass, held: heldClass, body: bodyClass, pattern: patternClass, sketch_pattern: sketchPatternClass };

/// The class name of a page kind. A live sketch pattern's copy (`pattern_copy`) is a curve:
/// the curve class reads and writes it as `patternCopyClass` says.
export function classOf(kind) {
    if (kind === "sketch") return "sketch";
    if (kind === "held_profile") return "held";
    if (kind === "pattern") return "pattern";
    if (kind === "sketch_pattern") return "sketch_pattern";
    if (isBodyKind(kind)) return "body";
    if (kind === "image") return "image";
    return "curve";
}

function classFor(kind) {
    const name = classOf(kind);
    return ITEM_CLASSES[name] ?? fail(`a ${kind} item is not on the document`);
}

/// The stand-in for item `n` (fields `c`): `value.unresolved` of `type`, failing with `why`.
function standIn(n, c, type, why) {
    const head = headOf(n, "value.unresolved", c);
    Object.assign(head, { type, why });
    const mf = {};
    for (const [k, v] of Object.entries(c)) if (v !== undefined && !OWN.includes(k)) mf[k] = clone(v);
    head.meta = { forge: mf };
    return head;
}

const standInType = (c) => (c.kind === "sketch" ? "sketch" : c.kind === "pattern" ? "solid" : c.kind === "sketch_pattern" ? "number" : classOf(c.kind) === "curve" ? "curve" : c.kind === "held_profile" ? "profile" : bodyIsSheet(c) ? "sheet" : "solid");

/// The readback's sessions, per model: `{ revision, map: key -> solvedOf's answer }`, dropped
/// when the model's revision moves (`Model.refresh`).
const SOLVED = new WeakMap();

/// What sketch `s`'s node solves at the parameters `params` (the draft's when not given), as
/// the forge reads it back: where the node's `constraints` hold an "=" value, each record
/// with an expression at its value (`dimensionValue` of `evalAll`, `params` laid over the
/// document's: `overridesFor`), and the shapes `writeBack` gives from `buildModel` of the
/// sketch at those values over its curves read raw -- the same records in the same order from
/// the same start as the node, so the node's solve. `{ values: record id -> value, shapes:
/// curve id -> shape, applied: [record id], refused: [{ id, text }], lists, curves, records }`,
/// or null: no expression, or one that does not evaluate (another client's `=ghost`), or a
/// session that cannot be built -- the raw shapes and stored values stand. One session per
/// sketch per change (`SOLVED`), freed at once.
function solvedOf(d, s, params = undefined) {
    const head = d.node(headId(s));
    if (head?.kind !== "sketch" || !holdsExpr(head)) return null;
    const sketch = readItem(d, s, { raw: true });
    const records = (Array.isArray(sketch.constraints) ? sketch.constraints : []).filter(isMap);
    const links = records.filter(isLink);
    const held = curvesOnSketch(d, s, true).filter((c) => isCurveKind(c.kind) && !isCopyFields(c));
    if (!links.length && !countsExpr(head) && !held.some((c) => heldFields(c).length)) return null;
    let got = [];
    if (links.length) try {
        const now = kernelParams(d);
        got = evalAll(d.kernel, d.doc, links.map((k) => k.expr), overridesFor(now, params ?? d.params()));
    } catch {
        return null;
    }
    if (got.some((g) => g.error !== undefined || typeof g.value !== "number")) return null;
    const values = new Map(links.map((k, i) => [k.id, dimensionValue(k.kind, got[i].value)]));
    const live = liveFeatures(d, s, params);
    let atParams;
    try {
        atParams = heldCurves(d, held, params);
    } catch {
        return null;
    }
    const curves = sidedCurves(atParams, live.features);
    const key = JSON.stringify([head, curves.map((c) => d.node(headId(c.id))), curves.map((c) => (heldFields(c).length ? c.shape : 0)), [...values], live.features, [...live.exprs]]);
    let cache = SOLVED.get(d.model);
    if (cache?.revision !== d.model.revision) SOLVED.set(d.model, (cache = { revision: d.model.revision, map: new Map() }));
    if (cache.map.has(key)) return cache.map.get(key);
    let out = null;
    try {
        const at = records.map((k) => (values.has(k.id) ? { ...k, value: values.get(k.id) } : k));
        const m = buildModel(d.kernel, { ...sketch, constraints: at }, curves, { features: live.features });
        try {
            // a held curve at its fields' values, then what the solve moved
            const shapes = new Map(curves.filter((c) => heldFields(c).length).map((c) => [c.id, c.shape]));
            for (const x of writeBack(d.kernel, m, new Map(curves.map((c) => [c.id, c])))) shapes.set(x.id, x.shape);
            // a live pattern's copies: each copy item at its copy's solved shape
            for (const g of live.groups) {
                const inst = idsOf(readItem(d, g, { raw: true }).instances);
                featureCopies(d.kernel, m, g).forEach((cp, k) => { if (inst[k] !== undefined) shapes.set(inst[k], cp.shape); });
            }
            out = {
                values, curves, records: at, shapes,
                applied: m.applied.filter((id) => m.kernelOf.has(id)),
                refused: m.refused.filter((r) => r.id !== null).map((r) => ({ id: r.id, text: r.collapse ? String(r.error).replace(/^constraint \d+: /, "") : refusalOf(m, at, r.error) })),
                lists: sketchLists(m, curves, at, { w: d.kernel, exprs: live.exprs }),
            };
        } finally {
            freeModel(d.kernel, m);
        }
    } catch {
        out = null;
    }
    cache.map.set(key, out);
    return out;
}
/// Whether a sketch node's `constraints` hold an "=" value, or its `features` a count that
/// follows an expression (a live pattern's `count` / `count2`, a polygon's sides).
const isText = (v) => typeof v === "string" && v.startsWith("=");
const countsExpr = (head) => Array.isArray(head.features) && head.features.some((f) => isMap(f) && (isText(f.count) || isText(f.count2)));
const holdsExpr = (head) => (Array.isArray(head.constraints) && head.constraints.some((k) => isMap(k) && isText(k.value))) || countsExpr(head) || entitiesExpr(head);
/// Whether a sketch node's entities hold a number's "=text" (a curve field typed as an expression).
const entitiesExpr = (head) => Array.isArray(head.entities) && head.entities.some((e) => isMap(e) && ((Array.isArray(e.point) && e.point.some(isText)) || (Array.isArray(e.circle) && isText(e.circle[1]))));
/// A record whose expression gives its value: a driving dimension with an `expr`.
const isLink = (k) => isMap(k) && typeof k.expr === "string" && DIMENSIONS.has(k.kind) && k.driving !== false;

/// Item `c` (read off head `head`) as the sketch node solves it (`solvedOf`): a sketch's
/// records at their values, a switched curve at its solved shape. Plain curves are never
/// overlaid: their nodes do not follow.
function readBack(d, n, head, c) {
    if (c.kind === "sketch") {
        const got = Array.isArray(c.constraints) ? solvedOf(d, n) : null;
        if (got) c.constraints = c.constraints.map((k) => (isMap(k) && got.values.has(k.id) ? { ...k, value: got.values.get(k.id) } : k));
    } else if (isSwitched(head) && typeof c.plane === "number") {
        const shape = solvedOf(d, c.plane)?.shapes.get(n);
        if (shape) c.shape = clone(shape);
    } else if (c.kind === "sketch_pattern" && typeof c.plane === "number" && !d.over.size) {
        // the document refusing its sketch over this pattern (a count gone bad elsewhere):
        // the document's words, in the forge's
        const why = sketchError(d, c.plane);
        if (why === undefined) return;
        const items = liveFeatures(d, c.plane).features.map((f) => f.item);
        if (featureNamed(why).some((j) => items[j] === n)) c.error = featureWords(d, items, why);
    }
}

/// The document's error on sketch `s`'s node as the model has it (the cheap evaluation, one
/// per model revision), without its "i<n>: "; undefined where it evaluates.
const STATUSES = new WeakMap();
function sketchError(d, s) {
    let got = STATUSES.get(d.model);
    if (got?.revision !== d.model.revision) {
        let list = [];
        try {
            list = JSON.parse(call(d.kernel, "cadaclysm_blacksmith_document_evaluate", d.doc, true));
        } catch {
            list = [];
        }
        STATUSES.set(d.model, (got = { revision: d.model.revision, map: new Map(list.map((x) => [x.id, x])) }));
    }
    const st = got.map.get(headId(s));
    return st?.state === "error" ? String(st.error ?? "").replace(new RegExp(`^${headId(s)}: `), "") : undefined;
}

/// The kernel's feature words ("circular pattern 0", "rectangular pattern 1", "polygon 2":
/// the node's feature index) in a text: the indices named.
const FEATURE_WORDS = /\b(?:circular pattern|rectangular pattern|polygon) (\d+)\b/g;
const featureNamed = (text) => [...String(text).matchAll(FEATURE_WORDS)].map((m) => Number(m[1]));
/// Text with each feature the kernel names as its item's name (`items`: the node's features'
/// items, in order), as Decision 5 says.
function featureWords(d, items, text) {
    return String(text).replace(FEATURE_WORDS, (m, j) => {
        const n = items[Number(j)];
        return n !== undefined && d.item(n) ? nameText(readItem(d, n, { raw: true }).name) : m;
    });
}

/// Item `n`'s page fields, read off its nodes as the draft has them. A held item with no
/// head of its own reads off its held node. A sketch whose node holds an expression, and a
/// curve read off such a node, read what the node solves (`readBack`); `raw`: as the nodes
/// hold them.
export function readItem(d, n, { raw = false } = {}) {
    let head = d.node(headId(n));
    if (!head) {
        const it = d.item(n);
        if (it?.of === undefined) fail(`#${n} is not an item`);
        const out = { id: n, name: it.name, kind: it.kind, node: it.node };
        if (it.of === "sheet") out.sheet = true;
        out.hidden = it.head.hidden === true;
        return out;
    }
    if (head.kind === "value.unresolved") {
        // Stood in for what it read going: read as the node it was.
        if (!isMap(head.meta?.forge?.was)) return readStandIn(n, head);
        head = wasNode(head);
    }
    const mf = head.meta?.forge ?? {};
    const kind = typeof mf.kind === "string" ? mf.kind : (PAGE_CURVE_KINDS[head.kind] ?? "");
    const out = classFor(kind).read(d, n, head);
    if (head === d.node(headId(n))) directExprs(d, n, out);
    if (!raw) readBack(d, n, head, out);
    return out;
}

/// Item `c`'s (read off item `n`'s nodes) direct expressions taken from the node fields that
/// hold them (`DIRECT`): a field holding an "=" text is the key's expression, whatever the
/// meta says -- a rename by another client (a script's `param_rename`) rewrites the node, not
/// the meta. A body's X / Y / Z come out of `applyExprs`' `=(text) - k` (`inverseOfPlaced`);
/// one that does not read as that keeps the meta's. A field holding a number leaves the
/// meta's text (a forge-resolved key, or none).
function directExprs(d, n, c) {
    const table = get(DIRECT, c.kind);
    const body = classOf(c.kind) === "body";
    if (!table && !body) return;
    const nodes = d.nodesOf(n).map((id) => d.node(id)).filter(Boolean);
    const keys = new Set([...Object.keys(table ?? {}), ...(body ? Object.keys(PLACE_DIRECT) : [])]);
    const found = {};
    const isText = (v) => typeof v === "string" && v.startsWith("=");
    for (const key of keys) {
        if (body && Object.hasOwn(PLACE_KEYS, key) && get(table, key) === undefined) {
            // X / Y / Z: the plane's point is k; where it cannot be had here (no geometry), a
            // text in the wrapper's form is taken as the wrapper.
            const v = placedOf(nodes)?.by?.[PLACE_KEYS[key]];
            if (!isText(v)) continue;
            let k;
            try {
                k = worldPivotOf(d, c, headId(c.id))[PLACE_KEYS[key]];
            } catch {
                k = undefined;
            }
            const text = k === undefined ? (inverseOfPlaced(v) ?? v) : k ? inverseOfPlaced(v, k) : v;
            if (text !== undefined) found[key] = text;
            continue;
        }
        const to = get(table, key) ?? (body ? get(PLACE_DIRECT, key) : undefined);
        let target;
        try {
            target = to?.(nodes, c, d);
        } catch {
            target = undefined;
        }
        if (!target) continue;
        const [nd, path] = target;
        const v = path.reduce((x, p) => x?.[p], nd);
        if (isText(v)) found[key] = v;
    }
    if (!Object.keys(found).length) return;
    c.exprs = { ...(isMap(c.exprs) ? c.exprs : {}), ...found };
}

/// `=(text) - k` (`=(text) + |k|` for a negative k) as `applyExprs` writes it, back to
/// `=text`; undefined for anything else. With no `k`, any number in that form.
export function inverseOfPlaced(written, k) {
    const m = typeof written === "string" ? /^=\((.*)\) ([+-]) (\S+)$/s.exec(written) : null;
    if (!m) return undefined;
    if (k !== undefined && (m[2] !== (k < 0 ? "+" : "-") || m[3] !== `${Math.abs(k)}`)) return undefined;
    return `=${m[1]}`;
}

/// The fields `set` takes to turn node `cur` into `want` (a field gone is `null`).
function fieldsDiff(cur, want) {
    const out = {};
    for (const [k, v] of Object.entries(want)) {
        if (k === "id" || k === "kind") continue;
        if (k === "hidden") continue;
        if (!same(cur[k], v)) out[k] = clone(v);
    }
    for (const k of Object.keys(cur)) if (!["id", "kind", "hidden"].includes(k) && want[k] === undefined && cur[k] !== undefined) out[k] = null;
    if ((cur.hidden === true) !== (want.hidden === true)) out.hidden = want.hidden === true;
    return out;
}

/// Item `n` written as `fields` asks: its class's nodes, the ops between those and the
/// nodes the item has. A new item's nodes go at `at` (the end when not given); a node of
/// it the item lacks goes before its first node there is. Another app's keys in a node's
/// `meta` are kept.
export function writeItem(d, n, fields, at) {
    const c = { ...fields, id: n };
    const pending = [];
    const want = d.broken.has(n) ? [standIn(n, c, standInType(c), d.broken.get(n))] : classFor(c.kind).write(d, n, c, pending);
    const have = d.nodesOf(n);
    const wanted = new Set(want.map((x) => x.id));
    for (const id of have) if (!wanted.has(id)) d.remove(id);
    const first = have.find((id) => wanted.has(id));
    let pos = first !== undefined ? d.index(first) : (at ?? d.order.length);
    for (const nd of pending) d.add(nd, pos++);
    for (const nd of want) {
        const cur = d.node(nd.id);
        if (cur) {
            const others = isMap(cur.meta) ? Object.fromEntries(Object.entries(cur.meta).filter(([k]) => k !== "forge")) : {};
            if (Object.keys(others).length) nd.meta = { ...others, ...(nd.meta ?? {}) };
            if (cur.kind !== nd.kind) d.replace(nd.id, nd);
            else {
                const diff = fieldsDiff(cur, nd);
                if (Object.keys(diff).length) d.set(nd.id, diff);
            }
            pos = d.index(nd.id) + 1;
        } else d.add(nd, pos++);
    }
}

/// The verbs that read a face item (press, refillet, rechamfer, remove).
const FACE_READERS = ["press", "refillet", "rechamfer", "remove"];

/// The items whose nodes hold a copy of a value of another item (see the header's Copies):
/// a trim (its split's direction), a split (a curve cutter's plane), the face readers, a
/// feature pattern (its feature's target and tool).
const COPIERS = ["trim", "split", ...FACE_READERS, "pattern_feature"];

/// Every item that copies a value of an item this command wrote, written again from its
/// own fields, so the copy is what its source now gives (the diff emits nothing where it
/// is): the copiers reading a written item's nodes, at any depth (`document_readers`,
/// transitive: a trim reads its curve's sketch's frame through the curve), and the face
/// readers whose parts name a face item written or gone (no node input carries a face
/// item's body and reference), and the feature patterns whose part is a cut or a join written
/// (their node copies its target and tool). An item gone is its node readers' to
/// `orphanReaders`; one
/// reading only its own nodes is not its own copier. What this writes is a source in turn,
/// until nothing more moves. `d.copied` keeps the sources done.
function rewriteCopies(d) {
    d.copied ??= new Set();
    for (;;) {
        const sources = [...d.written].filter((n) => !d.copied.has(n));
        if (!sources.length) return;
        const targets = new Set();
        let faces = false;
        for (const n of sources) {
            d.copied.add(n);
            const it = d.model.item(n);
            if (["face", "cut", "join"].includes((d.item(n) ?? it)?.kind)) faces = true;
            if (!it || !d.item(n)) continue;
            const ids = it.of !== undefined ? [it.node] : [it.head.id, ...it.helpers.map((h) => h.id)];
            for (const id of ids) {
                for (const r of d.readers(id, true)) {
                    const y = ownerOf(r);
                    if (y !== undefined && y !== n) targets.add(y);
                }
            }
        }
        if (faces) {
            for (const it of d.model.items()) {
                if (![...FACE_READERS, "pattern_feature"].includes(it.kind) || !d.has(headId(it.id))) continue;
                const c = readItem(d, it.id);
                if (Array.isArray(c.parts) && c.parts.some((p) => sources.includes(p))) targets.add(it.id);
            }
        }
        for (const y of targets) {
            const it = d.item(y);
            if (!it || it.of !== undefined || !COPIERS.includes(it.kind) || !d.has(headId(y))) continue;
            writeItem(d, y, readItem(d, y));
        }
    }
}

// ---------------------------------------------------------------------------------
// Profile loops and readers.

/// The loops a `profile.from_curves` node reads, as item ids; undefined where a curve is not
/// an item's head or `per_loop` does not add up.
function loopsOfNode(nd) {
    const ids = Array.isArray(nd.curves) ? nd.curves.map(itemOfId) : undefined;
    if (!ids || ids.includes(undefined)) return undefined;
    const per = Array.isArray(nd.per_loop) ? nd.per_loop : [ids.length];
    if (per.reduce((a, b) => a + b, 0) !== ids.length) return undefined;
    let at = 0;
    return per.map((k) => { at += k; return ids.slice(at - k, at); });
}

/// Every profile loop that reads one of curve items `curves` rewritten by `rewrite` (the
/// page's `rewriteLoops`).
function rewriteLoops(d, curves, rewrite) {
    const seen = new Set();
    for (const c of curves) {
        for (const r of d.readers(headId(c))) {
            if (seen.has(r)) continue;
            seen.add(r);
            const nd = d.node(r);
            if (nd?.kind !== "profile.from_curves") continue;
            const loops = loopsOfNode(nd);
            if (!loops) continue;
            const next = rewrite(loops);
            if (same(next, loops)) continue;
            const fields = { curves: next.flat().map(headId) };
            if (nd.per_loop !== undefined || next.length !== 1) fields.per_loop = next.map((l) => l.length);
            d.set(r, fields);
        }
    }
}

/// forge's old recipe.js `loopsWithArc`.
function loopsWithArc(loops, a, b, arc) {
    return loops.map((l) => {
        const ia = l.indexOf(a), ib = l.indexOf(b);
        if (ia < 0 || ib < 0) return l;
        const n = l.length, out = l.slice();
        if (ib === ia + 1 || (ia === n - 1 && ib === 0)) out.splice(ia + 1, 0, arc);
        else if (ia === ib + 1 || (ib === n - 1 && ia === 0)) out.splice(ib + 1, 0, arc);
        else out.splice(ia + 1, 0, arc);
        return out;
    });
}

/// forge's old recipe.js `loopsMerged`.
function loopsMerged(loops, ids, into) {
    return loops.map((l) => {
        if (!l.some((x) => ids.includes(x))) return l;
        const out = [];
        let placed = false;
        for (const id of l) {
            if (!ids.includes(id)) out.push(id);
            else if (!placed) { out.push(into); placed = true; }
        }
        return out;
    });
}

/// forge's old recipe.js `loopsExploded`.
const loopsExploded = (loops, id, pieces) => loops.map((l) => (l.includes(id) ? l.flatMap((k) => (k === id ? pieces.slice() : [k])) : l));

/// Whether literal `v` names one of `ids` anywhere.
function names(v, ids) {
    if (typeof v === "string") return ids.has(v);
    if (Array.isArray(v)) return v.some((x) => names(x, ids));
    if (isMap(v)) return Object.values(v).some((x) => names(x, ids));
    return false;
}
const fieldsNaming = (nd, ids) => Object.entries(nd).some(([k, v]) => !["id", "kind", "name", "hidden", "meta"].includes(k) && names(v, ids));

/// A node's output type as `value.unresolved` names it.
function outputType(d, nd, depth = 0) {
    const kind = kindsOf(d.kernel).get(nd.kind);
    const out = kind?.output;
    const CHOICES = ["solid", "sheet", "body", "curve", "profile", "sketch", "frame", "number", "record"];
    if (typeof out === "string") {
        if (CHOICES.includes(out)) return out;
        if (out === "profiles") return "profile";
        if (out === "value" && nd.kind === "value.unresolved") return nd.type ?? "solid";
        return "record";
    }
    if (isMap(out) && typeof out.like === "string" && depth < 64) {
        const from = d.node(nd[out.like]);
        return from ? outputType(d, from, depth + 1) : "solid";
    }
    return "solid";
}

/// The words for what went: "curve #1", "sketch #2", "body #3", "node `x`".
function whatOf(d, id) {
    const n = ownerOf(id);
    if (n === undefined) return isFacePlaneId(id) ? `face plane \`${id}\`` : `node \`${id}\``;
    const it = d.model.item(n);
    return `${isSketch(it) ? "sketch" : isBody(it) ? "body" : curveItem(it) ? "curve" : "item"} #${n}`;
}

/// Every node outside `gone` that still reads one of `gone` (removed by this command) made
/// whole again: see the header's Readers.
function orphanReaders(d, gone) {
    const set = new Set(gone);
    const done = new Set();
    for (const g of gone) {
        for (const r of d.readers(g)) {
            if (set.has(r) || done.has(r)) continue;
            const nd = d.node(r);
            if (!nd || !fieldsNaming(nd, set)) continue;
            done.add(r);
            const n = ownerOf(r);
            const it = n === undefined ? undefined : d.item(n);
            if (it && it.of === undefined && (isSketch(it) || (isCurve(it) && !isHeldProfile(it))) && nd.kind !== "value.unresolved") {
                writeItem(d, n, readItem(d, n));   // its plane or its frame falls back
                continue;
            }
            const went = [...set].find((id) => names(Object.fromEntries(Object.entries(nd).filter(([k]) => !["id", "kind", "name", "hidden", "meta"].includes(k))), new Set([id])));
            const was = Object.fromEntries(Object.entries(nd).filter(([k]) => !["id", "meta"].includes(k)));
            const stand = { id: r, kind: "value.unresolved", type: outputType(d, nd), why: `${r}: ${whatOf(d, went)} is gone` };
            if (typeof nd.name === "string") stand.name = nd.name;
            if (nd.hidden === true) stand.hidden = true;
            stand.meta = { ...(isMap(nd.meta) ? clone(nd.meta) : {}), forge: { ...(clone(nd.meta?.forge) ?? {}), was } };
            d.replace(r, stand);
        }
    }
}

/// Items `ns` taken out (their nodes removed), at the position of the first; returns that
/// position and the removed ids.
function takeOut(d, ns) {
    const ids = d.order.filter((id) => ns.includes(ownerOf(id)));
    const at = ids.length ? d.index(ids[0]) : d.order.length;
    for (const id of ids) d.remove(id);
    return { at, ids };
}

/// Each live sketch pattern with a source among items `doomed`, or its centre on one (its
/// session cannot be built without them), added to `doomed` with its copies. `doomed`.
function patternsWith(d, doomed) {
    const items = d.model.items().filter((it) => it.of === undefined);
    for (const it of items) {
        if (!isSketchPattern(it) || doomed.includes(it.id)) continue;
        const g = readItem(d, it.id, { raw: true });
        if (idsOf(g.sources).some((m) => doomed.includes(m)) || doomed.includes(idOf(get(g.centre, "curve")))) doomed.push(it.id);
    }
    for (const it of items) {
        if (!isPatternCopy(it) || doomed.includes(it.id)) continue;
        if (doomed.includes(readItem(d, it.id, { raw: true }).pattern)) doomed.push(it.id);
    }
    return doomed;
}

/// The live sketch patterns curves `taken` took along (`patternsWith`: a merge or a trim of a
/// source or of the curve a centre is on), and their copies, taken out too; their node ids.
function patternsOut(d, taken) {
    const more = patternsWith(d, taken.slice()).filter((n) => !taken.includes(n));
    return more.length ? takeOut(d, more).ids : [];
}

// ---------------------------------------------------------------------------------
// The commands.

function opOf(cmd) {
    const o = get(cmd, "op");
    return typeof o === "string" ? o : "";
}

function cmdId(cmd, key, op) {
    const id = idOf(get(cmd, key));
    if (id === undefined) fail(`${op}: \`${key}\` is not an id`);
    return id;
}

/// A kind named by a command: its string, or "undefined" as a template string writes it.
function kindIn(l) {
    const k = get(l, "kind");
    return typeof k === "string" ? k : "undefined";
}

/// A name as a template string writes it (`${c.name} copy`).
function nameText(n) {
    if (typeof n === "string") return n;
    if (typeof n === "number") return String(n);
    return n === null ? "null" : "undefined";
}

/// A new curve item `n` from a page definition (`{ kind, shape }`) on `plane`, at `at`.
function newCurve(d, n, def, plane, at) {
    d.bump(n);
    const kind = kindIn(def);
    const c = { id: n, name: d.nameFor(kind), kind };
    if (plane !== undefined) c.plane = clone(plane);
    const sh = get(def, "shape");
    if (sh !== undefined) c.shape = kept(sh);
    c.hidden = false;
    writeItem(d, n, c, at);
}

/// Item `n` written as `c`: a pattern group with its instances (`writeGroup`), any other
/// item alone (`writeItem`).
function writeAny(d, n, c) {
    if (isPattern(d.item(n))) writeGroup(d, n, c);
    else writeItem(d, n, c);
}

/// An airfoil whose shape is set by hand (a drag, a solve, a typed point) is a plain spline
/// from then on: its `airfoil` meta goes, unless the same fields give it.
function dropAirfoil(c, fields) {
    if (isMap(c.airfoil) && Object.hasOwn(fields, "shape") && !Object.hasOwn(fields, "airfoil")) delete c.airfoil;
}

/// Each `{ id, ...fields }` set on its item (forge.js `editItems`).
function editItems(d, list) {
    if (!Array.isArray(list)) return;
    for (const it of list) {
        const n = idOf(get(it, "id"));
        if (n === undefined || !d.item(n) || !isMap(it)) continue;
        const c = readItem(d, n);
        for (const [k, v] of Object.entries(it)) if (k !== "id" && !RUNTIME_KEYS.includes(k)) c[k] = kept(v);
        dropAirfoil(c, it);
        writeAny(d, n, c);
    }
}

/// `duplicate`'s copies: `copies` one id per picked item, in the order picked -- a curve on
/// a picked sketch is not one: it is copied with its sketch -- then each copied sketch's
/// curves (`copySketch`), sketch after sketch. A picked curve takes along its construction
/// flag and the records of its sketch that lie wholly among the picked curves (`copyRecords`).
function duplicateItems(d, op, picked, copies) {
    const sketches = new Set(picked.filter((n) => isSketch(d.item(n))));
    const own = picked.filter((n) => {
        const it = d.item(n);
        return !(it && it.of === undefined && isCurve(it) && sketches.has(readItem(d, n).plane));
    });
    let tail = own.length;
    d.skipped = 0;
    const curveCopies = new Map();   // sketch -> (source curve -> copy), for `copyRecords`
    own.forEach((n, k) => {
        const copy = copies[k];
        if (copy === undefined) return;
        d.bump(copy);   // an image's copy (the page's) takes its id all the same
        const it = d.item(n);
        if (!it) return;
        const name = `${nameText(it.name)} copy`;
        if (it.of !== undefined) {
            // A held item copied: the held node gets a head for each, so the model
            // lists both (and not the node) from here on.
            const c = readItem(d, n);
            const at = d.index(it.node) + 1;
            writeItem(d, n, c, at);
            writeItem(d, copy, { ...c, name }, d.index(headId(n)) + 1);
            return;
        }
        const cls = classOf(it.kind);
        if (cls === "curve" && d.node(headId(n)).kind !== "value.unresolved") {
            const c = readItem(d, n);
            const out = { id: copy, name };
            for (const key of ["kind", "plane", "shape", "node", "construction"]) if (c[key] !== undefined) out[key] = clone(c[key]);
            out.hidden = c.hidden;
            writeItem(d, copy, out, d.index(headId(n)) + 1);
            if (typeof c.plane === "number") {
                if (!curveCopies.has(c.plane)) curveCopies.set(c.plane, new Map());
                curveCopies.get(c.plane).set(n, copy);
            }
        } else if (cls === "sketch") {
            const count = curvesOnSketch(d, n).length;
            d.skipped += copySketch(d, op, n, copy, copies.slice(tail, tail + count)).skipped;
            tail += count;
        } else copyNodes(d, n, copy, name);
    });
    for (const [s, map] of curveCopies) copyRecords(d, s, map);
}

/// The records of sketch `s` that lie wholly among the curves `map` copies (source curve ->
/// copy), appended to it for the copies: each ref's curve remapped, a fresh record id, every
/// other field kept (a dimension's `expr` too, so `=bore` drives the copy as it does the
/// source). A record naming a curve not copied goes (a coincidence with another curve, a
/// point on an axis), and so does `fix`: it pins the source where it stands, and the copy is
/// made to be moved. The copies stand on their sources, so the records hold as written.
function copyRecords(d, s, map) {
    if (!d.item(s) || !isSketch(d.item(s))) return;
    const sk = readItem(d, s);
    if (!Array.isArray(sk.constraints)) return;
    const moved = [];
    let next = nextRecordId(sk);
    for (const k of sk.constraints) {
        const refs = isMap(k) && Array.isArray(k.refs) ? k.refs : [];
        if (!refs.length || k.kind === "fix" || !refs.every((r) => map.has(get(r, "curve")))) continue;
        moved.push({ ...clone(k), id: next++, refs: refs.map((r) => ({ ...clone(r), curve: map.get(r.curve) })) });
    }
    const copies = new Map([...map.values()].map((n) => [n, readItem(d, n)]));
    const kept = pruneConstraints(moved, copies).kept;
    if (!kept.length) return;
    writeAny(d, s, { ...sk, constraints: [...sk.constraints, ...kept] });
}

/// The world axes of the origin frames: their x and y (`ORIGIN_NORMALS` their z).
const ORIGIN_AXES = { xy: [[1, 0, 0], [0, 1, 0]], xz: [[1, 0, 0], [0, 0, 1]], yz: [[0, 1, 0], [0, 0, 1]] };

/// Body `c`'s world pivot without its place's offset, as its `placed` step turns about it
/// (`bodyNodes`): its in-plane pivot moved by its in-plane transform, on its plane's frame.
function worldPivotOf(d, c, base) {
    const pivot = nums(get(c, "pivot"), 2) ?? [0, 0];
    const t = moveOf(c);
    const p = [pivot[0] + t.tx, pivot[1] + t.ty];
    const f = frameFor(d, c.plane, []);
    let origin, x, y;
    if (Object.hasOwn(ORIGIN_AXES, f)) [origin, [x, y]] = [[0, 0, 0], ORIGIN_AXES[f]];
    else {
        const s = itemOfId(f);
        const id = s !== undefined ? helperId(s, "frame") : f;
        const v = nums(d.frameValue(id), 12) ?? fail(`${base}: \`${id}\` is not a frame`);
        [origin, x, y] = [v.slice(0, 3), v.slice(3, 6), v.slice(6, 9)];
    }
    return [0, 1, 2].map((k) => origin[k] + x[k] * p[0] + y[k] * p[1]);
}

/// `{ op: "move", ids, pivot, by, turn, axes?, copies? }`: every body of `ids` (a pattern
/// group: each of its instances) moved about `pivot` -- turned by `turn` (Euler degrees, in
/// the world's axes, or with `axes` "object" in the first body's own), then slid by `by` --
/// its place composed with the move (forge-move.js `composeMove`). With `copies`, the bodies
/// are duplicated first (`duplicateItems`, one id per body) and the copies moved. Refused in
/// the command's words: nothing to move, an id that is not a body, a field that is not three
/// numbers, fewer copies than bodies.
function moveBodies(d, cmd) {
    const list = Array.isArray(get(cmd, "ids")) ? cmd.ids : [];
    if (!list.length) fail("move: nothing to move");
    const ids = [];
    for (const v of list) {
        const n = idOf(v), it = n === undefined ? undefined : d.item(n);
        if (it && isPattern(it)) {
            for (const m of idsOf(readItem(d, n).instances)) if (d.item(m)?.kind === "instance" && !ids.includes(m)) ids.push(m);
            continue;
        }
        if (!it || !isBody(it)) fail(`move: #${n ?? "?"} is not a body`);
        if (!ids.includes(n)) ids.push(n);
    }
    if (!ids.length) fail("move: nothing to move");
    const three = (k) => nums(get(cmd, k), 3) ?? fail(`move: \`${k}\` is not three numbers`);
    const pivot = three("pivot"), by = three("by"), turn = three("turn");
    let targets = ids;
    if (get(cmd, "copies") !== undefined) {
        const copies = idsOf(get(cmd, "copies"));
        if (copies.length < ids.length) fail("move: fewer `copies` ids than bodies");
        targets = copies.slice(0, ids.length);
        duplicateItems(d, "move", ids, targets);
    }
    const first = readItem(d, targets[0]);
    const q = turnOf(turn, get(cmd, "axes") === "object" ? "object" : "world", Q.fromEuler((placeOfBody(first) ?? noPlace()).turn));
    const turning = turn.some((v) => v !== 0);
    for (const n of targets) {
        const c = readItem(d, n);
        const place = placeOfBody(c) ?? noPlace();
        const pv = turning ? worldPivotOf(d, c, headId(n)) : [0, 0, 0];
        c.place = composeMove(place, pv, { pivot, by, q: turning ? q : [0, 0, 0, 1] });
        // The place is numbers now: an expression on a value the move changed goes.
        const drop = {};
        for (let i = 0; i < 3; i++) {
            if (c.place.offset[i] !== place.offset[i]) drop["XYZ"[i]] = null;
            if (c.place.turn[i] !== place.turn[i]) drop[`place.turn.${i}`] = null;
        }
        if (isMap(c.exprs)) c.exprs = mergeExprs(c.exprs, drop);
        writeAny(d, n, c);
    }
}

/// Item `n` copied as `copy` (named `name`), its nodes right after its head.
function copyNodes(d, n, copy, name) {
    const ids = d.nodesOf(n);
    const rename = new Map(ids.map((id) => [id, `i${copy}${id.slice(`i${n}`.length)}`]));
    const swap = (v) => {
        if (typeof v === "string") return rename.get(v) ?? v;
        if (Array.isArray(v)) return v.map(swap);
        if (isMap(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
        return v;
    };
    let pos = d.index(headId(n)) + 1;
    for (const id of ids) {
        const nd = d.node(id);
        const out = { id: rename.get(id), kind: nd.kind };
        for (const [k, v] of Object.entries(nd)) if (!["id", "kind", "meta"].includes(k)) out[k] = k === "name" || k === "hidden" ? clone(v) : swap(clone(v));
        if (nd.meta !== undefined) out.meta = clone(nd.meta);
        if (id === headId(n)) out.name = name;
        d.add(out, pos++);
    }
}

/// A sketch's plane fields, as the `sketch` op takes them.
const PLANE_FIELDS = ["mode", "base", "offset", "hinge", "tilt", "path", "face", "mid", "points", "faceRefs"];
/// The plane fields each mode reads (`sketchFrame`); the others a copy to a plane drops.
const MODE_FIELDS = { offset: ["base", "offset"], angle: ["hinge", "tilt"], path: ["path"], face: ["face", "faceRefs"], mid: ["mid", "faceRefs"], points: ["points"] };

/// Sketch fields `c` given the plane fields of `p` (a command, or a sketch's fields), as the
/// `sketch` op writes them: a reference a mode does not use is null.
function setPlane(c, p) {
    for (const k of PLANE_FIELDS) delete c[k];
    for (const k of ["mode", "base", "offset"]) if (get(p, k) !== undefined) c[k] = clone(p[k]);
    c.hinge = orElse(get(p, "hinge"), null);
    if (get(p, "tilt") !== undefined) c.tilt = clone(p.tilt);
    c.path = orElse(get(p, "path"), null);
    for (const k of ["face", "mid", "points"]) c[k] = get(p, k) ? kept(p[k]) : null;
    if (get(p, "faceRefs") !== undefined) c.faceRefs = kept(p.faceRefs);
}

/// The plane fields of a copy of sketch `src` (its fields) that `cmd` asks for: each field
/// `cmd` leaves out is the source's, its face reference only when `cmd` names no face; then
/// only those the mode reads (`MODE_FIELDS`), so a face sketch copied to an offset plane
/// loses its face.
function copyPlane(src, cmd) {
    const p = {};
    const newFace = get(cmd, "face") !== undefined || get(cmd, "mid") !== undefined;
    for (const k of PLANE_FIELDS) {
        const v = get(cmd, k) !== undefined ? cmd[k] : k === "faceRefs" && newFace ? undefined : src[k];
        if (v !== undefined && v !== null) p[k] = clone(v);
    }
    if (typeof p.mode !== "string") p.mode = "offset";
    const uses = MODE_FIELDS[p.mode] ?? [];
    for (const k of PLANE_FIELDS) if (k !== "mode" && !uses.includes(k)) delete p[k];
    return p;
}

/// The curve items on sketch `s`, in the draft's document order (this command's new ones
/// among them), as their fields (`raw`: as `readItem` reads them raw). (No curve item holds a
/// `node` of another app's today: a held curve is a `held_profile`, on no sketch.)
function curvesOnSketch(d, s, raw = false) {
    const out = [];
    for (const id of d.order) {
        const n = ownerOf(id);
        if (n === undefined || id !== headId(n) || !curveItem(d.item(n))) continue;
        const c = readItem(d, n, { raw });
        if (c.plane === s) out.push(c);
    }
    return out;
}

/// Sketch `src` copied whole as sketch `id`, after the source's block (its nodes and its
/// curves'): a fresh name, the plane fields of `frame` where given (else the source's),
/// then each curve on it (`curvesOnSketch`, the k-th taking `ids[k]`) with a fresh name,
/// `plane` the copy, every other field kept (shape, construction, hidden) -- except that
/// the copy of a hidden sketch (one a body consumed) is shown, its curves too. The records are
/// the source's, ids kept, each ref's curve remapped; one naming a curve not copied, or a
/// spot the copy lacks, goes (`pruneConstraints`); a record's `expr` is kept. With `frame`,
/// the source's plane expressions (`offset`, `tilt`) go where the command gave that field
/// (`given`) or the copy's mode no longer reads it; then `exprs` (the command's) over them,
/// a null taking one off. An item of a kind the page does not
/// draw is not copied: `skipped` counts those (its id is taken all the same). `{ map:
/// source curve -> copy, skipped }`.
function copySketch(d, op, src, id, ids, frame, given = [], exprs = undefined) {
    const s = readItem(d, src);
    const curves = curvesOnSketch(d, src);
    if (ids.length < curves.length) fail(`${op}: fewer \`copies\` ids than curves on #${src}`);
    const block = [src, ...curves.map((c) => c.id)].flatMap((n) => d.nodesOf(n)).map((x) => d.index(x));
    let pos = Math.max(...block) + 1;
    d.bump(id);
    // A hidden source -- consumed by a body's profile, or its eye off -- hid its curves
    // with it; the copy is new work, nothing consumes it: it and its curves are shown.
    const show = s.hidden === true;
    const c = { ...s, id, name: d.nameFor("sketch") };
    if (show) c.hidden = false;
    if (frame) {
        setPlane(c, frame);
        const reads = MODE_FIELDS[c.mode] ?? [];
        const drop = Object.keys(DIRECT.sketch).filter((k) => given.includes(k) || !reads.includes(k));
        c.exprs = mergeExprs(c.exprs, Object.fromEntries(drop.map((k) => [k, null])));
    }
    if (exprs !== undefined) c.exprs = mergeExprs(c.exprs, exprs);
    if (c.exprs === undefined) delete c.exprs;
    const map = new Map();
    let skipped = 0;
    curves.forEach((cv, k) => {
        d.bump(ids[k]);
        if (isCurveKind(cv.kind)) map.set(cv.id, ids[k]);
        else skipped++;
    });
    // a live pattern's copy is copied as a plain curve at its shape: the pattern stays behind
    const plain = (cv) => (isCopyFields(cv) ? (({ pattern: _p, index: _i, source: _s, ...rest }) => rest)(cv) : cv);
    const copied = curves.filter((cv) => map.has(cv.id)).map((cv) => ({ ...plain(cv), id: map.get(cv.id), name: d.nameFor(cv.kind), plane: id, ...(show ? { hidden: false } : {}) }));
    if (Array.isArray(s.constraints)) {
        const moved = [];
        for (const k of s.constraints) {
            const refs = isMap(k) && Array.isArray(k.refs) ? k.refs : [];
            if (!refs.every((r) => map.has(get(r, "curve")))) continue;
            moved.push(isMap(k) && Array.isArray(k.refs) ? { ...clone(k), refs: refs.map((r) => ({ ...clone(r), curve: map.get(r.curve) })) } : clone(k));
        }
        c.constraints = pruneConstraints(moved, new Map(copied.map((x) => [x.id, x]))).kept;
    }
    writeItem(d, id, c, pos);
    pos = d.index(headId(id)) + 1;
    for (const cv of copied) {
        writeItem(d, cv.id, cv, pos);
        pos = d.index(headId(cv.id)) + 1;
    }
    return { map, skipped };
}

/// Item `n` a command names, which must be there (the page read a field of it): its fields.
function need(d, n, op) {
    if (n === undefined || !d.item(n)) fail(`${op}: item ${n === undefined ? "?" : n} is not there`);
    return readItem(d, n);
}

const isCurveFields = (c) => classOf(c.kind) === "curve";

/// The page's `profileOf`: what a new body over item `c` keeps of it, `{ loops }` or
/// `{ source }`.
function profileOf(c) {
    if (isCurveFields(c)) return { loops: [[c.id]] };
    const loops = c.loops ? loopsOf(c.loops) : undefined;
    if (loops) return { loops };
    return { source: clone(c.source ?? null) };
}

/// The page's `bodyOf`: a new body's fields over `profile` on `plane`, its pivot the
/// centre of its curves' exact bounds (`pivotOver`).
function bodyOf(d, kind, profile, holes, plane, n) {
    const name = d.nameFor(kind);
    let curves;
    if (profile.loops) {
        curves = profile.loops.flat().map((k) => {
            const c = d.item(k) ? readItem(d, k) : undefined;
            if (!c || c.shape === undefined) fail(`#${k} is gone`);
            return c;
        });
    } else {
        curves = get(profile.source, "curves");
        if (!Array.isArray(curves)) fail(`#${n}: its source has no curves`);
    }
    const c = { id: n, name, kind };
    if (plane !== undefined) c.plane = clone(plane);
    if (profile.loops) Object.assign(c, { loops: profile.loops.map((l) => l.slice()), source: null });
    else c.source = clone(profile.source);
    return Object.assign(c, { hidden: false, pivot: pivotOver(d.kernel, curves), transform: still(), place: noPlace(), holes: clone(holes), height: 0, axis: null, angle: 0 });
}

/// The page's `pivotOf`: a body's pivot where its in-plane move took it (`null` for a
/// number that is not one, as JSON writes it).
function pivotOf(c) {
    const pv = get(c, "pivot"), t = get(c, "transform");
    const p = (k) => (Array.isArray(pv) && typeof pv[k] === "number" ? pv[k] : NaN);
    const m = (k) => num(get(t, k)) ?? NaN;
    return [p(0) + m("tx"), p(1) + m("ty")].map((v) => (Number.isFinite(v) ? v : null));
}

/// The fields every made body's item ends with (the page's `madeTail` and `blankBody`).
function madeTail(c, height) {
    c.holes = 0;
    if (height) c.height = 0;
    return Object.assign(c, { axis: null, angle: 0, source: null, hidden: false, place: noPlace() });
}

/// Item `n` hidden (its head's `hidden`).
function hide(d, n) {
    const id = headId(n), nd = d.node(id);
    if (nd) {
        if (nd.hidden !== true) d.set(id, { hidden: true });
    } else writeItem(d, n, { ...readItem(d, n), hidden: true });
}

/// A feature pattern's fields (kind `pattern_feature`, named `name`): the cut or join `f`
/// as its one part, its plane and pivot, the placements' `fields`. `madeTail`'s revolution
/// fields `axis` and `angle` are a circular pattern's here: null (the kind's default) unless
/// given.
function featurePattern(d, n, f, name, fields) {
    const c = { id: n, name, kind: "pattern_feature" };
    if (f.plane !== undefined) c.plane = clone(f.plane);
    Object.assign(c, { parts: [f.id], pivot: pivotOf(f), transform: still() });
    madeTail(c, true);
    c.angle = null;
    return Object.assign(c, fields);
}

/// The page's `consume`: item `n` hidden, and what it was made of -- a curve's sketch once
/// every curve on it is hidden (construction curves aside), a body's loops' curves.
function consume(d, n, seen = new Set()) {
    if (n === undefined || seen.has(n) || !d.item(n)) return;
    seen.add(n);
    hide(d, n);
    const c = readItem(d, n);
    if (isCurveFields(c)) {
        // its sketch too, once nothing on it is left to use (construction curves aside)
        const s = c.plane;
        if (typeof s === "number" && isSketch(d.item(s)) && curvesOnSketch(d, s, true).every((x) => x.hidden === true || x.construction === true)) hide(d, s);
    } else {
        const loops = c.loops ? loopsOf(c.loops) : undefined;
        if (loops) for (const l of loops) for (const k of l) consume(d, k, seen);
    }
}

/// Every held item the model lists without a head of its own gets one, under the number
/// the model shows for it, and the next id moves past it: what a command does to the next
/// id never renumbers a held item, and a document opened and not touched shows the numbers
/// it will keep.
function adoptHeld(d) {
    for (const it of d.model.items()) {
        if (it.of === undefined) continue;
        writeItem(d, it.id, readItem(d, it.id), d.index(it.node) + 1);
        d.bump(it.id);
    }
}

/// A sketch pattern or mirror (`sketch_pattern`, `sketch_mirror`): the sketch's session
/// built from its curves and records (forge-constraints.js `buildModel`), the session's
/// `pattern_circular` / `pattern_rectangular` / `mirror` run on every entity the picked
/// curves own, and what it made written back: each copy (and a circular pattern's two
/// construction step lines) a new curve item on the sketch, numbered from `copies` in the
/// order made, and every constraint it added a record appended to the sketch's
/// `forge_constraints` (`madeByCall`). A rectangle turned or mirrored is a closed polyline.
/// The sketch origin as a circular pattern's centre is the first step line's start, fixed.
function sketchCopies(d, cmd, op) {
    const mirror = op === "sketch_mirror";
    const ids = idsOf(get(cmd, "ids"));
    if (!ids.length) fail(`${op}: nothing to ${mirror ? "mirror" : "pattern"}`);
    if (new Set(ids).size !== ids.length) fail(`${op}: a curve is picked twice`);
    const s = idOf(get(cmd, "sketch"));
    if (s === undefined || !d.item(s) || !isSketch(d.item(s))) fail(`${op}: \`sketch\` is not a sketch`);
    const onSketch = (n) => {
        const c = d.item(n) ? readItem(d, n) : undefined;
        return c !== undefined && isCurveFields(c) && c.plane === s ? c : undefined;
    };
    const sources = ids.map((n) => {
        const c = onSketch(n);
        if (!c) fail(`${op}: #${n} is not a curve on sketch #${s}`);
        if (!COPIED_KINDS.includes(c.kind)) fail(`${op}: ${curveName(c)} is a ${c.kind}, which cannot be copied`);
        return c;
    });
    let lineId;
    let call;
    if (mirror) {
        lineId = idOf(get(cmd, "line"));
        const line = lineId === undefined ? undefined : onSketch(lineId);
        if (!line || line.kind !== "line") fail("sketch_mirror: `line` is not a line on the sketch");
        if (ids.includes(lineId)) fail("sketch_mirror: the line is among the curves mirrored");
        call = (m, ents) => d.kernel.cadaclysm_blacksmith_sketch_mirror(m.h, Uint32Array.from(ents), m.entity.get(`${lineId}:curve`));
    } else {
        const type = get(cmd, "type");
        if (type === "circular") {
            const count = num(get(cmd, "count")), angle = num(get(cmd, "angle"));
            if (count === undefined || !Number.isInteger(count) || count < 2) fail("sketch_pattern: `count` must be a whole number, 2 or more");
            if (angle === undefined || !(angle > 0) || angle > 360) fail("sketch_pattern: the angle must be more than 0 and at most 360");
            const { step } = patternArgs({ kind: "circular", count, angle });
            const centre = get(cmd, "centre");
            call = (m, ents) => {
                const { o } = patternCentre(d.kernel, m, centre === null || centre === undefined ? null : { curve: get(centre, "curve"), at: get(centre, "at") });
                return d.kernel.cadaclysm_blacksmith_sketch_pattern_circular(m.h, Uint32Array.from(ents), o, count, step);
            };
        } else if (type === "rectangular") {
            const axis = (k) => {
                const n = num(get(cmd, `count${k}`)) ?? 1;
                if (!Number.isInteger(n) || n < 1) fail(`sketch_pattern: \`count${k}\` must be a whole number, 1 or more`);
                const dir = get(cmd, `d${k}`), sp = num(get(cmd, `spacing${k}`)) ?? 0;
                const [x, y] = Array.isArray(dir) ? [num(dir[0]) ?? NaN, num(dir[1]) ?? NaN] : [NaN, NaN];
                const len = Math.hypot(x, y);
                if (n > 1 && !(len > 0)) fail(`sketch_pattern: a zero direction (\`d${k}\`)`);
                if (n > 1 && !(Math.abs(sp) > 0)) fail(`sketch_pattern: a zero spacing (\`spacing${k}\`)`);
                return { [`count${k}`]: n, [`d${k}`]: [x, y], [`spacing${k}`]: sp };
            };
            const { a, b } = patternArgs({ kind: "rectangular", ...axis(1), ...axis(2) });
            if (a[2] * b[2] < 2) fail("sketch_pattern: `count` must be 2 or more");
            call = (m, ents) => d.kernel.cadaclysm_blacksmith_sketch_pattern_rectangular(m.h, Uint32Array.from(ents), a[0], a[1], a[2], b[0], b[1], b[2]);
        } else fail("sketch_pattern: `type` is not circular or rectangular");
    }
    const sketch = readItem(d, s);
    const curves = d.model.items().filter((it) => it.of === undefined && isCurve(it)).map((it) => readItem(d, it.id)).filter((c) => c.plane === s && isCurveKind(c.kind) && !isCopyFields(c));
    const w = d.kernel;
    const features = liveFeatures(d, s).features;
    let m;
    try {
        m = buildModel(w, sketch, sidedCurves(curves, features), { features });
    } catch (e) {
        fail(`${op}: ${messageOf(e)}`);
    }
    try {
        for (const c of sources) if (!m.parts.has(c.id)) fail(`${op}: ${curveName(c)} is not in the sketch's session`);
        const ents = sources.flatMap((c) => m.parts.get(c.id).ids);
        const reserved = idsOf(get(cmd, "copies"));
        let taken = 0;
        const nextId = () => {
            if (taken >= reserved.length) fail(`${op}: fewer \`copies\` ids than curves made`);
            return reserved[taken++];
        };
        let made;
        try {
            made = madeByCall(w, m, sketch, (mm) => call(mm, ents), (list) => {
                const [k, per, steps] = mirror ? [1, ents.length, 0] : list;
                const copies = mirror ? list.slice(0, ents.length) : list.slice(4, 4 + k * per);
                const turned = mirror || get(cmd, "type") === "circular";
                const out = eachCopy(m, sources, copies, k, per, (c, copyOf) => copyCurve(m, c, copyOf, nextId(), { turned, mirror }));
                return [...out, ...stepLines(w, m, list.slice(4 + k * per, 4 + k * per + steps), nextId)];
            });
        } catch (e) {
            if (typeof e === "string") fail(`${op}: ${e}`);
            if (e instanceof Error && e.message.startsWith(`${op}:`)) throw e;
            fail(`${op}: ${messageOf(e)}`);
        }
        let pos = d.index(headId(ids[ids.length - 1])) + 1;
        for (const c of made.curves) {
            d.bump(c.id);
            const item = { id: c.id, name: d.nameFor(c.kind), kind: c.kind, plane: s, shape: kept(c.shape) };
            if (c.construction) item.construction = true;
            item.hidden = false;
            writeItem(d, c.id, item, pos);
            pos = d.index(headId(c.id)) + 1;
        }
        const now = readItem(d, s);
        writeItem(d, s, { ...now, constraints: [...(now.constraints ?? []), ...made.records] });
    } finally {
        freeModel(w, m);
    }
}

/// A live sketch pattern exploded (`explode` of a `sketch_pattern`): left as the one-shot
/// pattern (`sketchCopies`) leaves its copies. The sketch's session is built without the
/// group, its pattern call run once at the group's counts now, and what it made written
/// back (`madeByCall`): each copy item a plain curve where it was (same id, name and look),
/// a circular pattern's two construction step lines new curves numbered from `ids` (refused
/// "explode: fewer ids than pieces"), and every constraint the call added a record of the
/// sketch. The group goes, and with it the node's feature. A record on a copy names the
/// copy's item, so it binds the same curve, now plain.
function explodePattern(d, n, ids) {
    const op = "explode";
    const g = readItem(d, n, { raw: true });
    const s = g.plane;
    if (!isSketch(d.item(s))) fail(`${op}: ${nameText(g.name)} is on no sketch`);
    const live = liveFeatures(d, s);
    const f = live.features.find((x) => x.item === n);
    if (!f) fail(`${op}: ${nameText(g.name)} is not live`);
    const others = live.features.filter((x) => x !== f);
    const copies = idsOf(g.instances);
    const w = d.kernel;
    const sketch = readItem(d, s, { raw: true });
    const curves = sidedCurves(curvesOnSketch(d, s, true).filter((c) => isCurveKind(c.kind) && !isCopyFields(c)), others);
    const sources = idsOf(g.sources).map((m) => curves.find((c) => c.id === m) ?? fail(`${op}: #${m} is not a curve on sketch #${s}`));
    let m;
    try {
        m = buildModel(w, sketch, curves, { features: others });
    } catch (e) {
        throw featureRefusal(d, e);
    }
    try {
        for (const c of sources) if (!m.parts.has(c.id)) fail(`${op}: ${curveName(c)} is not in the sketch's session`);
        const ents = Uint32Array.from(sources.flatMap((c) => m.parts.get(c.id).ids));
        const call = (mm) => {
            if (f.kind === "circular") {
                const { count, step } = patternArgs(f);
                const { o } = patternCentre(w, mm, f.centre);
                return w.cadaclysm_blacksmith_sketch_pattern_circular(mm.h, ents, o, count, step);
            }
            const { a, b } = patternArgs(f);
            return w.cadaclysm_blacksmith_sketch_pattern_rectangular(mm.h, ents, a[0], a[1], a[2], b[0], b[1], b[2]);
        };
        let made;
        try {
            made = madeByCall(w, m, sketch, call, (list) => {
                const [k, per, steps] = list;
                const ks = list.slice(4, 4 + k * per);
                if (copies.length < k * sources.length) fail(`${nameText(g.name)}: fewer \`copies\` ids than copies`);
                if (ids.length < steps) fail(`${op}: fewer ids than pieces`);
                // the copies numbered as `syncCopies` numbered them: `instances` in the one order
                const out = eachCopy(m, sources, ks, k, per, (c, copyOf, _index, n) => copyCurve(m, c, copyOf, copies[n], { turned: f.kind === "circular", mirror: false }));
                return [...out, ...stepLines(w, m, list.slice(4 + k * per, 4 + k * per + steps), (i) => ids[i])];
            });
        } catch (e) {
            if (typeof e === "string") fail(`${op}: ${e}`);
            throw e;
        }
        const { ids: gone } = takeOut(d, [n]);
        const now = readItem(d, s);
        writeItem(d, s, { ...now, constraints: [...(now.constraints ?? []), ...made.records] });
        let pos;
        for (const c of made.curves) {
            if (d.item(c.id)) {
                const { pattern: _p, index: _i, source: _s, ...rest } = readItem(d, c.id, { raw: true });
                writeItem(d, c.id, { ...rest, kind: c.kind, shape: kept(c.shape) });
            } else {
                d.bump(c.id);
                writeItem(d, c.id, { id: c.id, name: d.nameFor(c.kind), kind: c.kind, plane: s, shape: kept(c.shape), construction: true, hidden: false }, pos);
            }
            pos = d.index(headId(c.id)) + 1;
        }
        orphanReaders(d, gone);
    } finally {
        freeModel(w, m);
    }
}

/// The curve kinds a sketch pattern or mirror copies.
const COPIED_KINDS = ["line", "arc", "circle", "rect", "polygon", "polyline", "nurbs"];
const messageOf = (e) => (e && e.message) || String(e);

/// An airfoil's controls (the kernel's `naca_spline`: an open clamped cubic on uniform knots,
/// from the upper trailing edge round the leading edge to the lower), turned by `angle`
/// degrees and moved to `at`, and the fit's error (the meta's `fit`: `error` is a key the page
/// keeps for its own). A closed trailing edge's last point is its
/// first, bit for bit: the loop finder takes the ends as they are. Refused in the kernel's
/// words, as `<op>: ...`.
function airfoilShape(kernel, a, op) {
    let out;
    try {
        out = Array.from(call(kernel, "cadaclysm_blacksmith_naca_spline", Float64Array.from(a.naca.map(Number)), a.chord, a.controls, a.closedTe));
    } catch (e) {
        fail(`${op}: ${messageOf(e)}`);
    }
    const t = a.angle * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    const points = [];
    for (let i = 1; i + 1 < out.length; i += 2) points.push([a.at[0] + c * out[i] - s * out[i + 1], a.at[1] + s * out[i] + c * out[i + 1]]);
    if (a.closedTe && points.length) points[points.length - 1] = points[0].slice();
    return { points, error: out[0] };
}

/// The airfoil fields a command gives (`airfoil`'s own, a `set`'s merged over the meta), each
/// checked: what the meta keeps.
function airfoilFields(src, op) {
    const naca = get(src, "naca");
    if (!Array.isArray(naca)) fail(`${op}: \`naca\` is not the airfoil's 5 numbers`);
    const at = get(src, "at");
    if (!Array.isArray(at) || at.length !== 2 || at.some((v) => num(v) === undefined)) fail(`${op}: \`at\` is not two numbers`);
    const angle = orElse(get(src, "angle"), 0);
    if (num(angle) === undefined) fail(`${op}: \`angle\` is not a number`);
    const chord = get(src, "chord"), controls = orElse(get(src, "controls"), 32);
    if (typeof chord !== "number") fail(`${op}: \`chord\` is not a number`);
    if (typeof controls !== "number") fail(`${op}: \`controls\` is not a number`);
    const a = { naca: clone(naca), chord, controls, closedTe: get(src, "closedTe") !== false, at: at.slice(), angle };
    const code = get(src, "code");
    if (typeof code === "string") a.code = code;
    return a;
}

/// The id of the next record on sketch fields `s`.
const nextRecordId = (s) => 1 + (s.constraints ?? []).reduce((m, k) => Math.max(m, Number(k.id) || 0), 0);

/// An airfoil written on item `n` (new when `fresh`) from fields `a`: its curve with the meta,
/// and an open trailing edge's line (`a.line`, made at `lineId` when it has none) held to both
/// ends by two `coincident` records on a sketch. A closed edge takes an old line out, with
/// its records.
function writeAirfoil(d, op, n, a, plane, { fresh, base, lineId }) {
    const { points, error } = airfoilShape(d.kernel, a, op);
    const meta = { ...a, fit: error };
    delete meta.line;
    let line = a.line;
    if (!a.closedTe && (line === undefined || !d.item(line))) {
        if (lineId === undefined) fail(`${op}: an open trailing edge needs an id for its line`);
        line = lineId;
    }
    if (!a.closedTe) meta.line = line;
    const shape = { points, degree: 3, closed: false };
    if (fresh) {
        d.bump(n);
        writeItem(d, n, { id: n, name: d.nameFor("nurbs"), kind: "nurbs", ...(plane !== undefined ? { plane: clone(plane) } : {}), shape, airfoil: meta, hidden: false });
    } else writeItem(d, n, { ...base, shape, airfoil: meta });
    const sketch = typeof plane === "number" ? plane : undefined;
    const end = points[points.length - 1], start = points[0];
    if (!a.closedTe) {
        const lineShape = { x0: end[0], y0: end[1], x1: start[0], y1: start[1] };
        if (d.item(line)) {
            writeItem(d, line, { ...readItem(d, line), shape: lineShape });
            return;
        }
        d.bump(line);
        writeItem(d, line, { id: line, name: d.nameFor("line"), kind: "line", ...(plane !== undefined ? { plane: clone(plane) } : {}), shape: lineShape, hidden: false }, d.index(headId(n)) + 1);
        if (sketch !== undefined) {
            const s = readItem(d, sketch);
            const k = nextRecordId(s);
            writeItem(d, sketch, { ...s, constraints: [...(s.constraints ?? []),
                { id: k, kind: "coincident", refs: [{ curve: line, at: "start" }, { curve: n, at: "end" }], driving: true },
                { id: k + 1, kind: "coincident", refs: [{ curve: line, at: "end" }, { curve: n, at: "start" }], driving: true }] });
        }
    } else if (line !== undefined && d.item(line)) {
        // Closed: the old line goes, and every record naming it.
        if (sketch !== undefined) {
            const s = readItem(d, sketch);
            if (s.constraints) writeItem(d, sketch, { ...s, constraints: s.constraints.filter((k) => !(k.refs ?? []).some((r) => r.curve === line)) });
        }
        const { ids } = takeOut(d, [line]);
        orphanReaders(d, ids);
    }
}

/// A `set` of an airfoil's fields (`airfoil`, merged over its meta): its controls written
/// again, its line moved, made (`ids`' first) or taken out.
function airfoilEdit(d, n, cmd) {
    const c = readItem(d, n);
    if (c.kind !== "nurbs" || !isMap(c.airfoil)) fail(`set: #${n} is not an airfoil`);
    const given = get(cmd, "airfoil");
    if (!isMap(given)) fail("set: `airfoil` is not the airfoil's fields");
    const merged = { ...c.airfoil, ...kept(given) };
    if (Object.hasOwn(given, "naca") && !Object.hasOwn(given, "code")) delete merged.code;
    const a = airfoilFields(merged, "airfoil");
    if (merged.line !== undefined) a.line = merged.line;
    const { airfoil: _, ...base } = c;
    for (const [k, v] of Object.entries(cmd)) if (!["op", "id", "airfoil", "ids", "shape", "sketchConstraints", "sketchEdits", ...RUNTIME_KEYS].includes(k)) base[k] = kept(v);
    writeAirfoil(d, "airfoil", n, a, c.plane, { fresh: false, base, lineId: idsOf(get(cmd, "ids"))[0] });
}

/// Items `ids` deleted (the `delete` command): a sketch takes what is on it along -- every
/// item whose `plane` is the sketch (a made body keeps its first part's, with no node on the
/// sketch's frame), as the page's walk did -- and what reads a deleted node is made a
/// stand-in. Returns the removed node ids.
function deleteItems(d, model, ids, extra = [], cmd = null) {
    const doomed = ids.filter((n) => d.item(n));
    // The `delete` command's: what follows a deleted item is replaced (`replace`) or refused.
    if (cmd) followersGo(d, cmd, doomed);
    // A pattern group takes its instances along.
    for (const n of doomed.slice()) {
        if (!isPattern(d.item(n))) continue;
        for (const m of idsOf(readItem(d, n).instances)) if (!doomed.includes(m) && d.item(m)?.kind === "instance") doomed.push(m);
    }
    for (const n of doomed.slice()) {
        if (!isSketch(d.item(n))) continue;
        for (const it of model.items()) {
            if (doomed.includes(it.id) || it.of !== undefined) continue;
            if (readItem(d, it.id).plane === n) doomed.push(it.id);
        }
    }
    // A sketch pattern goes with any of its sources or the curve its centre is on, and
    // takes its copies along; a copy goes only with its pattern.
    patternsWith(d, doomed);
    const copies = model.items().filter((it) => it.of === undefined && isPatternCopy(it)).map((it) => readItem(d, it.id, { raw: true }));
    for (const c of copies) {
        if (doomed.includes(c.id) && d.item(c.pattern) && !doomed.includes(c.pattern)) fail(`${nameText(c.name)}: a pattern's copy goes with its pattern — change the count or explode it`);
    }
    const gone = [];
    const heldNamed = (keep) => new Set(model.items().filter((it) => keep(it.id)).map((it) => (it.of !== undefined ? it.node : model.node(headId(it.id))?.meta?.forge?.node)).filter((v) => typeof v === "string"));
    const before = heldNamed((id) => doomed.includes(id));
    const after = heldNamed((id) => !doomed.includes(id));
    for (const n of doomed) {
        const it = d.item(n);
        if (it.of !== undefined) continue;
        for (const id of d.nodesOf(n)) { d.remove(id); gone.push(id); }
        if (isBody(it)) for (const id of d.order.filter((x) => isFacePlaneId(x) && x.startsWith(`f${n}_`))) { d.remove(id); gone.push(id); }
    }
    // A held node no item names any more goes with its last item.
    for (const id of before) if (!after.has(id) && d.has(id)) { d.remove(id); gone.push(id); }
    // The face readers of a face that went first: a stand-in each, in their words.
    rewriteCopies(d);
    // Nodes no item is (a linked part's derive node), taken out with the items.
    for (const id of extra) if (d.has(id)) { d.remove(id); gone.push(id); }
    orphanReaders(d, gone);
    return gone;
}

/// The ops of `cmd` (see the header) on a draft.
function build(model, cmd, env, broken) {
    const d = new Draft(model, env, broken);
    const op = opOf(cmd);
    d.op = op;
    adoptHeld(d);
    switch (op) {
        case "add": {
            const n = cmdId(cmd, "id", op);
            newCurve(d, n, cmd, get(cmd, "plane"));
            editItems(d, get(cmd, "items"));
            break;
        }
        // A NACA section (`writeAirfoil`): one `nurbs` item, and an open trailing edge's line.
        case "airfoil": {
            const n = cmdId(cmd, "id", op);
            const plane = get(cmd, "plane");
            if (typeof plane === "number" ? !isSketch(d.item(plane)) : !(typeof plane === "string" && (Object.hasOwn(ORIGIN_FRAMES, plane) || isFacePlaneId(plane)))) fail(`airfoil: #${plane ?? "?"} is not a sketch`);
            writeAirfoil(d, op, n, airfoilFields(cmd, op), plane, { fresh: true, lineId: idsOf(get(cmd, "ids"))[0] });
            break;
        }
        // A reference image is the session's: only its id is taken.
        case "image":
            d.bump(cmdId(cmd, "id", op));
            break;
        case "sketch": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const c = { id: n, name: d.nameFor("sketch"), kind: "sketch" };
            setPlane(c, cmd);
            c.hidden = false;
            if (get(cmd, "constraints")) c.constraints = kept(cmd.constraints);
            writeItem(d, n, c);
            break;
        }
        // A sketch copied whole onto another plane (`copySketch`): the plane fields the
        // `sketch` op takes, each one left out the source's (`copyPlane`).
        case "sketch_copy": {
            const s = idOf(get(cmd, "sketch"));
            if (s === undefined || !isSketch(d.item(s))) fail(`sketch_copy: #${s ?? "?"} is not a sketch`);
            const n = cmdId(cmd, "id", op);
            const plane = copyPlane(readItem(d, s), cmd);
            if (plane.mode === "face" && !isMap(plane.face)) fail("sketch_copy: a face plane needs a face");
            const given = PLANE_FIELDS.filter((k) => get(cmd, k) !== undefined);
            const exprs = isMap(get(cmd, "exprs")) ? cmd.exprs : undefined;
            if (exprs) knownNames(d, op, Object.values(exprs));
            d.skipped = copySketch(d, op, s, n, idsOf(get(cmd, "copies")), plane, given, exprs).skipped;
            break;
        }
        case "duplicate":
            duplicateItems(d, op, idsOf(get(cmd, "ids")), idsOf(get(cmd, "copies")));
            break;
        // The bodies moved about a pivot (`moveBodies`); with `copies`, duplicate's copies
        // of them moved instead, in the one batch.
        case "move":
            moveBodies(d, cmd);
            break;
        case "params":
            writeParams(d, cmd);
            break;
        case "config":
            writeConfig(d, cmd);
            break;
        // An old file's sketches given their nodes' lists (B5): `writeSketchNodes` writes each
        // one `sketchesToUpgrade` lists, from the curves as they stand (nothing re-solved);
        // `skip` (ids) leaves those as they are, named in `skipped`. A live feature behind its
        // count (`countsBehind`, Correction 5) is caught up first: a pattern takes its new
        // copies' ids from `copies` (`copiesToUpgrade` of them; refused "Pattern 1: fewer
        // `copies` ids than copies"), a live polygon its evaluated sides.
        case "upgrade_sketches": {
            const skip = new Set(idsOf(get(cmd, "skip")));
            const pool = idsOf(get(cmd, "copies"));
            for (const b of countsBehind(model)) {
                if (skip.has(b.sketch)) continue;
                const c = readItem(d, b.item, { raw: true });
                if (isSketchPattern(d.item(b.item))) {
                    const ids = idsOf(c.instances);
                    if (ids.length < b.want) c.instances = [...ids, ...pool.splice(0, b.want - ids.length)];
                    followCounts(d, c);
                } else followSides(d, c);
                writeItem(d, b.item, c);
            }
            d.upgrade = sketchesToUpgrade(model).filter((s) => !skip.has(s));
            d.skipped = [...skip].sort((a, b) => a - b).map((s) => d.item(s)?.name ?? `Sketch ${s}`);
            break;
        }
        // A sketch's curves moved as a block: `edit`'s items, under a name of its own. `sketch`
        // is the sketch, or the origin plane ("top", "front", "right") of curves on none.
        case "sketch_move": {
            const plane = get(cmd, "sketch");
            const s = idOf(plane);
            if (!(typeof plane === "string" && Object.hasOwn(ORIGIN_FRAMES, plane)) && (s === undefined || !isSketch(d.item(s)))) fail(`sketch_move: #${s ?? "?"} is not a sketch`);
            editItems(d, get(cmd, "items"));
            break;
        }
        case "delete":
            deleteItems(d, model, idsOf(get(cmd, "ids")), [], cmd);
            break;
        case "round": {
            const ids = idsOf(get(cmd, "ids"));
            const radius = num(get(cmd, "radius")) ?? NaN;
            const picked = ids.map((n) => (d.item(n) ? readItem(d, n) : undefined));
            if (picked.some((c) => c === undefined || classOf(c.kind) !== "curve")) fail("round: pick one curve or two");
            // A rectangle on a sketch stays one, its corners rounded (`shape.r`): its fields keep
            // their expressions, and the radius takes one too.
            const one = picked.length === 1 ? picked[0] : undefined;
            if (one?.kind === "rect" && typeof one.plane === "number" && isSketch(d.item(one.plane))) {
                if (!(radius > 0)) fail("round: the radius must be positive");
                const misfit = roundMisfit(one.shape, radius);
                if (misfit) fail(`round: ${nameText(one.name)}: ${misfit}`);
                const c = { ...one, shape: { ...one.shape, r: radius } };
                c.exprs = mergeExprs(one.exprs, { "shape.r": null });
                if (c.exprs === undefined) delete c.exprs;
                writeItem(d, ids[0], c);
                break;
            }
            const done = sketchFillet(d.kernel, picked, radius);
            if (done.two) {
                const [ia, ib] = ids;
                const { a, b, arc } = done.two;
                writeItem(d, ia, { ...picked[0], kind: a.kind, shape: a.shape });
                writeItem(d, ib, { ...picked[1], kind: b.kind, shape: b.shape });
                const arcId = cmdId(cmd, "arc", op);
                d.bump(arcId);
                const c = { id: arcId, name: d.nameFor("arc"), kind: "arc" };
                if (picked[0].plane !== undefined) c.plane = clone(picked[0].plane);
                c.shape = arc;
                c.hidden = false;
                writeItem(d, arcId, c, d.index(headId(ib)) + 1);
                rewriteLoops(d, [ia, ib], (l) => loopsWithArc(l, ia, ib, arcId));
            } else {
                writeItem(d, ids[0], { ...picked[0], kind: "polycurve", shape: done.one.shape });
            }
            break;
        }
        // A sketch pattern and a sketch mirror: the session's copies (`sketchCopies`); a
        // sketch pattern with `live: true` a group and its copies (`livePattern`).
        case "sketch_pattern":
        case "sketch_mirror":
            if (op === "sketch_pattern" && get(cmd, "live") === true) livePattern(d, cmd);
            else sketchCopies(d, cmd, op);
            break;
        case "sketch_pattern_edit":
            editPattern(d, cmd);
            break;
        case "merge": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const taken = idsOf(get(cmd, "ids")).filter((i) => d.item(i));
            const c = { id: n, name: d.nameFor("polycurve"), kind: "polycurve" };
            if (get(cmd, "plane") !== undefined) c.plane = clone(cmd.plane);
            const shape = {};
            for (const key of ["pieces", "closed", "ends"]) if (get(cmd, key) !== undefined) shape[key] = kept(cmd[key]);
            c.shape = shape;
            c.hidden = false;
            rewriteLoops(d, taken, (l) => loopsMerged(l, taken, n));
            const { at, ids } = takeOut(d, taken);
            writeItem(d, n, c, at);
            orphanReaders(d, [...ids, ...patternsOut(d, taken)]);
            break;
        }
        // The sketch trim ("trim" is the sheet's) and a polycurve taken into its pieces.
        case "snip":
        case "explode": {
            const n = cmdId(cmd, "id", op);
            if (!d.item(n)) break;
            if (op === "explode" && isSketchPattern(d.item(n))) { explodePattern(d, n, idsOf(get(cmd, "ids"))); break; }
            const c = readItem(d, n);
            const ids = idsOf(get(cmd, "ids"));
            let list;
            if (op === "snip") {
                const l = get(cmd, "items");
                if (Array.isArray(l)) list = l;
                else if (idOf(get(cmd, "piece")) !== undefined) {
                    // No items: the trim made here, by the cutters the command names.
                    const cutters = idsOf(get(cmd, "cutters")).filter((i) => curveItem(d.item(i))).map((i) => readItem(d, i));
                    list = trimmedCurves(d.kernel, c, cutters, cmd.piece);
                } else list = [];
            } else {
                const p = get(c.shape, "pieces");
                if (c.kind !== "polycurve" || !Array.isArray(p)) fail("explode: not a polycurve");
                list = p;
            }
            if (list.length > ids.length) fail(op === "snip" ? "snip: fewer ids than items" : "explode: fewer ids than pieces");
            rewriteLoops(d, [n], (l) => loopsExploded(l, n, ids.slice(0, list.length)));
            const { at, ids: gone } = takeOut(d, [n]);
            let pos = at;
            list.forEach((it, k) => {
                newCurve(d, ids[k], it, c.plane, pos);
                pos = d.index(headId(ids[k])) + 1;
            });
            orphanReaders(d, [...gone, ...patternsOut(d, [n])]);
            break;
        }
        case "set": {
            const n = idOf(get(cmd, "id"));
            if (n === undefined || !d.item(n) || !isMap(cmd)) break;
            if (get(cmd, "airfoil") !== undefined && get(cmd, "airfoil") !== null) { airfoilEdit(d, n, cmd); break; }
            if (isMap(get(cmd, "exprs"))) knownNames(d, "set", Object.values(cmd.exprs));
            const c = readItem(d, n);
            if (isMap(get(cmd, "exprs"))) checkFollows(d, "set", { ...c, ...(typeof cmd.name === "string" ? { name: cmd.name } : {}) }, cmd.exprs, d.params());
            if (isMap(get(cmd, "exprs")) && isCurveKind(c.kind)) checkHeldKeys("set", { ...c, ...(isMap(cmd.shape) ? { shape: cmd.shape } : {}) }, cmd.exprs);
            for (const [k, v] of Object.entries(cmd)) {
                if (k === "op" || k === "id" || k === "sketchConstraints" || k === "sketchEdits" || RUNTIME_KEYS.includes(k)) continue;
                // `exprs` merges: a key set to null goes (a number typed over an expression).
                c[k] = k === "exprs" ? mergeExprs(c.exprs, kept(v)) : kept(v);
            }
            dropAirfoil(c, cmd);
            followSides(d, c);
            if (isCurveKind(c.kind)) followHeld(d, c);
            writeAny(d, n, c);
            break;
        }
        case "edit":
            editItems(d, get(cmd, "items"));
            break;
        case "surface": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const loops = loopsOf(get(cmd, "loops")) ?? fail("surface: no loops");
            writeItem(d, n, bodyOf(d, "surface", { loops }, loops.length - 1, get(cmd, "plane"), n));
            for (const l of loops) for (const k of l) consume(d, k);
            break;
        }
        case "sweep": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const k = need(d, idOf(get(cmd, "source")), op);
            const kind = kindIn(cmd);
            const c = bodyOf(d, kind, profileOf(k), 0, clone(k.plane), n);
            if (kind === "revolution") {
                const axis = get(cmd, "axis");
                if (axis === undefined) fail("sweep: no axis");
                c.axis = kept(axis);
                if (get(cmd, "angle") !== undefined) c.angle = clone(cmd.angle);
            } else {
                if (get(cmd, "height") !== undefined) c.height = clone(cmd.height);
                c.taper = orElse(get(cmd, "taper"), 0);
            }
            writeItem(d, n, c);
            consume(d, k.id);
            break;
        }
        case "solid":
        case "revolved": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const fi = need(d, idOf(get(cmd, "from")), op);
            const c = bodyOf(d, op === "solid" ? "solid" : "revolution", profileOf(fi), clone(fi.holes ?? null), clone(fi.plane), n);
            if (fi.pivot !== undefined) c.pivot = clone(fi.pivot);
            c.transform = clone(fi.transform ?? {});
            if (op === "solid") {
                if (get(cmd, "height") !== undefined) c.height = clone(cmd.height);
                c.taper = orElse(get(cmd, "taper"), 0);
            } else {
                const axis = get(cmd, "axis");
                if (axis === undefined) fail("revolved: no axis");
                c.axis = kept(axis);
                if (get(cmd, "angle") !== undefined) c.angle = clone(cmd.angle);
                c.sheet = false;
            }
            c.from = fi.id;
            writeItem(d, n, c);
            consume(d, fi.id);
            break;
        }
        case "lofted": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const fi = need(d, idOf(get(cmd, "from")), op);
            const gi = need(d, idOf(get(cmd, "to")), op);
            const sheet = isCurveFields(fi);
            const c = bodyOf(d, "loft", profileOf(fi), sheet ? 0 : clone(fi.holes ?? null), clone(fi.plane), n);
            c.sheet = sheet;
            if (!sheet) {
                if (fi.pivot !== undefined) c.pivot = clone(fi.pivot);
                c.transform = clone(fi.transform ?? {});
            }
            const riding = (g) => {
                const p = profileOf(g);
                const out = p.loops ? { loops: p.loops } : { source: p.source };
                if (sheet) Object.assign(out, { pivot: [0, 0], transform: still() });
                else Object.assign(out, { pivot: clone(g.pivot ?? null), transform: clone(g.transform ?? {}) });
                if (g.plane !== undefined) out.plane = clone(g.plane);
                if (g.name !== undefined) out.name = clone(g.name);
                if (!sheet) out.from = g.id;
                return out;
            };
            c.to = riding(gi);
            const via = idsOf(get(cmd, "via")).filter((v) => d.item(v)).map((v) => readItem(d, v));
            if (via.length) c.via = via.map(riding);
            if (!sheet) c.from = fi.id;
            writeItem(d, n, c);
            consume(d, fi.id);
            consume(d, gi.id);
            for (const v of via) consume(d, v.id);
            break;
        }
        case "swept": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const fi = need(d, idOf(get(cmd, "from")), op);
            const path = need(d, idOf(get(cmd, "path")), op).id;
            const curve = isCurveFields(fi);
            const c = bodyOf(d, "sweep", profileOf(fi), curve ? 0 : clone(fi.holes ?? null), clone(fi.plane), n);
            c.sheet = curve;
            if (!curve) {
                if (fi.pivot !== undefined) c.pivot = clone(fi.pivot);
                c.transform = clone(fi.transform ?? {});
                c.from = fi.id;
            }
            c.path = path;
            writeItem(d, n, c);
            consume(d, fi.id);
            break;
        }
        case "primitive": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const kind = kindIn(cmd);
            const c = { id: n, name: d.nameFor(kind), kind };
            if (get(cmd, "plane") !== undefined) c.plane = clone(cmd.plane);
            const dims = get(cmd, "dims");
            if (dims === undefined) fail("primitive: no dims");
            Object.assign(c, { parts: [], dims: kept(dims), pivot: [0, 0], transform: still() });
            writeItem(d, n, madeTail(c, true));
            break;
        }
        case "pipe": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const path = need(d, idOf(get(cmd, "path")), op);
            const c = { id: n, name: d.nameFor("pipe"), kind: "pipe" };
            if (path.plane !== undefined) c.plane = clone(path.plane);
            const dims = get(cmd, "dims");
            Object.assign(c, { parts: [], path: path.id });
            if (dims === undefined) fail("pipe: no dims");
            Object.assign(c, { dims: kept(dims), pivot: [0, 0], transform: still() });
            writeItem(d, n, madeTail(c, true));
            break;
        }
        case "join": case "cut": case "intersect": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const parts = idsOf(get(cmd, "parts"));
            const first = need(d, parts[0], op);
            // A cut or an intersection hides its parts; a join takes them (and what they
            // were made of) along.
            if (op !== "join") for (const p of parts) hide(d, need(d, p, op).id);
            const c = { id: n, name: d.nameFor(op), kind: op };
            if (first.plane !== undefined) c.plane = clone(first.plane);
            Object.assign(c, { parts: kept(get(cmd, "parts")), pivot: pivotOf(first), transform: still() });
            madeTail(c, true);
            if (get(cmd, "flush")) c.flush = true;
            writeItem(d, n, c);
            if (op === "join") for (const p of parts) consume(d, p);
            break;
        }
        case "shell": case "thicken": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const src = need(d, idOf(get(cmd, "source")), op);
            const c = { id: n, name: d.nameFor(op), kind: op };
            if (src.plane !== undefined) c.plane = clone(src.plane);
            c.parts = [src.id];
            if (get(cmd, "thickness") !== undefined) c.thickness = clone(cmd.thickness);
            if (op === "shell") {
                const open = get(cmd, "open");
                if (open === undefined) fail("shell: no open");
                c.open = kept(open);
                c.openRefs = get(cmd, "openRefs") ? kept(cmd.openRefs) : null;
                // A live command's references (the page picked them on the solid).
                if (get(cmd, "faceRefs") !== undefined) c.faceRefs = kept(cmd.faceRefs);
            }
            Object.assign(c, { pivot: pivotOf(src), transform: still() });
            writeItem(d, n, madeTail(c, true));
            consume(d, src.id);
            break;
        }
        case "trim": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const sheet = need(d, idOf(get(cmd, "sheet")), op);
            const tool = need(d, idOf(get(cmd, "tool")), op).id;
            hide(d, sheet.id);
            const c = { id: n, name: d.nameFor("trim"), kind: "trim" };
            if (sheet.plane !== undefined) c.plane = clone(sheet.plane);
            Object.assign(c, { parts: [sheet.id, tool], drop: [], tool, pivot: pivotOf(sheet), transform: still() });
            writeItem(d, n, madeTail(c, true));
            break;
        }
        case "face": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const src = need(d, idOf(get(cmd, "from")), op);
            const c = { id: n, name: d.nameFor("face"), kind: "face" };
            const face = get(cmd, "face");
            // Flat: the item stands on the face's own plane (`facePlane`).
            const plane = get(cmd, "curved") ? clone(src.plane) : `face:${src.id}:${face === null || face === undefined ? "null" : String(face)}`;
            if (plane !== undefined) c.plane = plane;
            c.parts = [src.id];
            if (face !== undefined) c.face = clone(face);
            c.ref = get(cmd, "ref") ? kept(cmd.ref) : null;
            if (get(cmd, "faceRefs") !== undefined) c.faceRefs = kept(cmd.faceRefs);
            Object.assign(c, { pivot: [0, 0], transform: still() });
            writeItem(d, n, madeTail(c, true));
            break;
        }
        // Named with the solids' counter.
        case "prism": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const sheet = need(d, idOf(get(cmd, "from")), op);
            const c = { id: n, name: `${d.model.label("prism")} ${d.count("solid")}`, kind: "prism" };
            if (sheet.plane !== undefined) c.plane = clone(sheet.plane);
            c.parts = [sheet.id];
            if (get(cmd, "height") !== undefined) c.height = clone(cmd.height);
            Object.assign(c, { pivot: pivotOf(sheet), transform: still() });
            writeItem(d, n, madeTail(c, false));
            consume(d, sheet.id);
            break;
        }
        case "press": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const from = get(cmd, "from");
            let faces;
            if (Array.isArray(from)) faces = idsOf(from);
            else {
                const one = idOf(from);
                if (one === undefined) fail("press: no face");
                faces = [one];
            }
            for (const f of faces) need(d, f, op);
            const first = need(d, faces[0], op);
            const src = need(d, idsOf(first.parts)[0], op);
            const c = { id: n, name: d.nameFor("press"), kind: "press" };
            if (src.plane !== undefined) c.plane = clone(src.plane);
            c.parts = faces.slice();
            if (get(cmd, "height") !== undefined) c.height = clone(cmd.height);
            Object.assign(c, { pivot: pivotOf(src), transform: still() });
            writeItem(d, n, madeTail(c, false));
            for (const f of faces) consume(d, f);
            consume(d, src.id);
            break;
        }
        case "rechamfer": case "remove": case "refillet": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const face = need(d, idOf(get(cmd, "from")), op);
            const src = need(d, idsOf(face.parts)[0], op);
            const name = op === "remove" ? `${get(cmd, "what") === "chamfer" ? "Unchamfer" : "Unfillet"} ${d.count("remove")}` : d.nameFor(op);
            const c = { id: n, name, kind: op };
            if (src.plane !== undefined) c.plane = clone(src.plane);
            c.parts = [face.id];
            if (op === "refillet") {
                if (get(cmd, "radius") !== undefined) c.radius = clone(cmd.radius);
            } else Object.assign(c, { radius: orElse(get(cmd, "radius"), 0), what: orElse(get(cmd, "what"), null) });
            Object.assign(c, { pivot: pivotOf(src), transform: still() });
            writeItem(d, n, madeTail(c, true));
            consume(d, face.id);
            consume(d, src.id);
            break;
        }
        case "fillet": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const src = need(d, idOf(get(cmd, "source")), op);
            hide(d, src.id);
            const style = orElse(get(cmd, "style"), "round");
            const c = { id: n, name: d.nameFor(style === "chamfer" ? "chamfer" : "fillet"), kind: "fillet", style };
            if (src.plane !== undefined) c.plane = clone(src.plane);
            Object.assign(c, { parts: [src.id], edges: [] });
            if (get(cmd, "radius") !== undefined) c.radius = clone(cmd.radius);
            Object.assign(c, { tool: src.id, pivot: pivotOf(src), transform: still() });
            writeItem(d, n, madeTail(c, true));
            break;
        }
        // A body pattern: the group and its instances (`writeGroup`); the sources stay.
        case "pattern": {
            const n = cmdId(cmd, "id", op);
            const sources = idsOf(get(cmd, "sources"));
            if (!sources.length) fail("pattern: nothing to pattern");
            for (const s of sources) if (!isBody(d.item(s))) fail(`pattern: #${s} is not a body`);
            d.bump(n);
            const c = { id: n, name: d.nameFor("pattern"), kind: "pattern", sources };
            for (const k of PLACEMENT_KEYS) if (k !== "across" && get(cmd, k) !== undefined) c[k] = kept(cmd[k]);
            // The dialog's fields typed as expressions (`set`'s `exprs`).
            if (isMap(get(cmd, "exprs"))) {
                knownNames(d, op, Object.values(cmd.exprs));
                checkFollows(d, op, c, cmd.exprs, d.params());
                c.exprs = mergeExprs(undefined, kept(cmd.exprs));
            }
            c.instances = idsOf(get(cmd, "instances"));
            c.hidden = false;
            writeGroup(d, n, c);
            break;
        }
        // A cut's or a join's tool patterned on its target: the item takes the feature's place.
        case "pattern_feature": {
            const n = cmdId(cmd, "id", op);
            const feature = idOf(get(cmd, "feature"));
            const f = feature === undefined ? undefined : d.item(feature);
            if (!f) fail("pattern_feature: no feature");
            if (f.kind !== "cut" && f.kind !== "join") fail(`pattern_feature: #${feature} is not a cut or a join`);
            d.bump(n);
            const fields = {};
            for (const k of PLACEMENT_KEYS) if (k !== "across" && get(cmd, k) !== undefined) fields[k] = kept(cmd[k]);
            writeItem(d, n, featurePattern(d, n, need(d, feature, op), d.nameFor("pattern"), fields));
            consume(d, feature);
            break;
        }
        // A mirror: of bodies, as new bodies (a group, as a pattern) or joined to its mirror;
        // of a feature, its tool mirrored on its target.
        case "mirror": {
            const n = cmdId(cmd, "id", op);
            const plane = get(cmd, "plane");
            if (!planeThere(d, plane)) fail("mirror: no plane");
            const objects = orElse(get(cmd, "objects"), "bodies");
            const name = () => `${d.model.label("mirror")} ${d.count("mirror")}`;
            if (objects === "feature") {
                const feature = idOf(get(cmd, "feature"));
                const f = feature === undefined ? undefined : d.item(feature);
                if (!f) fail("mirror: no feature");
                if (f.kind !== "cut" && f.kind !== "join") fail(`mirror: #${feature} is not a cut or a join`);
                d.bump(n);
                writeItem(d, n, featurePattern(d, n, need(d, feature, op), name(), { type: "mirror", across: clone(plane) }));
                consume(d, feature);
                break;
            }
            if (objects !== "bodies") fail("mirror: `objects` is not bodies or feature");
            const sources = idsOf(get(cmd, "sources"));
            if (!sources.length) fail("mirror: nothing to mirror");
            for (const s of sources) if (!isBody(d.item(s))) fail(`mirror: #${s} is not a body`);
            const operation = orElse(get(cmd, "operation"), "new");
            if (operation === "new") {
                d.bump(n);
                const c = { id: n, name: name(), kind: "pattern", sources, type: "mirror", across: clone(plane), instances: idsOf(get(cmd, "instances")), hidden: false };
                writeGroup(d, n, c);
                break;
            }
            if (operation !== "join") fail("mirror: `operation` is not new or join");
            if (sources.length !== 1) fail("mirror: a join mirrors one body");
            const src = need(d, sources[0], op);
            // Joined in one (`solid.mirror_join`) only for a SHEET touching the plane: the
            // kernel's mirror_join is a sheet's (it refuses a closed solid touching the plane:
            // "edge_continuity: edge 0 bounds 4 face(s)"), so a solid is always a mirrored copy
            // and a join, touching or not. Touching: the command's own word (the page's, off
            // the body's bounds), else the bounds off the evaluated document.
            let touch = false;
            if (d.resultKind(src.id) === "sheet") {
                touch = get(cmd, "touch");
                if (typeof touch !== "boolean") {
                    const { origin, normal } = planeAt(d, "mirror", plane);
                    touch = touchesPlane(d.bounds(src.id), origin, normal);
                }
            }
            d.bump(n);
            const c = { id: n, name: name(), kind: "mirror" };
            if (src.plane !== undefined) c.plane = clone(src.plane);
            Object.assign(c, { parts: [src.id], across: clone(plane), touch, pivot: pivotOf(src), transform: still() });
            writeItem(d, n, madeTail(c, true));
            consume(d, src.id);
            break;
        }
        // An annotation of a body: its PMI entries (`pmi`) on the body's faces and edges,
        // the body passed through and hidden, as a fillet stands in for its solid.
        case "annotate": {
            const n = cmdId(cmd, "id", op);
            d.bump(n);
            const src = need(d, idOf(get(cmd, "source")), op);
            hide(d, src.id);
            const c = { id: n, name: d.nameFor("annotate"), kind: "annotate" };
            if (src.plane !== undefined) c.plane = clone(src.plane);
            Object.assign(c, { parts: [src.id], pmi: Array.isArray(get(cmd, "pmi")) ? kept(cmd.pmi) : [] });
            Object.assign(c, { tool: src.id, pivot: pivotOf(src), transform: still() });
            writeItem(d, n, madeTail(c, true));
            break;
        }
        case "split": {
            const target = need(d, idOf(get(cmd, "target")), op);
            idsOf(get(cmd, "ids")).forEach((n, side) => {
                d.bump(n);
                const c = { id: n, name: d.nameFor("split"), kind: "split" };
                if (target.plane !== undefined) c.plane = clone(target.plane);
                c.parts = [target.id];
                const cutter = get(cmd, "cutter");
                if (cutter !== undefined) c.cutter = kept(cutter);
                Object.assign(c, { side, pivot: pivotOf(target), transform: still() });
                writeItem(d, n, madeTail(c, true));
            });
            consume(d, target.id);
            break;
        }
        // A version-1 file's items, whole: refused (see the header).
        case "state":
            fail("state: a version-1 forge file's items are not loaded; open a document");
            break;
        default:
            if (!partOps(d, cmd, (nodes) => {
                const set = new Set(nodes);
                const items = model.items().filter((it) => set.has(it.of !== undefined ? it.node : model.node(headId(it.id))?.meta?.forge?.node)).map((it) => it.id);
                deleteItems(d, model, items, nodes);
            })) fail(`unknown command ${op}`);
    }
    finish(d, cmd);
    rewriteCopies(d);
    writeSketchNodes(d);
    return d;
}

/// The sketch item a curve head lies on (its `sketch`, else its `frame`: a sketch's head id);
/// undefined for none.
function sketchUnder(d, nd) {
    const f = isMap(nd) ? (typeof nd.sketch === "string" ? nd.sketch : nd.frame) : undefined;
    const s = typeof f === "string" ? itemOfId(f) : undefined;
    return s !== undefined && f === headId(s) && isSketch(d.item(s)) ? s : undefined;
}

/// Every sketch this command touched -- its head, or the head of a curve on it (as the draft
/// has the curve, or as the model had it: a curve moved off it or removed) in `d.over` -- its
/// node's `entities` and `constraints` as the forge's session of it gives them
/// (`sketchLists`: the curves where their shapes are, the records the session applies),
/// written where they differ. A sketch with no records, or none the session holds, has no lists. Each one with lists has
/// its head in `d.sketchesWritten` (the guard probes them) and its lists in `d.sketchLists`
/// (for the guard's words). A record's expression that names something the document lacks is
/// written as the record's stored value. A sketch with live features (`liveFeatures`: its
/// `sketch_pattern` groups -- a group written touches its sketch -- and its polygons whose
/// sides follow an expression) has lists even with no records, `features` among them, and
/// each of its patterns' copy items is synced to the session's copies (`syncCopies`); the
/// copies are no curves of the session.
function writeSketchNodes(d) {
    const touched = new Set(d.upgrade ?? []);
    for (const id of d.over.keys()) {
        const n = ownerOf(id);
        if (n === undefined || id !== headId(n)) continue;
        if (isSketch(d.item(n))) touched.add(n);
        for (const nd of [d.node(id), d.model.node(id)]) {
            const s = sketchUnder(d, nd);
            if (s !== undefined) touched.add(s);
            const mf = nd?.meta?.forge;
            if (mf?.kind === "sketch_pattern" && typeof mf.plane === "number" && isSketch(d.item(mf.plane))) touched.add(mf.plane);
        }
    }
    d.sketchesWritten ??= new Set();
    d.sketchLists ??= new Map();
    let params;
    for (const s of [...touched].sort((a, b) => a - b)) {
        const head = d.node(headId(s));
        if (head?.kind !== "sketch") continue;   // a stand-in holds no lists
        const sketch = readItem(d, s, { raw: true });
        // a record's expression naming what the document does not have (another client's
        // `=ghost`) goes in as its stored value: the node would not validate
        params ??= d.params();
        const known = (t) => typeof t === "string" && t.startsWith("=") && references(t).every((x) => Object.hasOwn(params, x));
        const records = (Array.isArray(sketch.constraints) ? sketch.constraints : []).filter(isMap)
            .map((k) => (Object.hasOwn(k, "expr") && !known(k.expr) ? (({ expr: _, ...rest }) => rest)(k) : k));
        let want = { entities: undefined, constraints: undefined, features: undefined };
        const live = liveFeatures(d, s, params);
        let moved = new Map();
        const onSketch = curvesOnSketch(d, s, true).filter((c) => isCurveKind(c.kind) && !isCopyFields(c));
        if (records.length || live.features.length || onSketch.some((c) => heldFields(c).length || cornerRadius(c))) {
            const curves = sidedCurves(heldCurves(d, onSketch, params), live.features);
            heldRefusal(d, s, { ...sketch, constraints: records }, curves, live.features);
            let m;
            try {
                m = buildModel(d.kernel, { ...sketch, constraints: records }, curves, { features: live.features });
            } catch (e) {
                throw featureRefusal(d, e);
            }
            try {
                const lists = sketchLists(m, curves, records, { w: d.kernel, exprs: live.exprs });
                d.sketchLists.set(s, { lists, curves, records, names: live.features.map((f) => nameText(readItem(d, f.item, { raw: true }).name)) });
                // nothing the session holds (records on no curve): no lists, as with no records
                if (lists.entities.length || lists.constraints.length) want = { entities: lists.entities, constraints: lists.constraints, features: lists.features };
                d.liveCopies ??= new Map();
                for (const g of live.groups) d.liveCopies.set(g, featureCopies(d.kernel, m, g));
                // a live feature can move curves the page's session did not (a record on a
                // copy moves its source): their items keep the session's solved shapes
                if (live.features.length) moved = new Map(writeBack(d.kernel, m, new Map(curves.map((c) => [c.id, c]))).map((x) => [x.id, x.shape]));
            } finally {
                freeModel(d.kernel, m);
            }
        }
        const fields = {};
        for (const k of SKETCH_NODE_LISTS) if (!same(head[k], want[k])) fields[k] = want[k] === undefined ? null : want[k];
        if (Object.keys(fields).length) d.set(headId(s), fields);
        if (want.entities !== undefined) d.sketchesWritten.add(headId(s));
        else d.sketchesWritten.delete(headId(s));
        for (const g of live.groups) syncCopies(d, g, readItem(d, g, { raw: true }));
        // its curves whose switch (`switchOf`) is not their head's, or that its live features
        // moved (at their solved shapes): written again
        for (const c of curvesOnSketch(d, s, true)) {
            const h = d.node(headId(c.id));
            if (!isCurveKind(c.kind) || isCopyFields(c) || !h || h.kind === "value.unresolved") continue;
            if (moved.has(c.id) && !isLivePolygon(c)) {
                writeItem(d, c.id, { ...c, shape: { ...c.shape, ...moved.get(c.id) } });
                continue;
            }
            const sw = switchOf(d, c.id, c);
            // a live polygon's sides named again where its count moved
            if (isSwitched(h) !== (sw !== undefined) || (isLivePolygon(c) && sw && !same(h.entities, sw.entities))) writeItem(d, c.id, c);
        }
    }
}

/// Kernel words about sketch node `lists` (a `sketchLists` of the page's `curves` and
/// `records`) in the forge's: "constraint i" as the record it came from ("diameter 3") or the
/// curve it is part of ("Polygon 1's own constraint"); an entity id `` `<n>:<spot>` `` as its
/// curve's name; a feature ("circular pattern 0", the node's feature index) as its item's
/// name (`names`: the node's features' item names, in order; Decision 5).
function nodeWords(lists, curves, records, text, names = []) {
    const curveOf = (n) => curves.find((c) => c.id === n);
    return String(text)
        .replace(FEATURE_WORDS, (m, j) => names[Number(j)] ?? m)
        .replace(/\bconstraint (\d+)/g, (m, i) => {
            const f = lists.from[Number(i)];
            if (f?.record !== undefined) {
                const k = records.find((x) => x.id === f.record);
                return k ? `${String(k.kind).replace(/_/g, " ")} ${k.id}` : m;
            }
            return f?.curve !== undefined ? `${curveName(curveOf(f.curve))}'s own constraint` : m;
        })
        .replace(/`(\d+):[a-z_:0-9]+`/g, (m, n) => (curveOf(Number(n)) ? curveName(curveOf(Number(n))) : m));
}

/// The guard: the probe `statuses` of a batch of draft `d`, asked for the heads of the
/// sketches it wrote; refused where one does not evaluate ("Sketch 1: the document cannot hold
/// the sketch the forge solved: <the kernel's words in the forge's names>").
function sketchGuard(d, statuses) {
    if (!Array.isArray(statuses)) return;
    for (const id of d.sketchesWritten ?? []) {
        const st = statuses.find((x) => x?.id === id);
        if (!st || st.state === "ok") continue;
        const s = itemOfId(id);
        const got = d.sketchLists?.get(s);
        const why = String(st.error ?? st.state).replace(new RegExp(`^${id}: `), "");
        const words = got ? nodeWords(got.lists, got.curves, got.records, why, got.names) : why;
        fail(`${d.item(s)?.name ?? `Sketch ${s}`}: ${SKETCH_REFUSED}${words}`);
    }
}
const SKETCH_REFUSED = "the document cannot hold the sketch the forge solved: ";

/// The sketches to upgrade on load, ids ascending; what `upgrade_sketches` writes:
/// - an old file's (B5): each sketch head whose `forge_constraints` holds a record and whose
///   `entities` is absent or empty;
/// - a file whose counts another client changed (Correction 5): each sketch with a live
///   feature behind its count (`countsBehind`).
export function sketchesToUpgrade(model) {
    const out = new Set(countsBehind(model).map((b) => b.sketch));
    for (const it of model.items()) {
        if (it.of !== undefined || !isSketch(it)) continue;
        const head = model.node(headId(it.id));
        if (head?.kind !== "sketch" || !Array.isArray(head.forge_constraints) || !head.forge_constraints.some(isMap)) continue;
        if (Array.isArray(head.entities) && head.entities.length) continue;
        out.add(it.id);
    }
    return [...out].sort((a, b) => a - b);
}

/// How many new copy ids an upgrade of `model` takes (`upgrade_sketches`' `copies`): the
/// copies each pattern behind its count (`countsBehind`) makes past its `instances`.
export function copiesToUpgrade(model) {
    return countsBehind(model).reduce((sum, b) => sum + (b.ids === undefined ? 0 : Math.max(0, b.want - b.ids)), 0);
}

/// The live features of `model`'s sketches whose items stand at another count than the one
/// their expressions give now (a parameter changed by another client, Correction 5): `[{
/// sketch, item, want, have, ids? }]`.
/// - A sketch pattern: `want` the copies its counts make, `have` its copy items, `ids` its
///   `instances`' length.
/// - A live polygon: `want` its evaluated sides, `have` the entities its chain names.
/// A count that is no count (2.5, 1, a polygon past 3-64) is left out: the document says
/// why, as it did before the file was saved.
function countsBehind(model) {
    const d = new Draft(model);
    const out = [];
    for (const it of model.items()) {
        if (it.of !== undefined || !isSketch(it) || model.node(headId(it.id))?.kind !== "sketch") continue;
        let live;
        try {
            live = liveFeatures(d, it.id);
        } catch {
            continue;
        }
        for (const f of live.features) {
            if (f.kind === "polygon") {
                const head = model.node(headId(f.item));
                if (head?.kind !== "curve.from_sketch_chain" || !Number.isInteger(f.sides) || f.sides < 3 || f.sides > 64) continue;
                const have = Array.isArray(head.entities) ? head.entities.length : 0;
                if (have !== f.sides) out.push({ sketch: it.id, item: f.item, want: f.sides, have });
                continue;
            }
            const whole = (x, min) => Number.isInteger(x) && x >= min;
            const placements = f.kind === "circular" ? (whole(f.count, 2) ? f.count : 0) : whole(f.count1, 1) && whole(f.count2, 1) ? f.count1 * f.count2 : 0;
            if (placements < 2) continue;
            const want = (placements - 1) * f.sources.length;
            let have = 0;
            for (const c of model.items()) if (c.of === undefined && isPatternCopy(c) && readItem(d, c.id, { raw: true }).pattern === f.item) have++;
            if (have !== want) out.push({ sketch: it.id, item: f.item, want, have, ids: f.items.length });
        }
    }
    return out;
}

/// The sketches of an upgrade (draft `d`) the probe `statuses` refuse: left as they are, the
/// rest upgraded (`skip`).
function upgradeRefused(d, statuses) {
    if (d.op !== "upgrade_sketches" || !Array.isArray(statuses)) return [];
    return (d.upgrade ?? []).filter((s) => {
        const st = statuses.find((x) => x?.id === headId(s));
        return st !== undefined && st.state !== "ok";
    });
}
const withSkipped = (cmd, more) => ({ ...cmd, skip: [...idsOf(get(cmd, "skip")), ...more] });

/// After every command (forge.js 1142-1150): a structural command's sketches' pruned
/// constraints, and the curves its red records moved.
function finish(d, cmd) {
    const list = get(cmd, "sketchConstraints");
    if (Array.isArray(list)) {
        for (const entry of list) {
            const n = idOf(get(entry, "sketch"));
            if (n === undefined || !isSketch(d.item(n))) continue;
            const cs = get(entry, "constraints");
            if (cs === undefined) continue;
            writeItem(d, n, { ...readItem(d, n), constraints: kept(cs) });
        }
    }
    if (get(cmd, "sketchEdits")) editItems(d, get(cmd, "sketchEdits"));
}

/// The command as the kernel would read it off the page's JSON.
const asJson = (cmd) => JSON.parse(JSON.stringify(cmd) ?? "null");

/// Every item the model lists, as the page holds it: its page fields read off its nodes
/// (`readItem`), `id` among them, in the model's order. A held body has what a new quick solid
/// has where its nodes say nothing (the page reads its plane, pivot, transform and place), and
/// the look its held node's `meta.colour` gives, as the 0.14 layer listed it.
export function pageItems(model) {
    const d = new Draft(model);
    return model.items().map((it) => {
        const c = readItem(d, it.id);
        return c.kind === "held" ? heldDefaults(model, c) : c;
    });
}

/// A held body's fields, the ones its nodes do not hold filled in (see `pageItems`).
function heldDefaults(model, c) {
    const nd = typeof c.node === "string" ? model.node(c.node) : undefined;
    const out = { ...c };
    const fill = (k, v) => { if (out[k] === undefined) out[k] = v; };
    fill("sheet", heldOf(nd ?? { kind: "" }) === "sheet");
    fill("plane", "top");
    fill("parts", []);
    fill("pivot", [0, 0]);
    fill("transform", { tx: 0, ty: 0, angle: 0, scale: 1 });
    fill("holes", 0);
    fill("axis", null);
    fill("angle", 0);
    fill("source", null);
    fill("place", { offset: [0, 0, 0], turn: [0, 0, 0] });
    const look = heldLook(nd?.meta);
    if (look) fill("look", look);
    return out;
}

/// The look a held node's `meta` gives (`colour` as `#rrggbb`, or three or four numbers in
/// 0..1), as the page's `look`; undefined for none.
function heldLook(meta) {
    let colour = get(meta, "colour");
    if (colour === undefined) colour = get(meta, "color");
    if (typeof colour === "string" && /^#[0-9a-fA-F]{6}$/.test(colour)) return { colour: colour.toLowerCase() };
    if (!Array.isArray(colour) || (colour.length !== 3 && colour.length !== 4) || !colour.slice(0, 3).every((x) => typeof x === "number")) return undefined;
    const hex = colour.slice(0, 3).map((x) => { const v = Math.round(Math.min(Math.max(x, 0), 1) * 255); return (Number.isNaN(v) ? 0 : v).toString(16).padStart(2, "0"); });
    return { colour: `#${hex.join("")}` };
}

/// The items `cmd` would leave (`pageItems` of its ops on a draft of the model), nothing
/// applied: what the page prunes a structural command's constraints against.
export function itemsAfter(model, cmd, env) {
    const d = build(model, asJson(cmd), env, new Map());
    return pageItems(model.over(d.order.map((id) => d.node(id)), d.metaMoved ? d.forge() : undefined));
}

/// `cmd` as the batch `command` would apply, applied to nothing: built, its ops tried on a
/// scratch copy (`document_probe`), and an item whose node the kernel refuses written as a
/// stand-in instead, as `command` does. What the worker answers a page's command with that
/// needs built geometry; the page applies it as it is.
export function commandBatch(kernel, model, doc, cmd, env) {
    cmd = asJson(cmd);
    env ??= { kernel, picks: docPicks(kernel, doc, model) };
    const broken = new Map();
    for (;;) {
        const d = build(model, cmd, env, broken);
        const ops = d.metaMoved ? [...d.ops, metaOp(d.forge())] : d.ops;
        const batch = { op: "batch", ops, message: `forge: ${opOf(cmd)}` };
        let statuses;
        try {
            statuses = JSON.parse(call(kernel, "cadaclysm_blacksmith_document_probe", doc, JSON.stringify(batch), JSON.stringify([...(d.sketchesWritten ?? [])])));
        } catch (e) {
            const m = /^i(0|[1-9][0-9]*)(?:_[^:\s]*)?: /.exec(e.message);
            const n = m ? Number(m[1]) : undefined;
            if (n !== undefined && d.written.has(n) && !broken.has(n) && d.node(headId(n)) && d.node(headId(n)).kind !== "value.unresolved") {
                broken.set(n, e.message);
                continue;
            }
            throw e;
        }
        let refused;
        try {
            refused = upgradeRefused(d, statuses);
            if (!refused.length) sketchGuard(d, statuses);
        } finally {
            call(kernel, "cadaclysm_blacksmith_document_probe_end", doc);
        }
        if (refused.length) {
            cmd = withSkipped(cmd, refused);
            continue;
        }
        return batch;
    }
}

/// The ops of `cmd` on the model's document (see the header).
export function commandOps(model, cmd, env) {
    const d = build(model, asJson(cmd), env, new Map());
    return d.metaMoved ? { ops: d.ops, meta: d.forge() } : { ops: d.ops };
}

const NO_OPS = JSON.stringify({ op: "batch", ops: [] });

/// One command as one commit (see the header).
export function command(kernel, model, doc, cmd, env) {
    cmd = asJson(cmd);
    // Refused while a preview or a batch is open, as the 0.14 layer was: the commit would go
    // into it (the page ends a drag's preview before it sends a command). An empty probe
    // asks, in the kernel's words.
    call(kernel, "cadaclysm_blacksmith_document_probe", doc, NO_OPS, "[]");
    call(kernel, "cadaclysm_blacksmith_document_probe_end", doc);
    env ??= { kernel, picks: docPicks(kernel, doc, model) };
    const broken = new Map();
    for (;;) {
        const d = build(model, cmd, env, broken);
        const ops = d.metaMoved ? [...d.ops, metaOp(d.forge())] : d.ops;
        const batch = { op: "batch", ops, message: `forge: ${opOf(cmd)}` };
        if (d.sketchesWritten?.size) {
            let statuses;
            try {
                statuses = JSON.parse(call(kernel, "cadaclysm_blacksmith_document_probe", doc, JSON.stringify(batch), JSON.stringify([...d.sketchesWritten])));
            } catch {
                statuses = undefined;
            }
            if (statuses !== undefined) {
                let refused;
                try {
                    refused = upgradeRefused(d, statuses);
                    if (!refused.length) sketchGuard(d, statuses);
                } finally {
                    call(kernel, "cadaclysm_blacksmith_document_probe_end", doc);
                }
                if (refused.length) {
                    cmd = withSkipped(cmd, refused);
                    continue;
                }
            }
        }
        // an upgrade with nothing to write: no commit
        if (d.op === "upgrade_sketches" && !ops.length) return { changed: [], op: batch, skipped: d.skipped };
        let changed;
        try {
            changed = JSON.parse(call(kernel, "cadaclysm_blacksmith_document_apply", doc, JSON.stringify(batch), undefined));
        } catch (e) {
            // A node of an item this command wrote is refused: that item is a stand-in.
            const m = /^i(0|[1-9][0-9]*)(?:_[^:\s]*)?: /.exec(e.message);
            const n = m ? Number(m[1]) : undefined;
            if (n !== undefined && d.written.has(n) && !broken.has(n) && d.node(headId(n)) && d.node(headId(n)).kind !== "value.unresolved") {
                broken.set(n, e.message);
                continue;
            }
            throw e;
        }
        model.refresh(changed, batch);
        // A sketch copy's curves of a kind not copied (`copySketch`).
        return d.skipped === undefined ? { changed, op: batch } : { changed, op: batch, skipped: d.skipped };
    }
}

