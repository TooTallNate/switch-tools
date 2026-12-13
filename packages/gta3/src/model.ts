/**
 * RenderWare 3.0/3.1 DFF clumps (GTAMods Wiki: Frame List, Atomic,
 * Geometry, Material List). Geometry is shared, atomics place instances
 * in a Z-up frame hierarchy. Old clumps inline geometry in each atomic.
 */
import { chunks, text, view } from './rw.js';

function transform(m: number[], x: number, y: number, z: number, translate: boolean) {
	return [0, 1, 2].map(i => x * m[i] + y * m[i + 3] + z * m[i + 6] + (translate ? m[i + 9] : 0));
}

function frames(bytes: Uint8Array) {
	const [info] = chunks(bytes);
	const v = view(info.data);
	const result: number[][] = [];
	for (let i = 0; i < v.getUint32(0, true); i++) {
		const offset = 4 + i * 56;
		const parent = result[v.getInt32(offset + 48, true)];
		const matrix = [];
		for (let j = 0; j < 4; j++) {
			const p = offset + j * 12;
			const x = v.getFloat32(p, true), y = v.getFloat32(p + 4, true), z = v.getFloat32(p + 8, true);
			matrix.push(...(parent ? transform(parent, x, y, z, j === 3) : [x, y, z]));
		}
		result.push(matrix);
	}
	return result;
}

function readMaterials(bytes: Uint8Array) {
	const [indices, ...list] = chunks(bytes);
	const v = view(indices.data);
	const result: { name: string; color: Uint8Array }[] = [];
	let next = 0;
	for (let i = 0; i < v.getUint32(0, true); i++) {
		const ref = v.getInt32(4 + i * 4, true);
		if (ref >= 0) {
			if (!result[ref]) throw new Error('Invalid material reference');
			result.push(result[ref]);
			continue;
		}
		const [material, texture] = chunks(list[next++].data);
		let name = '';
		if (texture?.type === 6) {
			const [, label] = chunks(texture.data);
			name = text(label.data).toLowerCase();
		}
		result.push({ name, color: material.data.slice(4, 8) });
	}
	return result;
}

export function readDff(bytes: Uint8Array) {
	const [clump] = chunks(bytes);
	if (clump?.type !== 16) throw new Error('Not a RenderWare clump');
	// Some PS2 clump lengths omit a trailing plugin per atomic. Bound by
	// the DIR entry and the declared atomic count, not the short parent.
	const stream = chunks(bytes.subarray(12));
	const [info, frameList] = [stream.next().value, stream.next().value];
	if (!info || !frameList) throw new Error('Incomplete DFF clump');
	const count = view(info.data).getUint32(0, true);
	const rest = [];
	let seen = 0;
	for (const chunk of stream) {
		rest.push(chunk);
		if (chunk.type === 20 && ++seen === count) break;
	}
	if (seen !== count) throw new Error('Missing DFF atomic');
	const world = frames(frameList.data);
	const geometries = rest[0]?.type === 26 ? Array.from(chunks(rest[0].data)).slice(1) : [];
	const positions: number[] = [], uv: number[] = [], indices: number[] = [];
	const materials: ReturnType<typeof readMaterials> = [];
	const sections: { materialIndex: number; firstIndex: number; numTriangles: number }[] = [];
	for (const atomic of rest) {
		if (atomic.type !== 20) continue;
		const [info, inline] = chunks(atomic.data);
		const a = view(info.data);
		const m = world[a.getUint32(0, true)];
		const geom = inline?.type === 15 ? inline : geometries[a.getUint32(4, true)];
		if (!m || geom?.type !== 15) throw new Error('Invalid DFF atomic');
		const [data, list] = chunks(geom.data);
		const v = view(data.data);
		const flags = v.getUint32(0, true), faces = v.getUint32(4, true), vertices = v.getUint32(8, true);
		if (!faces || !vertices) continue;
		const sets = ((flags >> 16) & 255) || (flags & 128 ? 2 : flags & 4 ? 1 : 0);
		const tex = 28 + (flags & 8 ? vertices * 4 : 0);
		const tris = tex + sets * vertices * 8;
		const xyz = tris + faces * 8 + 24;
		if (xyz + vertices * 12 > v.byteLength || !v.getUint32(xyz - 8, true) ||
			positions.length / 3 + vertices > 2000000 || indices.length + faces * 3 > 12000000) {
			throw new Error('Invalid DFF geometry');
		}
		const base = positions.length / 3;
		for (let i = 0; i < vertices; i++) {
			const p = xyz + 12 * i;
			positions.push(...transform(m, v.getFloat32(p, true), v.getFloat32(p + 4, true), v.getFloat32(p + 8, true), true));
			uv.push(sets ? v.getFloat32(tex + i * 8, true) : 0, sets ? v.getFloat32(tex + i * 8 + 4, true) : 0);
		}
		const slots = readMaterials(list.data);
		const groups = slots.map((): number[] => []);
		for (let i = 0; i < faces; i++) {
			const p = tris + 8 * i;
			const group = groups[v.getUint16(p + 4, true)];
			if (!group) throw new Error('Invalid DFF triangle material');
			for (const off of [2, 0, 6]) {
				const idx = v.getUint16(p + off, true);
				if (idx >= vertices) throw new Error('Invalid DFF vertex');
				group.push(base + idx);
			}
		}
		groups.forEach((group, i) => {
			if (!group.length) return;
			sections.push({ materialIndex: materials.length, firstIndex: indices.length, numTriangles: group.length / 3 });
			materials.push(slots[i]);
			for (const index of group) indices.push(index);
		});
	}
	if (!indices.length) throw new Error('DFF: no extractable geometry');
	return {
		materials, numVertices: positions.length / 3, sections,
		positions: Float32Array.from(positions), uv: Float32Array.from(uv), indices: Uint32Array.from(indices),
	};
}
