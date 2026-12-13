/**
 * PS2 memory-card icon (ps2tek, Memory Card Icon File Format).
 * GTA III uses a single shape and a raw 128 x 128 BGR555 texture.
 * Vertices are consecutive triangle corners; positions and UVs are
 * signed fixed point, with the memory-card viewer's Y axis down.
 */
import { view } from './rw.js';

export function readPs2Icon(bytes: Uint8Array) {
	const v = view(bytes);
	const count = v.getUint32(16, true);
	if (v.getUint32(0, true) !== 0x10000 || v.getUint32(4, true) !== 1 || v.getUint32(8, true) !== 7 ||
		!count || count % 3 || count * 24 + 40 + 32768 > bytes.length) throw new Error('Unsupported PS2 icon');
	const positions = new Float32Array(count * 3);
	const uv = new Float32Array(count * 2);
	for (let i = 0; i < count; i++) {
		const p = 20 + i * 24;
		for (let j = 0; j < 3; j++) positions[i * 3 + j] = v.getInt16(p + j * 2, true) / (j ? -4096 : 4096);
		uv[i * 2] = v.getInt16(p + 16, true) / 4096;
		uv[i * 2 + 1] = v.getInt16(p + 18, true) / 4096;
	}
	const anim = 20 + count * 24;
	let cursor = anim + 20;
	for (let i = 0; i < v.getUint32(anim + 16, true); i++) {
		cursor += 8 + v.getUint32(cursor + 4, true) * 8;
	}
	if (cursor + 32768 > bytes.length) throw new Error('Truncated PS2 icon texture');
	const data = new Uint8Array(128 * 128 * 4);
	for (let i = 0; i < 128 * 128; i++) {
		const word = v.getUint16(cursor + 2 * i, true);
		for (let j = 0; j < 3; j++) data[i * 4 + j] = Math.round(((word >> (5 * j)) & 31) * 255 / 31);
		data[i * 4 + 3] = 255;
	}
	return { positions, uv, image: { width: 128, height: 128, data } };
}
