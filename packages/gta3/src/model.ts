/**
 * RenderWare 3.0/3.1 DFF clumps (GTAMods Wiki: Frame List, Atomic,
 * Geometry, Material List). Geometry is shared, atomics place instances
 * in a Z-up frame hierarchy. Old clumps inline geometry in each atomic.
 */
import { chunks, text, view } from './rw.js';
import { readNative, type NativeSkin } from './native.js';

export function transform(m: number[], x: number, y: number, z: number, translate: boolean) {
	return [0, 1, 2].map(i => x * m[i] + y * m[i + 3] + z * m[i + 6] + (translate ? m[i + 9] : 0));
}

function frames(bytes: Uint8Array) {
	const [info, ...extensions] = chunks(bytes);
	const v = view(info.data);
	const result: { name: string; parent: number; local: number[]; world: number[]; id?: number; slot?: number }[] = [];
	const slots = new Map<number, number>();
	for (let i = 0; i < v.getUint32(0, true); i++) {
		const offset = 4 + i * 56;
		const parent = v.getInt32(offset + 48, true);
		const parentWorld = result[parent]?.world;
		const local = [];
		const matrix = [];
		for (let j = 0; j < 4; j++) {
			const p = offset + j * 12;
			const x = v.getFloat32(p, true), y = v.getFloat32(p + 4, true), z = v.getFloat32(p + 8, true);
			local.push(x, y, z);
			matrix.push(...(parentWorld ? transform(parentWorld, x, y, z, j === 3) : [x, y, z]));
		}
		const ext = extensions[i]?.data;
		const plugins = ext ? Array.from(chunks(ext)) : [];
		const label = plugins.find(c => c.type === 0x253f2fe);
		const hanim = plugins.find(c => c.type === 0x11e);
		const h = hanim && view(hanim.data);
		if (h) {
			for (let j = 0; j < h.getUint32(8, true); j++) {
				slots.set(h.getInt32(20 + j * 12, true), h.getUint32(24 + j * 12, true));
			}
		}
		result.push({ name: label ? text(label.data).toLowerCase() : '', parent, local, world: matrix, id: h?.getInt32(4, true) });
	}
	for (const bone of result) if (bone.id !== undefined) bone.slot = slots.get(bone.id);
	return result;
}

function readMaterials(bytes: Uint8Array) {
	const [indices, ...list] = chunks(bytes);
	const v = view(indices.data);
	const result: { name: string; mask: string; color: Uint8Array }[] = [];
	let next = 0;
	for (let i = 0; i < v.getUint32(0, true); i++) {
		const ref = v.getInt32(4 + i * 4, true);
		if (ref >= 0) {
			if (!result[ref]) throw new Error('Invalid material reference');
			result.push(result[ref]);
			continue;
		}
		const [material, texture] = chunks(list[next++].data);
		let name = '', mask = '';
		if (texture?.type === 6) {
			const [, label, alpha] = chunks(texture.data);
			name = text(label.data).toLowerCase();
			if (alpha) mask = text(alpha.data).toLowerCase();
		}
		result.push({ name, mask, color: material.data.slice(4, 8) });
	}
	return result;
}

export interface DffOptions {
	damaged?: readonly string[];
	extras?: readonly string[];
	wheel?: { data: Uint8Array; name: string; scale: number };
	onlyFrame?: string;
}

/** IDE car records reference a separate model ID in WHEELS.DFF. */
export function readWheelBindings(ide: string) {
	const rows = ide.split(/\r?\n/).map(s => s.split(',').map(f => f.trim().toLowerCase()));
	const wheels = new Map(rows.filter(r => r[1]?.startsWith('wheel_')).map(r => [r[0], r[1]]));
	const bindings = new Map<string, { name: string; scale: number }>();
	for (const row of rows) {
		const name = wheels.get(row.at(-2)!);
		const scale = Number(row.at(-1));
		if (row[3] === 'car' && name && scale > 0 && scale < 10) bindings.set(row[1], { name, scale });
	}
	return bindings;
}

