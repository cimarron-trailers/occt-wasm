// SPDX-License-Identifier: MIT OR Apache-2.0
// SPDX-FileCopyrightText: Cimarron Trailers

/**
 * XCAF names are UTF-8 and XCAF colors are sRGB: upstream's fix of #427
 * (`1a50868`, "fix(facade): treat XCAF colors as sRGB and names as UTF-8"),
 * backported to the fork's v5.6.0 with its tests (upstream's
 * test/step-export-options.test.ts, the cases this base has).
 *
 * `#808080` is 128/255 = 0.50196 in sRGB. Taken as linear RGB it was written as
 * COLOUR_RGB 0.7366, and a name passed as UTF-8 was decoded byte by byte, so a
 * name with any character past ASCII arrived garbled in every reader. The fork's
 * own placed components (`addComponentAt`) take their names through the same
 * setter.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let kernel: any;

beforeAll(async () => {
    const jsPath = resolve(__dirname, "../dist/occt-wasm.js");
    const wasmPath = resolve(__dirname, "../dist/occt-wasm.wasm");
    const createModule = (await import(jsPath)).default;
    const Module = await createModule({
        locateFile: (path: string) => (path.endsWith(".wasm") ? wasmPath : path),
    });
    const mod = await import(resolve(__dirname, "../ts/src/index.ts"));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    kernel = new (mod.OcctKernel as any)(Module);
}, 30_000);

afterEach(() => kernel.releaseAll());
afterAll(() => kernel[Symbol.dispose]());

const GREY = 128 / 255;
const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Every COLOUR_RGB triple in a STEP file. */
function stepColors(step: string): number[][] {
    return [...step.matchAll(/COLOUR_RGB\('[^']*',\s*([-\d.E+]+),\s*([-\d.E+]+),\s*([-\d.E+]+)\)/g)].map((m) =>
        [m[1], m[2], m[3]].map(Number),
    );
}

/** Run `fn` with a document, closing it afterwards. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function withDoc<T>(doc: any, fn: (doc: any) => T): T {
    try {
        return fn(doc);
    } finally {
        doc.close();
    }
}

/** Depth-first walk of every label reachable from the roots. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function allLabels(doc: any): number[] {
    const seen: number[] = [];
    const visit = (label: number) => {
        if (seen.includes(label)) return;
        seen.push(label);
        doc.getChildren(label).forEach(visit);
        doc.getSubShapes(label).forEach(visit);
        const referred = doc.getReferredLabel(label);
        if (referred !== undefined && referred !== null && referred > 0) visit(referred);
    };
    doc.getRoots().forEach(visit);
    return seen;
}

describe("XCAF colors are sRGB", () => {
    it("writes an sRGB color to COLOUR_RGB unchanged", () => {
        const step: string = withDoc(kernel.createXCAFDocument(), (doc) => {
            doc.addShape(kernel.makeBox(10, 10, 10), { name: "grey", color: [GREY, GREY, GREY] });
            return doc.exportSTEP();
        });
        const colors = stepColors(step);
        expect(colors.length).toBeGreaterThan(0);
        for (const rgb of colors) {
            for (const c of rgb) expect(c).toBeCloseTo(GREY, 4);
        }
    });

    it("reads the same sRGB color back after a STEP round trip", () => {
        const step: string = withDoc(kernel.createXCAFDocument(), (doc) => {
            const label = doc.addShape(kernel.makeBox(10, 10, 10), { color: [GREY, 0.25, 1] });
            // Quantity_Color keeps single-precision components.
            expect(doc.getLabelInfo(label).color[0]).toBeCloseTo(GREY, 6);
            return doc.exportSTEP();
        });
        const colored = withDoc(kernel.importXCAFFromSTEP(step), (imported) =>
            allLabels(imported)
                .map((l) => imported.getLabelInfo(l))
                .filter((info) => info.hasColor),
        );
        expect(colored.length).toBeGreaterThan(0);
        expect(colored[0].color[0]).toBeCloseTo(GREY, 4);
        expect(colored[0].color[1]).toBeCloseTo(0.25, 4);
        expect(colored[0].color[2]).toBeCloseTo(1, 4);
    });

    it("hands glTF the linear factor of the sRGB color", () => {
        const glb: Uint8Array = withDoc(kernel.createXCAFDocument(), (doc) => {
            doc.addShape(kernel.makeBox(10, 10, 10), { color: [GREY, GREY, GREY] });
            return doc.exportGLTF();
        });
        const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
        const jsonLength = view.getUint32(12, true);
        const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
        const factor = json.materials[0].pbrMetallicRoughness.baseColorFactor;
        expect(factor[0]).toBeCloseTo(srgbToLinear(GREY), 4);
    });
});

describe("XCAF names are UTF-8", () => {
    const NAME = "Größe ø10 – 部品";

    it("reads a non-ASCII name back as set", () => {
        withDoc(kernel.createXCAFDocument(), (doc) => {
            const label = doc.addShape(kernel.makeBox(10, 10, 10), { name: NAME });
            expect(doc.getLabelInfo(label).name).toBe(NAME);
        });
    });

    it("keeps a non-ASCII name through a STEP round trip", () => {
        const step: string = withDoc(kernel.createXCAFDocument(), (doc) => {
            doc.addShape(kernel.makeBox(10, 10, 10), { name: NAME });
            return doc.exportSTEP();
        });
        expect(step).not.toContain("GrÃ¶Ãe");
        const names = withDoc(kernel.importXCAFFromSTEP(step), (imported) =>
            allLabels(imported).map((l) => imported.getLabelInfo(l).name),
        );
        expect(names).toContain(NAME);
    });

    it("keeps a placed component's and an assembly's non-ASCII names through the fork's export (addComponentAt)", () => {
        const step: string = withDoc(kernel.createXCAFDocument(), (doc) => {
            const part = doc.addShape(kernel.makeBox(10, 10, 10), { name: NAME });
            const root = doc.addAssembly({ name: "Bügel — 90°" });
            doc.addComponentAt(root, part, [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0], { name: "place_1 — Größe" });
            return doc.exportSTEPInUnit("MM");
        });
        const names = withDoc(kernel.importXCAFFromSTEP(step), (imported) =>
            allLabels(imported).map((l) => imported.getLabelInfo(l).name),
        );
        expect(names).toEqual(expect.arrayContaining([NAME, "Bügel — 90°", "place_1 — Größe"]));
    });
});
