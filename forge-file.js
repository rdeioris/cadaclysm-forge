// The document as a file: what a save writes and an open reads. No DOM: importable by the page,
// the worker and node.
//
// A document is saved as its text (`document_save`), which every kernel opens. A kernel after
// 0.17.1 also writes it compressed (`document_save_gzip`), each large value once: a document
// holding a large CAD file is a tenth to a fifth of its text so, and one past the longest string a
// browser holds (about 537 million characters) can be saved no other way. Such a file opens only
// on a kernel that writes it, so a document that is not large stays text.
//
//   hasGzip(kernel)              the kernel saves and opens compressed documents
//   LARGE_DOCUMENT               characters of text a document is saved compressed from
//   isGzip(file)                 a file as read (text or bytes) is compressed
//   charsOf(file)                about how many characters of text it holds
//   willGzip(kernel, chars)      a document of about `chars` characters is saved compressed
//   fileOf(kernel, doc, chars)   the document as a file: text, or bytes for one of about `chars`
//                                characters where the kernel can
//   readFile(blob)               a picked or fetched file: bytes for a compressed one, else text
//   highestId(file)              the highest item id (`i<n>`) any commit of the file names, 0 for
//                                none; a compressed file is read a piece at a time
//   nameFor(file, name)          the name a save offers: `.json`, or `.json.gz` when compressed

const K = "cadaclysm_blacksmith_";

export const LARGE_DOCUMENT = 20e6;
export const hasGzip = (kernel) => typeof kernel?.[`${K}document_save_gzip`] === "function";
export const isGzip = (file) => typeof file !== "string" && file?.[0] === 0x1f && file[1] === 0x8b;
export const charsOf = (file) => (typeof file === "string" ? file.length : isGzip(file) ? 5 * file.length : file.length);

export const willGzip = (kernel, chars) => chars >= LARGE_DOCUMENT && hasGzip(kernel);
export function fileOf(kernel, doc, chars = 0) {
    return willGzip(kernel, chars) ? kernel[`${K}document_save_gzip`](doc) : kernel[`${K}document_save`](doc);
}

export async function readFile(blob) {
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    return isGzip(head) ? new Uint8Array(await blob.arrayBuffer()) : blob.text();
}

export async function highestId(file) {
    let top = 0;
    const scan = (text) => { for (const x of text.matchAll(/"i(\d+)(?:_[^"]*)?"/g)) top = Math.max(top, +x[1]); };
    if (typeof file === "string") { scan(file); return top; }
    const reader = new Blob([file]).stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream()).getReader();
    // An id cut by the end of a piece is whole in the next one's scan.
    for (let rest = ""; ;) {
        const { done, value } = await reader.read();
        if (done) return top;
        const text = rest + value;
        scan(text);
        rest = text.slice(-200);
    }
}

export const nameFor = (compressed, name) => (compressed ? `${name.replace(/(\.json)?(\.gz)?$/i, "")}.json.gz` : name.replace(/\.gz$/i, ""));