export function readDff(bytes: Uint8Array, options: DffOptions = {}) {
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
	const bones = frames(frameList.data);
	const names = new Set(bones.map(b => b.name));
	const vehicle = names.has('chassis_hi');
	const damageParts = [...names].filter(n => /_hi_ok[a-z]?$/.test(n) && names.has(n.replace('_ok', '_dam')))
		.map(n => n.split('_hi_ok')[0]);
	const extras = vehicle ? [...names].filter(n => /^extra\d+$/.test(n)).sort() : [];
	const geometries = rest[0]?.type === 26 ? Array.from(chunks(rest[0].data)).slice(1) : [];
	const positions: number[] = [], uv: number[] = [], indices: number[] = [];
	const materials: ReturnType<typeof readMaterials> = [];
	const parts: { frame: number; base: number; vertices: number; xyz: number; data: DataView; skin?: DataView; nativeSkin?: NativeSkin }[] = [];
	const sections: { materialIndex: number; firstIndex: number; numTriangles: number }[] = [];
	for (const atomic of rest) {
		if (atomic.type !== 20) continue;
		const [info, inline, extension] = chunks(atomic.data);
		const a = view(info.data);
		const frame = a.getUint32(0, true);
		const bone = bones[frame];
		if (!bone) throw new Error('Invalid DFF frame');
		// Static props can carry several draw-distance variants. Drawing
		// both layers doubles the material count and obscures cutouts.
		if (!options.onlyFrame && /_l[1-9]$/.test(bone.name) && names.has(bone.name.slice(0, -1) + '0')) continue;
		const m = options.onlyFrame ? bone.local : bone.world;
		if (options.onlyFrame && bone.name !== options.onlyFrame) continue;
		if (vehicle && /_(vlo|lo)(_|$)/.test(bone.name)) continue;
		if (extras.includes(bone.name) && !options.extras?.includes(bone.name)) continue;
		const variant = /^(.*)_hi_(ok|dam)[a-z]?$/.exec(bone.name);
		if (variant && damageParts.includes(variant[1]) &&
			(variant[2] === 'dam') !== !!options.damaged?.includes(variant[1])) continue;
		const geom = inline?.type === 15 ? inline : geometries[a.getUint32(4, true)];
		if (!m || geom?.type !== 15) throw new Error('Invalid DFF atomic');
		const [data, list, ext] = chunks(geom.data);
		const v = view(data.data);
		const flags = v.getUint32(0, true), faces = v.getUint32(4, true), vertices = v.getUint32(8, true);
		if (!faces || !vertices) continue;
		if (flags & 0x1000000) {
			const native = readNative(ext.data);
			const base = positions.length / 3;
			const local = native.positions;
			if (base + local.length / 3 > 2000000) throw new Error('Too many native DFF vertices');
			parts.push({ frame, base, vertices: local.length / 3, xyz: 0, data: new DataView(local.buffer), nativeSkin: native.skin });
			for (let i = 0; i < local.length; i += 3) {
				positions.push(...transform(m, local[i], local[i + 1], local[i + 2], true));
				uv.push(native.uv[i / 3 * 2], native.uv[i / 3 * 2 + 1]);
			}
			const slots = readMaterials(list.data);
			for (const section of native.sections) {
				const material = slots[section.slot];
				if (!material) throw new Error('Invalid native DFF material');
				sections.push({ materialIndex: materials.length, firstIndex: indices.length, numTriangles: section.count / 3 });
				materials.push(material);
				for (let j = section.start; j < section.start + section.count; j++) indices.push(base + native.indices[j]);
			}
			continue;
		}
		const sets = ((flags >> 16) & 255) || (flags & 128 ? 2 : flags & 4 ? 1 : 0);
		const tex = 28 + (flags & 8 ? vertices * 4 : 0);
		const tris = tex + sets * vertices * 8;
		const xyz = tris + faces * 8 + 24;
		if (xyz + vertices * 12 > v.byteLength || !v.getUint32(xyz - 8, true) ||
			positions.length / 3 + vertices > 2000000 || indices.length + faces * 3 > 12000000) {
			throw new Error('Invalid DFF geometry');
		}
		const base = positions.length / 3;
		const plugins = inline?.type === 3 ? inline : extension;
		const skin = plugins && Array.from(chunks(plugins.data)).find(c => c.type === 0x116);
		parts.push({ frame, base, vertices, xyz, data: v, skin: skin ? view(skin.data) : undefined });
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
	if (options.wheel && vehicle) {
		const { data, name, scale } = options.wheel;
		const wheel = readDff(data, { onlyFrame: `${name}_l0` });
		const slot = materials.length;
		materials.push(...wheel.materials);
		for (const bone of bones) {
			if (!/^wheel_[lr][fbm]_dummy$/.test(bone.name)) continue;
			const side = bone.name.startsWith('wheel_l') ? -1 : 1;
			const base = positions.length / 3;
			const start = indices.length;
			for (let i = 0; i < wheel.positions.length; i += 3) {
				const p = wheel.positions;
				positions.push(...transform(bone.world, side * p[i] * scale, side * p[i + 1] * scale, p[i + 2] * scale, true));
				uv.push(wheel.uv[i / 3 * 2], wheel.uv[i / 3 * 2 + 1]);
			}
			for (const idx of wheel.indices) indices.push(idx + base);
			for (const s of wheel.sections) sections.push({ ...s, materialIndex: s.materialIndex + slot, firstIndex: s.firstIndex + start });
		}
	}
	if (!indices.length) throw new Error('DFF: no extractable geometry');
	return {
		bones, parts, damageParts, extras, materials, numVertices: positions.length / 3, sections,
		positions: Float32Array.from(positions), uv: Float32Array.from(uv), indices: Uint32Array.from(indices),
	};
}
