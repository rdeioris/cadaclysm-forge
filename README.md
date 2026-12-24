# cadaclysm forge

A parametric CAD modeller that runs in the browser and makes exact B-rep solids. Sketch
curves on a plane, hold them with constraints and dimensions, then extrude, revolve,
sweep, loft, join, cut, fillet, chamfer and shell them. **Sketch › pattern** and
**Sketch › mirror** copy curves, and **Solid › pattern** and **Solid › mirror** copy bodies
or a feature. Each copy is history, so an edit of the original reaches every copy. Every
body is an exact NURBS and analytic boundary representation built by the
[cadaclysm](https://cadaclysm.blitter.studio/) CAD kernel. Edits replay through the
document's history, and **the result downloads as a STEP file**: real solids that other CAD
tools open as solids, not triangle soup.

Bodies can carry PMI (GD&T): the Annotate tool puts datums, dimensions (a value with its
limits), geometric tolerances (a class, a zone, datum references) and notes on a solid's
faces and edges. They are drawn in the view, stay on their faces through later features
such as a cut or a fillet, are saved in the document, and the STEP export writes them as
AP242 semantic PMI.

**Linked parts** bring another document's bodies in, linked to its file. **insert part** (Solid
tab, `parts`) picks a cadaclysm-blacksmith document. You then choose which bodies, the
configuration and parameter overrides. The bodies arrive as ordinary bodies, ready to move, join,
cut or fillet. The **links** list then shows each part's file and whether it changed since its copy
was taken. **check** reads the files, **update** takes a changed file's new copy in as one undoable
step, and **relink**, **break**, **edit** and **remove** do what they say. A part marked **auto**
is updated by itself when the document opens. Opening a document never reads a part file on its
own: the copy kept in the document is what builds until you update it. Link paths are relative
to the **parts folder**, the document's own folder, which the list asks for once.

A part can also be a **CAD file**: STEP, IGES, SAT, `.3dm`, Parasolid (`.x_t`, `.x_b`) or `.brep`.
It is converted when you pick it, in the background, with its progress shown and a cancel. Its
bodies come in at their true size, whatever unit the file is in (a `.brep` names none and is read
as millimetres), under the file's own names and in its colours, one colour a body. They are exact
bodies like any other. The document keeps the converted copy and the link to the CAD file, so
check, update, relink, break, edit and remove work as they do for a document; there are no
parameters or configurations to set. When the file changes, an update matches its bodies to the
ones you already have by name, place and shape, so a cut or a fillet on one stays on it. A body no
longer in the file is an error on that body alone. Open surfaces are marked `(surface)` and left
unticked where the file has solids too. Mesh files (STL, OBJ, ...) and files with no body are
refused. The insert is one step in the timeline, holding the bodies and nothing of the file's own
history. A large file says what it will cost before it goes in: a converted copy takes its size
twice in the saved document, and one over 150 MB is refused. On a kernel after 0.17.1 the limit is
500 MB, and a large document is saved compressed (below).

