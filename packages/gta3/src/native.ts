/**
 * Vice City PS2 RenderWare native geometry. The geometry struct only
 * carries counts and a bounding sphere. BinMesh (0x50e) gives material
 * order; NativeData (0x510) holds one DMA chain per split. See librw
 * src/ps2/ps2.cpp (printDMAVIF) and DragonFF gtaLib/native_ps2.py.
 * This handles the float-position, float-UV pipeline used on this disc.
 */
import { chunks, view } from './rw.js';

export interface NativeSkin {
	inverse: number[][];
	joints: Uint8Array;
	weights: Float32Array;
}

export function readNative(extension: Uint8Array) {
	const plugins = new Map(Array.from(chunks(extension), c => [c.type, c.data]));
	const mesh = view(plugins.get(0x50e)!);
	const native = view(plugins.get(0x510)!);
	if (native.getUint32(12, true) !== 4) throw new Error('Not PS2 native geometry');
	const strip = mesh.getUint32(0, true) === 1;
	const positions: number[] = [], uv: number[] = [], indices: number[] = [];
	const sections: { slot: number; start: number; count: number }[] = [];
	const joints: number[] = [], weights: number[] = [];
	const skinData = plugins.get(0x116);
	const inverse: number[][] = [];
	if (skinData) {
		const skin = view(skinData);
		const count = skin.getUint8(16), first = 20 + skin.getUint8(17);
		for (let i = 0; i < count; i++) {
			inverse.push(Array.from({ length: 12 }, (_, j) =>
				skin.getFloat32(first + i * 64 + Math.floor(j / 3) * 16 + (j % 3) * 4, true)));
		}
	}
	let cursor = 16;
	for (let split = 0; split < mesh.getUint32(4, true); split++) {
		const slot = mesh.getUint32(16 + split * 8, true);
		const start = indices.length;
		const base = cursor + 8, end = base + native.getUint32(cursor, true);
		if (end > native.byteLength) throw new Error('Truncated PS2 material split');
		cursor = end;
		let weightPtr = 0;
		for (let p = base; p + 16 <= end;) {
			const dma = native.getUint32(p, true), tag = dma >>> 28;
			if (tag === 3) {
				// DMAref addresses are relative quadword offsets. The
				// weight buffer overlaps by two vertices across strip batches.
				weightPtr = base + native.getUint32(p + 4, true) * 16;
				p += 16;
				continue;
			}
			if (tag !== 1 && tag !== 6) throw new Error(`Unsupported PS2 DMA tag ${tag}`);
			p += 16;
			const stop = p + (dma & 65535) * 16;
			if (stop > end) throw new Error('Truncated PS2 DMA packet');
			while (p < stop) {
				const cmd = native.getUint32(p + 12, true);
				const type = cmd >>> 24, n = (cmd >>> 16) & 255;
				p += 16;
				if (type === 0 || type === 6) continue; // end of batch
				const stride = type === 0x68 ? 12 : type === 0x64 ? 8 : type === 0x6e ? 4 : type === 0x6a ? 3 : 0;
				if (!stride || p + n * stride > stop) throw new Error(`Invalid PS2 VIF unpack 0x${cmd.toString(16)}`);
				if (type === 0x68) {
					const first = positions.length / 3;
					for (let i = 0; i < n; i++) {
						const at = p + i * 12;
						positions.push(native.getFloat32(at, true), native.getFloat32(at + 4, true), native.getFloat32(at + 8, true));
						if (skinData) {
							if (!weightPtr || weightPtr + n * 16 > end) throw new Error('Invalid PS2 skin reference');
							for (let j = 0; j < 4; j++) {
								const w = weightPtr + i * 16 + j * 4;
								// The PS2 pipeline packs a matrix address into
								// the low byte of the IEEE-754 blend weight.
								const address = native.getUint8(w);
								joints.push(address ? (address >> 2) - 1 : 0);
								weights.push(address ? native.getFloat32(w, true) : 0);
							}
						}
					}
					// Each batch restarts the strip and already includes the
					// previous two endpoints. Degenerate connectors emit no face.
					const same = (a: number, b: number) => positions[a * 3] === positions[b * 3] &&
						positions[a * 3 + 1] === positions[b * 3 + 1] && positions[a * 3 + 2] === positions[b * 3 + 2];
					for (let i = 2; i < n; i += strip ? 1 : 3) {
						const c = first + i, a = c - 2, b = c - 1;
						if (strip && (same(a, b) || same(a, c) || same(b, c))) continue;
						if (strip && i % 2) indices.push(b, a, c);
						else indices.push(a, b, c);
					}
				} else if (type === 0x64) {
					for (let i = 0; i < n * 2; i++) {
						// Untextured materials can leave these lanes uninitialized.
						const value = native.getFloat32(p + i * 4, true);
						uv.push(Number.isFinite(value) ? value : 0);
					}
				}
				p += Math.ceil(n * stride / 16) * 16;
			}
			if (tag === 6) break;
		}
		if (start < indices.length) sections.push({ slot, start, count: indices.length - start });
	}
	if (positions.length * 2 !== uv.length * 3) throw new Error('Unmatched PS2 texture coordinates');
	const skin: NativeSkin | undefined = skinData ? {
		inverse, joints: Uint8Array.from(joints), weights: Float32Array.from(weights),
	} : undefined;
	return { positions: Float32Array.from(positions), uv, indices, sections, skin };
}
