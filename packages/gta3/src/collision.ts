/**
 * GTA III COLL v1 (GTAMods Wiki: Collision File). Each model stores
 * primitive arrays followed by float vertices and indexed triangles.
 * Unlike COL2 and later, counts are inline, with no offset table.
 */
import { text, view } from './rw.js';

export function readCol(bytes: Uint8Array) {
	const v = view(bytes);
	const models = [];
	const magic = (p: number) => p + 4 <= bytes.length && v.getUint32(p) === 0x434f4c4c;
	for (let p = 0; p < bytes.length;) {
		// Vice City's IMG directory gives whole sectors, not the exact
		// collision file length. Only trust zero fill after a valid record.
		if (p && bytes.length - p < 2048 && bytes[p] === 0 && bytes.subarray(p).every(b => b === 0)) break;
		if (!magic(p)) throw new Error(`Missing COLL header at ${p}`);
		let end = p + 8 + v.getUint32(p + 4, true);
		// Some retail PEDS records are one byte short in the name padding.
		const short = end > p + 91 && !magic(end) && magic(end - 1);
		if (short) end--;
		if (end > bytes.length || end - p < 91) throw new Error('Invalid COLL length');
		const name = text(bytes.subarray(p + 8, p + 30));
		let cursor = p + 32 - Number(short);
		const vector = (at: number) => [0, 4, 8].map(i => v.getFloat32(at + i, true));
		const bounds = { min: vector(cursor + 16), max: vector(cursor + 28) };
		cursor += 40;
		function array<T>(stride: number, read: (at: number) => T, allowEmpty = false) {
			let count = v.getUint32(cursor, true);
			cursor += 4;
			// The first pedestrian has a stale nonzero box count. Accept zero
			// only if the remaining vertex/face arrays fill the record exactly.
			if (allowEmpty && cursor + count * stride > end && cursor + 8 <= end) {
				const next = cursor + 4 + v.getUint32(cursor, true) * 12;
				if (next + 4 <= end && next + 4 + v.getUint32(next, true) * 16 === end) count = 0;
			}
			if (cursor + count * stride > end) throw new Error(`Invalid COLL array in ${name}`);
			const start = cursor;
			cursor += count * stride;
			return Array.from({ length: count }, (_, i) => read(start + i * stride));
		}
		const spheres = array(20, i => ({ radius: v.getFloat32(i, true), center: vector(i + 4), surface: bytes[i + 16] }));
		const lines = array(24, i => [vector(i), vector(i + 12)]);
		const boxes = array(28, i => ({ min: vector(i), max: vector(i + 12), surface: bytes[i + 24] }), true);
		const vertices = array(12, vector);
		const records = array(16, i => {
			const indices = [0, 4, 8].map(j => v.getUint32(i + j, true));
			return { indices, surface: bytes[i + 12] };
		});
		const faces = records.filter(f => f.indices.every(index => index < vertices.length));
		if (cursor !== end) throw new Error(`Unexpected COLL length in ${name}`);
		models.push({ name, bounds, spheres, lines, boxes, vertices, faces, invalidFaces: records.length - faces.length });
		p = end;
	}
	return models;
}
