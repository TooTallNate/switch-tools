/**
 * GTA III PS2. IMG v1 uses an external DIR in 2048-byte sectors.
 * RenderWare chunk layouts: GTAMods Wiki, IMG archive, RenderWare binary
 * stream file, Geometry and Texture Dictionary; PS2 raster transfers and
 * CLUT addressing: aap/librw src/ps2/ps2raster.cpp.
 */
import { trimGlyph, type BitmapFont, type RgbaImage } from '@tootallnate/bitmap-font';
export * from './model.js';
export * from './audio.js';
export * from './animation.js';
export * from './collision.js';
export * from './icon.js';
export * from './pose.js';
export * from './data.js';
import { chunks, text, view } from './rw.js';

export function readDir(bytes: Uint8Array, size: number) {
	const v = view(bytes);
	if (bytes.length % 32) throw new Error('Incomplete IMG directory');
	const entries = [];
	for (let i = 0; i < bytes.length; i += 32) {
		const offset = v.getUint32(i, true) * 2048;
		const length = v.getUint32(i + 4, true) * 2048;
		const name = text(bytes.subarray(i + 8, i + 32));
		if (!name || offset + length > size) throw new Error(`Invalid IMG entry: ${name}`);
		entries.push({ offset, length, name });
	}
	return entries;
}

export function readIde(source: string) {
	const names = new Map<string, string>();
	for (const line of source.split('\n')) {
		const match = /^\s*\d+\s*,\s*([^,\s]+)\s*,\s*([^,\s]+)/.exec(line);
		if (match) names.set(match[1].toLowerCase(), match[2].toLowerCase());
	}
	return names;
}

export interface Ps2Texture {
	name: string;
	width: number;
	height: number;
	depth: number;
	decode(): RgbaImage;
}

/** One TXD can contain many natives. Only expand pixels for the one requested. */
export function readTxd(bytes: Uint8Array): Ps2Texture[] {
	const dictionary = chunks(bytes).next().value;
	if (dictionary?.type !== 22) throw new Error('Not a RenderWare texture dictionary');
	const textures: Ps2Texture[] = [];
	for (const native of chunks(dictionary.data)) {
		if (native.type !== 21) continue;
		const [platform, label, , raster] = chunks(native.data);
		if (text(platform.data.subarray(0, 4)) !== 'PS2') throw new Error('Expected PS2 texture');
		const [header, pixels] = chunks(raster.data);
		const h = view(header.data);
		const width = h.getUint32(0, true), height = h.getUint32(4, true);
		const depth = h.getUint32(8, true), version = h.getUint16(14, true);
		const pixelSize = h.getUint32(48, true);
		const name = text(label.data);
		const data = pixels.data;
		const skip = version >= 2 ? 80 : 0; // GIFtag + transfer registers
		const palette = pixelSize + skip;
		if (!width || !height || width * height > 16777216 || ![4, 8, 16, 32].includes(depth) ||
			width * height * depth / 8 + skip > pixelSize || pixelSize > data.length ||
			(depth <= 8 && palette + (4 << depth) > data.length)) throw new Error(`Invalid PS2 raster: ${name}`);
		textures.push({ name, width, height, depth, decode(): RgbaImage {
			const rgba = new Uint8Array(width * height * 4);
			const swizzled = depth === 8 && version !== 0;
			const stride = Math.max(width, 16);
			for (let i = 0; i < width * height; i++) {
				let p = skip + i * 4;
				if (depth === 16) {
					const word = data[skip + i * 2] | data[skip + i * 2 + 1] << 8;
					for (let c = 0; c < 3; c++) rgba[i * 4 + c] = ((word >> (5 * c)) & 31) * 255 / 31;
					rgba[i * 4 + 3] = word & 0x8000 ? 255 : 0;
					continue;
				}
				if (depth === 4) {
					const idx = (data[skip + (i >> 1)] >> (4 * (i & 1))) & 15;
					p = palette + idx * 4;
				} else if (depth === 8) {
					let index = i;
					if (swizzled) {
						const y = Math.floor(i / width);
						const x = (i % width) ^ (((y >> 1 ^ y >> 2) & 1) << 2);
						const nx = (x & 7) | ((x >> 1) & ~7);
						const ny = (y & 1) | ((y >> 1) & ~1);
						index = ny * stride * 2 + nx * 4 + ((x >> 2) & 2) + ((y >> 1) & 1);
					}
					const idx = data[skip + index];
					p = palette + 4 * ((idx & ~24) | (idx & 8) << 1 | (idx & 16) >> 1);
				}
				rgba[i * 4] = data[p];
				rgba[i * 4 + 1] = data[p + 1];
				rgba[i * 4 + 2] = data[p + 2];
				rgba[i * 4 + 3] = Math.min(255, data[p + 3] * 2);
			}
			return { width, height, data: rgba };
		} });
	}
	return textures;
}

/**
 * FONTS.TXD/font1 is a 16-column sheet of 32×40 cells. The first
 * alphabet is upright, the second italic. Alias both cases to the
 * upright cells for the display face. Metrics inferred from ink bounds;
 * neither the title's custom joins nor its outline are part of this font.
 */
export function displayFont(image: RgbaImage): BitmapFont {
	if (image.width !== 512 || image.height !== 512) throw new Error('Expected GTA III font1 atlas');
	const glyphs: BitmapFont['glyphs'] = [];
	for (const char of ' !%+,-.0123456789:?ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
		const cp = char.charCodeAt(0), cell = cp - 32;
		const left = (cell % 16) * 32, top = Math.floor(cell / 16) * 40;
		const coverage = new Uint8Array(32 * 40);
		for (let i = 0; i < coverage.length; i++) {
			const alpha = image.data[((top + (i >> 5)) * 512 + left + i % 32) * 4 + 3];
			// Quantization noise at the far edge of otherwise empty cells.
			coverage[i] = alpha < 80 ? 0 : alpha;
		}
		const glyph = trimGlyph({ codepoints: cp >= 65 ? [cp, cp + 32] : [cp], advance: 10,
			x: 0, y: 0, width: 32, height: 40, coverage });
		glyph.x = 0;
		if (glyph.width) glyph.advance = glyph.width + 1;
		glyphs.push(glyph);
	}
	return { family: 'GTA III PS2 Display', emSize: 32, base: 32, lineHeight: 40, glyphs };
}
