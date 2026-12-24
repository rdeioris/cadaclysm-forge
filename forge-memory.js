// Room in the kernel's memory, asked for in one piece before a large text goes in.
//
// The kernel's allocator grows its WebAssembly memory 64 KB at a time, and a browser's cost of
// one growth rises with the memory there is already (0.3 ms at 64 MB, 3 ms at 1 GB in Chrome):
// a document of tens of megabytes, read into a fresh page, spent most of its time growing. A
// 7 MB STEP file's part took 11 s to insert and its document 21 s to reopen; with the memory
// asked for first, 3.4 s and 3.3 s. What is asked for is freed at once and stays the
// allocator's, so what follows fills it without growing.
//
//   reserve(kernel, bytes)        `bytes` more to fill (nothing for less than a megabyte; at
//                                 most `MOST`). Never throws: without the room it is only slower
//   reserveForOp(kernel, chars)   before `document_apply` of an op of `chars` characters
//   reserveForLoad(kernel, chars) before `document_load` of a file of `chars` characters

import { hasGzip } from "./forge-file.js";

const MB = 1048576;
/// The most asked for at once: the kernel takes no single piece of 2 GB or more.
export const MOST = 1800 * MB;
// The memory a character of text comes to, measured on parts of 29 and 39 MB.
const OP = 16, LOAD = 6.5;

export function reserve(kernel, bytes) {
    const n = Math.floor(Math.min(bytes, MOST) / 2);
    if (!(n >= MB / 2) || typeof kernel?.loadFont !== "function") return false;
    // A call that takes bytes and refuses these at the first four: they are copied in and freed,
    // twice over (the binding's copy and the font's), and nothing is kept.
    try { kernel.loadFont(new Uint8Array(n)); } catch { /* refused, as meant */ }
    return true;
}

// A kernel after 0.17.1 grows its memory by the piece itself.
export const reserveForOp = (kernel, chars) => (chars < MB || hasGzip(kernel) ? false : reserve(kernel, chars * OP));
export const reserveForLoad = (kernel, chars) => (chars < MB || hasGzip(kernel) ? false : reserve(kernel, chars * LOAD));
