/**
 * RenderWare textures have two names: diffuse and optional opacity mask.
 * Native TXDs normally store the combined pixels. The same diffuse name
 * can thus identify several different images (opaque paint vs a grille).
 */
import type { Ps2Texture } from './index.js';

export function textureKey(name: string, mask: string): string {
	return `${name.toLowerCase()}\0${mask.toLowerCase()}`;
}

/** Recombine a standalone opacity map with its opaque diffuse raster.
 * Use normalized UVs: the two maps need not have the same dimensions.
 */
export function maskedTexture(base: Ps2Texture, mask: Ps2Texture): Ps2Texture {
	const width = Math.max(base.width, mask.width), height = Math.max(base.height, mask.height);
	if (width * height > 16777216) throw new Error('Oversized combined raster');
	return {
		name: base.name, mask: mask.name.toLowerCase(), width, height, depth: 32,
		decode() {
			const diffuse = base.decode().data, opacity = mask.decode().data;
			const hasAlpha = opacity.some((v, i) => i % 4 === 3 && v !== 255);
			const data = new Uint8Array(width * height * 4);
			const at = (t: Ps2Texture, x: number, y: number) =>
				4 * (Math.floor(y * t.height / height) * t.width + Math.floor(x * t.width / width));
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const i = 4 * (y * width + x);
					const d = at(base, x, y), a = at(mask, x, y);
					data[i] = diffuse[d];
					data[i + 1] = diffuse[d + 1];
					data[i + 2] = diffuse[d + 2];
					data[i + 3] = hasAlpha ? opacity[a + 3] : opacity[a];
				}
			}
			return { width, height, data };
		},
	};
}