The forge is open source under the Apache License 2.0. It runs on the cadaclysm web
package, the kernel and its 3D view compiled to WebAssembly. That package is the
closed-source part. `npm run setup` fetches it from the
[SDK's releases](https://github.com/rdeioris/cadaclysm-sdk/releases), and it is never
committed here. The page is plain ES modules with no build step. Everything runs in your
browser, and nothing is uploaded.

## Downloads

The top bar has four export buttons. Each one writes the selected solids, or every visible
solid when nothing is selected:

| button | what you get | kernel call |
|---|---|---|
| **step** | **the exact B-reps, one solid per body, in the document's unit (mm, inch or m)** | `cadaclysm_blacksmith_step` for one body, `cadaclysm_blacksmith_step_assembly` for several (each body a named part) |
| stl | a binary STL (ASCII where the page runs in a frame) | `cadaclysm_blacksmith_mesh_file` |
| glb | a binary glTF, each body a named node in its colour and material | `cadaclysm_blacksmith_mesh_file` |
| obj | an OBJ, each body a named object | `cadaclysm_blacksmith_mesh_file` |

The STEP file is written from the same solids the view draws, straight off the document
(`cadaclysm_blacksmith_document_result_solid`). It contains no mesh. The headless check
(below) downloads it for every example and counts the `MANIFOLD_SOLID_BREP`s in it.
**save** (or Ctrl+S) writes the document itself, asking for its name each time (it offers the
name last opened or saved, `forge.json` at first), and **load** opens one.

## Tools

The move, pattern and mirror tools on the Sketch and Solid tabs, and Sketch › copy to plane.
Each OK is one command, one timeline chip and one undo. **M** opens move on what is selected:
Solid › move on bodies, Sketch › move on curves. Selecting a body or curves shows no
manipulator; it shows only inside a move. The browser's **duplicate** on a sketch
copies the whole sketch on its own plane: its curves, their constraints and construction
flags. Duplicating curves, or Copy in Sketch › move, takes their construction flags and
the constraints among the copied curves: dimensions (a `=param` still drives the copy),
horizontal, vertical, tangent, coincident and equal. A constraint that names a curve
left behind, or an axis, is not copied, and neither is a fix.
`examples/pattern-mirror.json` (written by
`scripts/pattern-example.mjs`) holds a sketch pattern cut through a plate, a body pattern
and a body mirror.

| tab | tool | what it makes | kernel call |
|---|---|---|---|
| Sketch | airfoil | a NACA 4- or 5-digit section (by code, or a 4-digit's camber, position and thickness) placed by its leading edge, with a chord and an angle: one spline, its ends meeting at a closed trailing edge (an open one is closed by a line held to both ends); selected, its fields edit it again until a control point is dragged | `cadaclysm_blacksmith_naca_parse`, `cadaclysm_blacksmith_naca_spline` |
| Sketch | pattern | copies of the picked curves on the same sketch, circular about the origin or a picked point (count, angle) or rectangular (two directions, counts and spacings), live: one item per copy, held by constraints so the original's size and the step drive them and a count can be an expression | `cadaclysm_blacksmith_sketch_pattern_circular`, `cadaclysm_blacksmith_sketch_pattern_rectangular` on the sketch session |
| Sketch | mirror | the picked curves reflected across a line of the sketch, held symmetric to the originals | `cadaclysm_blacksmith_sketch_mirror` on the sketch session |
| Sketch | move | the selected curves of one sketch slid and turned as a block in its plane (x, y, angle) about a pivot (their box's middle, or a snapped point), or copies of them so moved; on a constrained sketch what is held to them follows. The manipulator: arrows, plane squares and arcs; Shift drags free of the steps; click a handle to type a value | the sketch session's solve (`cadaclysm_blacksmith_sketch_drag`) where it has constraints |
| Sketch | copy to plane | a sketch, its curves and constraints on another plane | none (page) |
| Solid | move | every selected body (a pattern group: its instances) slid and turned about a pivot -- the middle of their box, or a snapped point (Set pivot, or Ctrl-click the manipulator's centre) -- by the manipulator or typed X, Y, Z and angles in world or object axes, or from one picked point to another; or copies of them so moved. The manipulator: arrows, plane squares and arcs; Shift drags free of the steps; click a handle to type a value | each body's place, its `solid.transform` |
| Solid | pattern | bodies: a pattern group and one body per copy, circular about an axis, rectangular, or along a path; a feature: the cut or join placed again on its target | `placements.circular` / `placements.rectangular` / `placements.along` with `solid.pattern` and `solid.nth`; `solid.pattern_feature` |
| Solid | mirror | bodies: a new mirrored body each, or the body joined with its mirror; a feature: the cut or join repeated across the plane | `placements.mirror` with `solid.pattern` and `solid.nth`; `solid.mirror` and `solid.join` (`solid.mirror_join` for a sheet on the plane); `solid.pattern_feature` |

**Sketch patterns are live.** Sketch › pattern makes one item per copy under a pattern group. A
count (and the second direction's count) takes a number or `=expression`, for example
`=holes`, and the copies follow every change of the parameter, in one commit and one undo.
Reopen the pattern to change its counts, angle, spacings or centre. **Explode** returns plain
curves and drops the pattern. Deleting a single copy is refused; deleting the group takes its
copies, and deleting, trimming or merging a source curve, or the curve the centre is on, takes
the pattern with it. A polygon's `sides` takes an
expression the same way, from 3 to 64. The `params` command reaches them with the keys
`count:<item>`, `count2:<item>` and `sides:<item>`; the saved file keeps them in the sketch
node's `features`. A count changed outside the forge, by another program on the
saved file, is synced when the file loads.

**A sketch's constraints are listed.** While a sketch or one of its curves is selected, the
Constraints section under the dialog lists the sketch's constraints, one row each: the kind,
with the glyph its mark has in the view (tangent, radius, coincident, horizontal, distance,
fix, ...), and the curves and points it holds, by name. A dimension's row shows its value,
with the expression that drives it (`arm = 40`); a driven one reads `(6) driven`. The summary
at the top counts them and gives the solver's state: fully constrained, the degrees of
freedom left, or over-constrained, naming the conflicting constraints; redundant ones and
ones the sketch could not apply are counted and marked on their rows. The pointer over a row
lights the constraint and its curves in the view; a click selects it, as a click on its mark
does. A dimension's value is typed in place (a number or `=expression`, Enter sets it), and
the row's ✕ deletes the constraint: each is one commit and one undo. The list reads the
sketch's session: the kernel's `sketch_constraint_kind`, `_refs`, `_value` and `_driving`,
and `sketch_diagnose` for the state. The section folds from its head.

## Parameters

**parameters** in the top bar opens the Parameters panel: the document's named parameters,
one row each (name, expression, value), an **add** button, and a filter above 12 rows. A
value is a number or an expression of the other parameters (`4.5 in`, `top_z - plate_t`).
Every number field of a body, a plane or a tool takes an expression the same way: type
`arm_r` or `top_z / 2 + plate_t / 2` and the field shows its value with an ƒx mark; focus
shows the text again. `name = value` in a field makes the parameter and links the field in
one step. A change in the panel moves every field that uses the parameter, a pattern's
instances with its count, in one commit and one undo; a rename rewrites every expression
that names it; a delete is refused while anything uses it, with *replace with its value*.
The expressions are the document's own (`=...` in the node fields, `pi` among its words),
so the file stays parametric for every reader. A sketch's driving dimension takes an
expression the same way, in the dialog or over its label (`ƒx ⌀22`), and so does every
number of a sketch curve: a line's ends, a rectangle's corners and corner radius, a circle's centre and radius,
an arc's ends and middle, a polygon's centre, radius, sides and angle, an ellipse's centre
and semi-axes, a polyline's and an open spline's points. The node holds the text where the
number is (`"point": ["=top_z - plate_t", 0]`), the canvas draws it as a dimension from the
sketch's origin marked ƒx, and Delete on that dimension, or a number typed over the field,
makes it a number again. A held number that fights a dimension is refused, naming it.
Fillet on one rectangle on a sketch rounds its corners and leaves it a rectangle: its fields
keep their expressions, its `r` field (0 for square corners) takes one too, and the node holds
an arc at each corner, tangent to both sides; a radius that leaves a side no length is refused.
Off a sketch, and on other curves, fillet makes a polycurve. A
sketch's dimensions
live in the document: its node holds the sketch's points and constraints, and the document
solves it. A parameter changed anywhere -- in the panel, or by another program on the saved
file -- moves the sketch and what is built on it, and there is nothing to recompute. A driven
dimension reports the geometry and takes none. A file from an older forge, whose sketches hold
their dimensions only for the forge, is upgraded once when it opens: one commit, *Upgrade
sketches* on the timeline, which one undo takes back.

A field can follow geometry. While a field has focus, Alt-click a body to follow it
(`Top plate.min.z`): a list under the pointer offers the body's max and min along each axis
and its centroid's coordinates, the one the clicked face points along picked first; Enter
takes it. The field follows when the body moves. It shows the body's name and stores its id,
so renaming the body renames what every field shows. A body's and a plane's own fields, and
parameters, may follow a body; a sketch dimension may not. A body something follows is not
deleted: the forge names the fields that follow it, with *replace with its value*.

### Configurations

A configuration is a named set of parameter values, kept in the document itself: the file's
`configurations` list (each a name and the values it overrides) and the active
`configuration`, as the kernel writes them, so every reader of the file sees them, and a
part brought in with Insert offers them. The Parameters panel lists them in a picker above
the rows, **(as written)** first (the document's own values). Picking one rebuilds the
model at its values in one commit, and one undo goes back. **+** adds a configuration with
the values shown now, makes it the active one and puts its name up to type over
(`Config 1`, Enter keeps it). **rename** renames the active one, and **✕** deletes it, which
takes the model back to the document's own values. While a configuration is active, a value
typed in the panel is that configuration's own; the document's value stays. The row is
marked, its tooltip gives the document's value, and **↺** puts that value back. A new
parameter goes into the document, for every configuration, and deleting one takes it out of
every configuration too. What another program wrote into a configuration (bodies it
suppresses or hides, its label or material) is kept as it was.

Not yet: a body's X, Y or Z expression is written against its sketch plane's position when
it is typed, so moving that plane later leaves the body where the plane takes it until the
parameter changes again; a sketch dimension or a curve field cannot follow a body; a
polygon's angle takes a number while its sides follow a parameter; an ellipse follows a
parameter through its own fields only, not a dimension on its centre; and a closed spline and a
polycurve cannot follow a parameter: their points take numbers, and a change that would move
one is refused, naming it. A field whose number the forge works out itself (one no single node
field holds, such as a coil's wire) is saved at the active configuration's value, so another
program that opens the file at a different configuration sees that number as saved. A
configuration's suppressed and hidden bodies are kept but not edited.

## Architecture

```mermaid
flowchart LR
    subgraph Page["page (index.html, forge.js)"]
        UI["ribbon, browser, history bar,<br/>2D overlay, sketch tools,<br/>constraint solver"]
        PR["page replica<br/>blacksmith document"]
        PW["kernel wasm<br/>(page instance)"]
        UI -- "forge-commands.js: command → batch op" --> PR
        PR -- "document_apply, cheap evaluate,<br/>preview, undo / redo" --> PW
    end
    subgraph Worker["module worker (forge-worker.js)"]
        SC["forge-scene.js<br/>worker replica"]
        WW["kernel wasm<br/>(worker instance)"]
        V["View<br/>WebGPU or WebGL2<br/>on an OffscreenCanvas"]
        SC -- "document_evaluate_with, result_solid,<br/>face_ref / find_face, step, mesh_file" --> WW
        SC -- "showSolid, showCurves,<br/>setFaceColours" --> V
    end
    Page -- "open · op · preview / endPreview · undo / redo / switch<br/>resolve · pick · eval · export · wanted · skip" --> Worker
    Worker -- "progress · built / failed / forgotten<br/>resolved · picked · evaluated · exported · opFailed · crashed" --> Page
    Page -- "view.create (the canvas) · view.input · view.pick · view.call" --> V
    V -- "view.frame · view.tapped · view.picked · view.ready" --> Page
```

### The page and the worker

The page and a module worker each hold a replica of one document, in their own instance
of the wasm module.

- **The page** (`forge.js`) turns every tool into a forge command. `forge-commands.js`'s
  `command` writes the command into the document as one batch op, applies it to the page's
  replica (`cadaclysm_blacksmith_document_apply`), and posts the same op to the worker. Both
  replicas therefore save the same bytes. The page's items are read straight off the
  document's nodes (`forge-model.js`), kept up to date from the set of nodes each commit,
  undo or redo changed, so a command costs what its own batch costs, however long the
  document is. The page evaluates its replica cheaply
  (`cadaclysm_blacksmith_document_evaluate(doc, true)`). That pass covers curves, sketches
  and frames. The bodies stay pending, so the kernel's heavy work never blocks the page's
  thread. From that pass the page learns the key each body must come back with and any
  error a curve or sketch has. Sketch constraints are solved on the page, synchronously, in
  a wasm sketch session (`forge-constraints.js`).
- **The worker** (`forge-worker.js`, `forge-scene.js`) evaluates its replica in full with
  `cadaclysm_blacksmith_document_evaluate_with`. That call reports each node as it runs, and
  the worker forwards those reports as `progress` messages (node, phase, step of steps,
  elapsed time). The page shows them as a progress card once a body has been building for
  150 ms. After each evaluation the worker posts `built` or `failed` for every body whose
  node changed. A `built` message carries the body's table (bounds, face kinds, edges,
  closure) and its face references. The geometry itself stays in the worker, where the View
  draws it.
- **Commands that need built geometry**, such as a sketch on a new face or a pick that has
  no reference yet, go to the worker as `resolve`. The worker works out the op on its
  evaluated replica (`commandBatch`) and answers `resolved`. The page then applies that op and
  sends it back like any other. `pick` asks for the references of picked faces or edges.
- **Crash quarantine.** If the wasm traps, the instance is poisoned. The worker posts
  `crashed` with the node that was running (every heavy node reports `start` before it
  runs). The page makes a new worker, opens it from the page's own save, and leaves that
  node out (`cadaclysm_blacksmith_document_set_skip`). The node then shows an error, and
  whatever reads it is blocked. The node is tried again as soon as its key moves, after an
  edit of it or of what it reads, an undo or a load (`createQuarantine` in
  `forge-scene.js`).
- **Drags.** A drag previews each frame on both replicas
  (`cadaclysm_blacksmith_document_preview`) without recording it. When the drag ends, the
  preview is taken back and the drag commits as a single command.

### How blacksmith calls make exact solids

A forge document is a *blacksmith document*, the kernel's own node-graph document format
(see the [SDK](https://github.com/rdeioris/cadaclysm-sdk)). Each forge item is the nodes
that build it: a head node `i<n>` that what reads the item names, and helper nodes
`i<n>_<role>` before it (a body's profile, its in-plane move, ...). The page's own fields,
such as an item's kind or a fillet's edge numbers, sit in the head node's `meta.forge`, and
the counters and the next free id in the document's `forge` meta. `forge-model.js`'s header
is the whole layout. `forge-commands.js` writes a command's nodes, and `forge-picks.js`
turns picks into references. The nodes are all of kinds in the kernel's standard registry. There are curves (`curve.line`,
`curve.spline`, `curve.polycurve`, ...), sketches and frames (`sketch`, `frame.on_face`,
`frame.tilted`, ...), and solids (`solid.extrude`, `solid.revolve_in_plane`,
`solid.sweep`, `solid.loft_through`, `solid.cut`, `solid.fillet`, `solid.shell`, ...).
An Annotations item is a chain of `solid.pmi` nodes, one a PMI entry, on the body it annotates.
The kinds come from `cadaclysm_blacksmith_document_kinds()`, which `forge-commands.js`
checks every node against. The kernel evaluates the graph into exact B-rep solids made of NURBS and analytic
surfaces.

Picks are references into the B-rep. Faces carry the solid's own B-rep face index, and
edges carry the kernel's edge number. When a command keeps a pick, it stores a geometric
reference, eight numbers per face from `cadaclysm_blacksmith_face_ref` (and
`cadaclysm_blacksmith_edge_ref` for edges). On every later evaluation the face is found
again with `cadaclysm_blacksmith_find_face` / `_find_edge`. A pick therefore keeps naming
the same face after an edit upstream rebuilds the solid and renumbers its faces.

All of this goes through the package's public exports: `cadaclysm_blacksmith_*`, `View`
and the loader's `load`. Run `grep -ho "cadaclysm_blacksmith_[a-z_]*" *.js | sort -u` to
list every call.

### The history model

A blacksmith document is a commit log of node operations, with undo, redo and branches.
Each forge command is one commit, a batch op with the message `forge: <op>` (`forge: primitive`,
`forge: fillet`, `forge: set`, ...). The history bar under the views steps through the
commits. Undo and redo are the document's own (`cadaclysm_blacksmith_document_undo` /
`_redo`), and the branch calls (`_branch_new`, `_branch_switch`, ...) keep alternatives.
The saved file is the document's own JSON (`cadaclysm_blacksmith_document_save`) with the
whole log, so the SDK's `Document` can open what the forge saved and re-evaluate it.
A document of more than about 20 MB is saved as `.json.gz` where the kernel can
(`cadaclysm_blacksmith_document_save_gzip`, after 0.17.1; `forge-file.js`): each large value is
written once, and 0.17.1 does not open it. **load** takes either, by what the file holds.

### Linked parts

A linked part `<c>` is three things in the document (`forge-links.js`'s header):
- the document component `<c>`: the part file's state, kept whole, with its `link` (a path
  and `auto_update`);
- a `component.derive` node `p_<c>`: the bodies chosen, the configuration and the parameter
  overrides;
- one `value` node per body, `p_<c>__<key>` = `=p_<c>.bodies.<key>`, with `meta.show`.

Those value nodes are *held* bodies (`forge-model.js`), so every body tool takes them as it
takes a held body from another app. The commands are `part`, `part_edit`, `part_update`,
`relink`, `unlink` and `part_remove`. Each is one batch like every other command, replicated to
the worker as its op.
- An update re-applies the `component` op with the file's new text, which keeps the link. Undo
  and redo therefore need nothing of their own.
- The worker evaluates again on a changed set that lists `components`, even though no node
  changed.
- The list (`forge-links-panel.js`) reads the links off the document after every change
  (`cadaclysm_blacksmith_document_check_links_from` with no sources). It compares each part's
  copy hash with the one it last checked, so a part that changed since its check shows
  "unchecked" again.
- A CAD file's component is its conversion (`forge-cad.js`): a part document written as text,
  a `solid.body` or `sheet.body` node and a `part.body` for each body, in the file's unit, which
  the derive scales to the document's. A `cad` node in it carries what the page needs later: the
  digest of the file's bytes, and each body's key, name, box and face count. The digest decides
  whether the file changed, never the conversion, so a newer kernel that writes a body slightly
  differently does not make every part read as changed. `matchKeys` gives a new version's bodies
  the keys of the old ones.
- The conversion runs in a worker of its own (`forge-cad-worker.js`), one per file; a cancel
  terminates it. The kernel hands bodies over in the file's unit without naming it, so the unit
  is read off the file's header (`declaredUnit`); `test/forge-cad.mjs` holds that against the
  kernel's own conversion to metres.
- Before a large op or load the page and the worker ask the kernel for the memory in one piece
  (`forge-memory.js`): 0.17.1's allocator grows 64 KB at a time, and a browser's cost of a growth
  rises with the memory there is. A later kernel does this itself.
- The part's `component.derive` node keeps the same description of the CAD file (`meta.forge.cad`),
  so the list never reads the whole document for it. The timeline of a large document is read
  without the bodies too (`forge-history.js`).
- Files are read in the browser: Chromium keeps a `showDirectoryPicker` handle for the
  session and reads it fresh on every check; other browsers take the folder through
  `<input webkitdirectory>`.

### Drawing

The worker owns the package's `View`. It draws with WebGPU, or with WebGL2 where the browser
has no WebGPU (`?backend=webgl2` forces the fallback). The page transfers its canvas to the
worker as an `OffscreenCanvas` (`pkg/viewer-client.js` on the page, `pkg/viewer-host.js` in
the worker). A body is shown with `View.showSolid` from the solid handle. On WebGPU the View
draws the B-rep's exact surfaces (`surfaces: "exact"`), and on WebGL2 it draws the kernel's
triangles (0.5 mm). Faces are numbered as the B-rep numbers them, on both backends and in
picks, `setFaceColours` and the export tables. A trim's ghost, the faces a trim will drop,
is the trimmed solid shown with `showSolid`'s `faces` option, which takes that subset of
B-rep face numbers and draws them without edges. The page sends the list of what to show
(`wanted`, keyed so unchanged items are not re-sent, `forge-items.js`). The worker shows it
again by itself whenever a body is rebuilt.

### Four viewports and input routing

One canvas holds four viewports: Top, Perspective, Front and Right (`View.setViewports`).
Top, Front and Right are orthographic, each on its origin plane over its grid. Perspective
is a free-flying camera standing on the Top grid. Perspective fills the area at first. The
view bar (Top / Front / Right / Perspective / ⊞) shows one view or all four, and the page
sends the View device-pixel rects (`setViewportRects`; a hidden viewport gets an empty
rect and keeps its camera). The page keeps no camera of its own. Each `view.frame` carries
every viewport's matrices, and `projection.js` reads them back for the overlay and its hit
tests. Camera moves that read a camera and write it back, such as looking square at a
tilted sketch and back again (`forge.aim`, `forge.lookAway`) or the depth range
(`forge.radius`), run in the worker in one call (`forge-cameras.js`), so no gesture can
land between the read and the write.

A transparent 2D overlay on the page, the same size as the canvas, draws the viewport names,
the active border, sketch handles, dimensions, the manipulator (`manipulator.js`) and the
view cube (`view-cube.js`). **The overlay takes every pointer event.** The page first claims
what is its own: a handle, the gizmo, the view cube, a viewport's name, or a curve being
drawn. Everything else goes through `forge-input.js`'s router to the View's own gesture
handler (`view.input`, in device pixels). A left drag turns the camera in Perspective and
pans an orthographic view. Alt + left drag orbits the pivot, the right button pans, and the
wheel zooms. WASD flies in Perspective, sent as key events. Nothing moves until the pointer
has travelled 3 CSS pixels, so a click does not nudge the view. A press the View judges to
be a tap comes back as `view.tapped` with the press's sequence number, and the page then
runs the click where the press landed. A click on a body asks the View for a pick
(`view.pick`). The worker maps the hit to the body and its B-rep face (`view.picked`).

In a sketch a click selects only curves. "In a sketch" means the Sketch tab shows and a sketch, or a curve on a sketch or an origin plane, was the last thing selected (`sketching()`). A click that misses every curve clears the selection and stays in the sketch, so it never selects the solid behind. Bodies stay selectable from the browser. The Solid tab, selecting a body, or Esc with nothing armed leaves the sketch. Tools that take a face or an edge, the snaps, Alt-click references and Measure still see bodies.

### Snapping and Measure

A sketch point snaps onto what is under the pointer. While a curve is drawn or any of its
handles dragged, each move also asks the View for its snap (`client.snap`, `view.snap`), and
the answer comes back a moment later as `view.snapped`.
- The worker marks a snap with the body or the page curve it lies on, or neither.
- `forge-snap.js` keeps the snaps on bodies and on curves, from any sketch, and the grid's.
  Those are a vertex, an edge's or a segment's midpoint, a circle's centre, a quadrant, and
  a point on an edge or a face.
- On one of a curve's own points (an end, a corner, a midpoint, a centre, a quadrant), the page
  takes the point from the curve's shape, since the View's float32 copy is micrometres off.
- The page drops the 3D point onto the sketch plane along its normal.
- A curve end in the same sketch that the page finds itself wins. It is the only snap that
  adds a coincident constraint.
- Every other snap is coordinates only: nothing in the document names what it lies on.

The grid snap lies on the sketch plane (`setWorkPlane`) at the step set under **snap ▾** in
the top bar, beside a switch for each kind. The drawn grid follows the step, and the
settings are kept in `localStorage`. Alt held snaps nothing. The curve in hand, being drawn
or with a handle dragged, is drawn on the overlay until it is let go. The View would otherwise
show it a step behind the pointer, nearer than anything a snap is aimed at.

**Inspect › measure** takes two clicks in any view, snapped onto bodies and curves. It draws
the segment over the views and says its length and dx, dy, dz in the status line, with the
radius where a point snapped to a circle's centre. Nothing goes into the document.

## Setup

You need Node.js 20 or later.

```bash
npm install
npm run setup
```

`npm run setup` puts the cadaclysm web package's `pkg/` folder here. That folder holds the
WebAssembly module (the kernel and the View), its loader (`index.js`) and `view.js`. It also
holds the page modules that go with the View, which the forge imports from there instead of
keeping copies: `viewer-host.js` and `viewer-client.js` (a View in a worker, drawing a
canvas the page hands over) and `view-canvas.js` (the canvas's capped drawing size). The
forge needs the SDK's web package 0.17 or later (setup fetches 0.17.1), which has the
document calls the node layer reads with (`document_nodes`, `document_revision`,
`document_probe`, `document_meta`, ...), the profile calls the sketch tools use
(`profile_from_pieces`, `profile_fillet_corner`, ...) and the `solid.transform` and
`value.unresolved` kinds. The examples are in the 0.15 node layout. A file saved by the
forge on the 0.14 package holds `forge.*` nodes, which this forge does not write; a kernel
without those kinds refuses such a file, and the page shows the kernel's words.

## Run

```bash
npm run serve
```

Then open http://localhost:8000/ (`npm run serve -- 9000` uses another port). Any static
server works, as long as it serves `.wasm` files as `application/wasm`. Open an example with
`?open=`, for example http://localhost:8000/?open=examples/kinds-quick.json, or use **load**
on any file in `examples/`. Add `&backend=webgl2` to try the WebGL2 path.

### Licensing the module

Without a license, the module runs in full and prints a notice in the browser console
whenever a STEP file is written. For a site other people use, put your license
(`cadaclysm.lic`, as its URL or its text) in `LICENSE` at the top of `forge-worker.js`. See
https://cadaclysm.blitter.studio/license. `*.lic` files are git-ignored.

## Test

```bash
npm test
```

`npm test` runs the node tests under `test/` against `pkg/`, each in its own process.
`node test/run.mjs forge-scene` runs only the files whose names contain a word.

- `forge-scene.mjs` and `forge-step.mjs` open the pinned documents (the examples and a few
  fixtures), build every body in the worker's scene and compare it with the figures in
  `test/fixtures/forge-pins.json` (volume, area, faces, edges, bounds). `forge-document.mjs`
  covers the document layer: commands, the items read back, old files, and the time an
  extrude takes on the longest example (at most 6.5 ms, a median of 9: a loaded machine can
  miss it, so rerun that file alone). They also cover
  STEP and mesh export, picks, undo, redo, branches, drags and the crash quarantine.
- `forge-model.mjs`, `forge-commands.mjs` and `forge-picks.mjs` test the node layout, each
  command's nodes and the picks. `golden.mjs` replays the recorded sequences in
  `test/fixtures/golden/` and checks every step's items and bodies.
- `forge-constraints.mjs` tests the sketch solver layer on a real wasm sketch session, and
  the constraint list's data (kinds, spots, values, expressions, the freedoms left).
- `private-models.mjs` runs the sketch checks of `sketch-checks.mjs` (every sketch upgraded,
  evaluated and drawn as its plain curves; one large parameter change against ten small
  steps) over the documents in the folder `FORGE_PRIVATE_MODELS` names, and prints counts
  only. Without the variable it skips.
- `forge-configs.mjs` tests configurations: add, rename, delete, switch and reset, each one
  commit with undo and redo; a value typed while one is active becoming its own; renames
  and deletes of parameters reaching them; what the forge does not edit kept; a live
  polygon's sides following a switch; and a save and load.
- `forge-exprs.mjs` tests the expression fields' text (numbers, expressions, `name = value`,
  references, renames, names refused, references to bodies shown by name), checks the words
  it knows against the kernel's, and renames every recorded expression both ways, its own
  and the kernel's `param_rename`: byte for byte the same.
- `forge-input.mjs`, `forge-cameras.mjs`, `forge-order.mjs`, `forge-items.mjs`,
  `forge-wanted.mjs`, `projection.mjs`, `view-cube.mjs`, `manipulator.mjs` and
  `worker-crash.mjs` test the input routing, the cameras, the command order, the shown-item
  sync, the overlay and the worker's trap handling. `forge-snap.mjs` tests the snap settings
  and which of the View's snaps the page takes.

The headless check loads the real page in an installed Chrome or Edge, over the DevTools
protocol, with no extra dependency:

```bash
npm run test:browser                        # examples/box-fillet.json
node test/browser.mjs --all                 # every example
node test/browser.mjs --all --webgl2        # the same on the WebGL2 fallback
node test/browser.mjs --all --out test/out  # plus a screenshot and the STEP file of each
```

For each example, the check serves the page with `scripts/serve.mjs` and opens the
document. It checks that every body builds with the pinned errors (none in the examples) and
that the bodies are drawn, by picking faces under a grid of points in the views. It clicks
**step** and checks that the download is a STEP file with at least one solid, or exactly the
pinned count where `forge-pins.json` has one (`solids`: 9 for pattern-mirror). Any error the
page or its worker logs fails the check. Then, unless `--no-snap` is passed, it runs the
snap check in box-fillet's Top view with real pointer events:
- Measure reads one box edge as 20 mm.
- A line drawn onto two corners lands on them exactly.
- A line begun at another line's end starts there.
- Grid snaps land on the step.
- With Alt held, nothing snaps.
- A rectangle runs from another line's exact middle to a grid crossing.
- A rectangle corner dragged in 2 px steps lets go exactly on a third line's middle.

The checks after it each have a `--no-...` flag (the list is at the top of `test/browser.mjs`).
The constraint list check selects a constrained sketch and reads its list, then hovers, selects,
types into and deletes rows with real pointer events, and checks the commits and undo.
The references check Alt-clicks the plates of a standoff with real pointer events and follows
them through a move, a rename, a parameter and a delete; `--shots <dir>` saves its
screenshots. Chrome is found in the usual places. Pass
`--chrome <path>` or set `CHROME` to use another browser.

## Files

| | |
|---|---|
| `index.html`, `forge.js` | the page: tools, panels, the overlay, the page replica |
| `forge-model.js`, `forge-commands.js`, `forge-picks.js` | the document layer: the items read off the blacksmith nodes, commands → batch ops, picks → references |
| `forge-constraints.js`, `forge-sketch.js`, `forge-curves.js` | sketch constraints, the sketch geometry on the kernel's profile calls, and edge-list and closure text |
| `forge-worker.js`, `forge-scene.js` | the module worker: the full evaluation, bodies, export, quarantine |
| `forge-items.js`, `forge-wanted.js` | what the View shows, synced by key |
| `forge-input.js`, `forge-cameras.js`, `forge-order.js` | input routing, camera moves in the worker, command order |
| `forge-exprs.js` | expression text: what a typed field holds, references, renames, values against the parameters |
| `forge-snap.js` | snapping onto bodies and the grid: the settings, which View answers count |
| `projection.js`, `view-cube.js`, `manipulator.js`, `forge-move.js` | the overlay's maths, the view cube, the move sessions' manipulator, a move about a pivot composed into a body's place |
| `examples/` | example documents |
| `scripts/setup.mjs`, `scripts/serve.mjs`, `scripts/pattern-example.mjs` | fetch the package; a static server; write `examples/pattern-mirror.json` |
| `test/` | node tests, `browser.mjs` (the headless check), fixtures |

## License

The forge's own code is under the Apache License 2.0 (see [LICENSE](LICENSE) and
[NOTICE](NOTICE)). The Quantico font is under the SIL Open Font License (see
[THIRD-PARTY.txt](THIRD-PARTY.txt)). The cadaclysm web package that `npm run setup` fetches
has its own license and is not part of this repository. The cadaclysm name and logo are not
covered by the Apache license.

Links: [cadaclysm SDK](https://github.com/rdeioris/cadaclysm-sdk) ·
[cadaclysm.blitter.studio](https://cadaclysm.blitter.studio/)
