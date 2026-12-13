/**
 * Pose III's rigid DFF atomics from ANPK tracks or its skinned cutscene
 * heads from SKA. The latter use RenderWare's legacy atomic skin plugin
 * (aap/librw src/skin.cpp, readSkinLegacy), including hierarchy push/pop
 * flags and inverse bind matrices in animation order, not frame-list order.
 */
import type { Clip, Track } from './animation.js';
import { transform, type readDff } from './model.js';

type Model = ReturnType<typeof readDff>;

function compose(parent: number[] | undefined, m: number[]) {
	if (!parent) return m;
	const result: number[] = [];
	for (let i = 0; i < 12; i += 3) result.push(...transform(parent, m[i], m[i + 1], m[i + 2], i === 9));
	return result;
}

function sample(track: Track, time: number, bind: number[], ifp: boolean) {
	const keys = track.keys;
	let lo = 0, hi = keys.length - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >>> 1;
		if (keys[mid].time <= time) lo = mid;
		else hi = mid;
	}
	const a = keys[lo], b = keys[hi];
	const t = b.time > a.time ? Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time))) : 0;
	// Normalized shortest-arc quaternion interpolation. IFP stores the
	// conjugate of the local rotation, SKA stores RenderWare quaternions.
	const dot = a.rotation.reduce((s, r, i) => s + r * b.rotation[i], 0);
	const q = a.rotation.map((r, i) => r * (1 - t) + b.rotation[i] * (dot < 0 ? -t : t));
	const length = Math.hypot(...q) || 1;
	const [x, y, z, w] = q.map((v, i) => (ifp && i < 3 ? -v : v) / length);
	const pos = a.translation?.map((v, i) => v + t * (b.translation![i] - v)) ?? bind.slice(9);
	// Keep a walking actor in the viewport instead of moving across the map.
	if (ifp && /^(swaist|root)$/i.test(track.name)) {
		pos[0] = bind[9];
		pos[1] = bind[10];
	}
	const matrix = [
		1 - 2 * (y*y + z*z), 2 * (x*y + w*z), 2 * (x*z - w*y),
		2 * (x*y - w*z), 1 - 2 * (x*x + z*z), 2 * (y*z + w*x),
		2 * (x*z + w*y), 2 * (y*z - w*x), 1 - 2 * (x*x + y*y),
		...pos,
	];
	if (a.scale && b.scale) {
		for (let i = 0; i < 3; i++) {
			const scale = a.scale[i] * (1 - t) + b.scale[i] * t;
			for (let j = 0; j < 3; j++) matrix[i * 3 + j] *= scale;
		}
	}
	return matrix;
}

function skinMatrices(skin: DataView, clip: Clip, time: number) {
	const bones = skin.getUint32(0, true), count = skin.getUint32(4, true);
	if (bones !== clip.tracks.length || 8 + count * 20 + bones * 76 > skin.byteLength) throw new Error('SKA rig mismatch');
	const stack: (number[] | undefined)[] = [];
	let parent: number[] | undefined;
	const matrices: number[][] = [];
	for (let i = 0; i < bones; i++) {
		const p = 8 + count * 20 + i * 76;
		const flags = skin.getUint32(p + 8, true);
		const inverse = Array.from({ length: 12 }, (_, j) => skin.getFloat32(p + 12 + 16 * Math.floor(j / 3) + 4 * (j % 3), true));
		const world = compose(parent, sample(clip.tracks[i], time, [], false));
		matrices.push(compose(world, inverse));
		if (flags & 2) stack.push(parent);
		parent = flags & 1 ? stack.pop() : world;
	}
	return matrices;
}

export function poseDff(model: Model, clip: Clip, time: number, output: Float32Array) {
	const tracks = new Map(clip.tracks.map(t => [t.name.toLowerCase(), t]));
	const byId = new Map(clip.tracks.filter(t => t.boneId !== undefined).map(t => [t.boneId, t]));
	const matrices: number[][] = [];
	const joints: number[][] = [];
	for (const bone of model.bones) {
		// Vice City's outer clump frame and the hierarchy root are both
		// named Root. Only the inner (HAnim) one receives the root track.
		const track = bone.id === -1 ? undefined : byId.get(bone.id) ?? tracks.get(bone.name);
		const local = track?.keys.length ? sample(track, time, bone.local, true) : bone.local;
		const world = compose(matrices[bone.parent], local);
		matrices.push(world);
		if (bone.slot !== undefined) joints[bone.slot] = world;
	}
	for (const { frame, base, vertices, xyz, data, skin, nativeSkin } of model.parts) {
		const palette = nativeSkin ? nativeSkin.inverse.map((inv, i) => compose(joints[i], inv))
			: skin && skinMatrices(skin, clip, time);
		for (let i = 0; i < vertices; i++) {
			const p = xyz + 12 * i, target = (base + i) * 3;
			const x = data.getFloat32(p, true), y = data.getFloat32(p + 4, true), z = data.getFloat32(p + 8, true);
			if (!palette) {
				output.set(transform(matrices[frame], x, y, z, true), target);
				continue;
			}
			output.fill(0, target, target + 3);
			for (let j = 0; j < 4; j++) {
				const weight = nativeSkin ? nativeSkin.weights[i * 4 + j] : skin!.getFloat32(8 + 4 * vertices + 16 * i + 4 * j, true);
				if (!weight) continue;
				const joint = palette[nativeSkin ? nativeSkin.joints[i * 4 + j] : skin!.getUint8(8 + 4 * i + j)];
				const point = transform(joint, x, y, z, true);
				for (let k = 0; k < 3; k++) output[target + k] += point[k] * weight;
			}
		}
	}
}
