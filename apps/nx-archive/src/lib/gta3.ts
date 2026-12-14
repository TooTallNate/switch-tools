/**
 * GTA III / Vice City PS2 disc glue. IMG/DIR and RAW/SDT are sibling pairs, and
 * IDE records bind DFF names to TXD dictionaries across directories.
 * Keep lookups scoped to this disc, not the globally open file.
 */
import { bitmapFontDescriptor, encodePng } from '@tootallnate/bitmap-font';
import { writeBmfontText } from '@tootallnate/bmfont';
import { decodePsAdpcm, encodeWav } from '@tootallnate/ps-adpcm';
import { decodeVb, displayFont, readDff, readDir, readIde, readSdt, readTxd } from '@tootallnate/gta3';
import {
	indexIfp, isSilentBank, poseDff, readGtaDat, readGxt, readIrx, readPs2Icon, readRomDir, readScm, readSka,
	maskedTexture, textureKey, readWheelBindings, type Clip, type DffOptions, type Ps2Texture,
} from '@tootallnate/gta3';
import type { Node } from './archive';
import type { DecodedTexture } from './uasset-material-chain';
import type { MeshViewerAnimationDriver, RenderableMesh } from '../components/mesh-viewer';

const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const binary = (b: Uint8Array, type: string) => new Blob([b as BlobPart], { type });

function decoded(id: string, name: string, format: string, blob: () => Promise<Blob>, size?: number): Node {
	return { id: `${id}/${name}`, name, kind: 'file', isContainer: false, format, size, meta: { decoded: true }, blob };
}

function container(id: string, name: string, blob: Blob, format: string, getChildren: () => Promise<Node[]>): Node {
	return { id, name, kind: 'gta3', isContainer: true, size: blob.size, format, blob: async () => blob, getChildren };
}

function json(id: string, name: string, read: () => unknown) {
	return decoded(id, `${name}.json`, 'JSON', async () =>
		new Blob([JSON.stringify(await read(), null, 2)], { type: 'application/json' }));
}

/** Disc-scoped dispatch: DAT, IMG and ICO all mean other things elsewhere. */
function gtaData(id: string, name: string, blob: Blob): Node | undefined {
	const lower = name.toLowerCase();
	const file = (format: string, meta: Node['meta']): Node => ({
		id, name, format, meta, kind: 'file', isContainer: false, size: blob.size,
		blob: async () => binary(await bytes(blob), 'application/octet-stream'),
	});
	if (lower === 'padding.nul') return container(id, name, blob, 'DVD padding', async () => [
		json(id, 'layout', () => ({ purpose: 'Disc layout padding', bytes: blob.size, sectors: blob.size / 2048 })),
	]);
	if (/\.ic[on]$/.test(lower)) return container(id, name, blob, 'PS2 save icon', async () => [
		{ ...file('PS2 icon', { ps2Icon: true }), id: `${id}/${name.slice(0, -4)}.ps2icon`, name: `${name.slice(0, -4)}.ps2icon` },
		decoded(id, `${name.slice(0, -4)}.png`, 'BGR555', async () => binary(encodePng(readPs2Icon(await bytes(blob)).image), 'image/png')),
	]);
	if (lower.endsWith('.col')) return file('GTA collision', { gtaCollision: true });
	if (lower.endsWith('.ifp')) return container(id, name, blob, 'GTA animation bank', async () =>
		indexIfp(await bytes(blob)).clips.map((clip, i) => json(id, `${i + 1} - ${clip.name}`, clip.load)));
	if (/^ioprp\d+\.img$/.test(lower)) return container(id, name, blob, 'PS2 IOP ROM', async () => {
		const modules = readRomDir(await bytes(blob));
		const nodes = [json(id, 'ROMDIR', () => modules)];
		for (const m of modules.slice(3)) {
			const label = `${m.name}.irx`;
			nodes.push(gtaData(`${id}/${label}`, label, blob.slice(m.offset, m.offset + m.size))!);
		}
		return nodes;
	});
	const decoder = lower.endsWith('.ska') ? readSka
		: lower.endsWith('.gxt') ? readGxt
		: lower.endsWith('.irx') ? readIrx
		: lower === 'main.scm' ? readScm
		: /^(waterpro|cullzone|chase\d+)\.dat$/.test(lower) ? (data: Uint8Array) => readGtaDat(name, data)
		: null;
	if (decoder) return container(id, name, blob, `${name.split('.').pop()!.toUpperCase()} data`, async () =>
		[json(id, name, async () => decoder(await bytes(blob)))]);
	if (/\.(ipl|ide|zon|dat)$/.test(lower)) return file('GTA text', { gtaText: true });
}

export function txdNode(id: string, name: string, blob: Blob): Node {
	return container(id, name, blob, 'PS2 TXD', async () => {
		const nodes: Node[] = [];
		const names = new Set<string>();
		const textures = readTxd(await bytes(blob));
		const vice = textures.length === 2 && textures.some(t => t.name === 'font2');
		for (const texture of textures) {
			let label = texture.name || 'texture';
			for (let i = 2; names.has(label); i++) label = `${texture.name} (${i})`;
			names.add(label);
			nodes.push(decoded(id, `${label}.png`, 'PS2 raster', async () => binary(encodePng(texture.decode()), 'image/png')));
			if (/^fonts\.txd$/i.test(name) && texture.width === 512 && texture.height === 512) {
				// Describe the original sibling PNG. Sample rendering, atlas
				// display and conversion now use the regular BMFont pipeline.
				const add = (file: string, face: Parameters<typeof displayFont>[1]) =>
					nodes.push(decoded(id, `${file}.fnt`, 'BMFont', async () => {
						const font = displayFont(texture.decode(), face);
						const descriptor = bitmapFontDescriptor(font, texture.width, texture.height, [`${label}.png`], font.placements);
						return new Blob([writeBmfontText(descriptor)], { type: 'text/plain' });
					}));
				if (label === 'font1' && vice) {
					add('Vice City PS2 Display', 'vc-display');
					add('Vice City PS2 Sans', 'vc-sans');
				} else if (label === 'font1') add('GTA III PS2 Display', 'iii');
				if (label === 'font2' && vice) add('Vice City PS2 Script', 'vc-script');
			}
		}
		return nodes;
	});
}

type Motion = { name: string; duration: number; load(): Clip };
type Model = ReturnType<typeof readDff>;
type Binding = { texture: Ps2Texture; substitute?: string };
type Companions = {
	textures(materials: Model['materials']): Promise<Map<string, Binding>>;
	wheel(): Promise<DffOptions['wheel']>;
	motion(model: Model): Promise<Motion[]>;
};

function animationDriver(model: Model, clips: Motion[]): MeshViewerAnimationDriver {
	let current = -1, clip: Clip | undefined;
	return {
		category: model.parts.some(p => p.skin) ? 'Facial' : 'Skeletal',
		defaultIndex: clips.findIndex(c => c.name.toLowerCase() === 'idle_stance'),
		animations: clips.map(c => ({ name: c.name, fps: 30, loop: true, frameCount: Math.max(1, Math.ceil(c.duration * 30)) })),
		sample(index, frame, { geometry }) {
			const pos = geometry?.getAttribute('position');
			if (!geometry || !pos || pos.count !== model.numVertices) return;
			if (current !== index) {
				clip = clips[index]?.load();
				current = index;
			}
			const output = pos.array as Float32Array;
			if (clip) poseDff(model, clip, frame / 30, output);
			else output.set(model.positions);
			pos.needsUpdate = true;
			geometry.computeVertexNormals();
			geometry.computeBoundingSphere();
		},
	};
}

export async function loadDff(node: Node, options?: DffOptions) {
	const companions = node.meta?.gtaModel as Companions | undefined;
	const data = await bytes(await node.blob!());
	const model = readDff(data, { ...options, wheel: await companions?.wheel() });
	const { materials, parts, bones, damageParts, extras, ...lod } = model;
	const bindings = await companions?.textures(materials);
	const cache = new Map<string, DecodedTexture>();
	const issues = new Set<string>();
	let wanted = 0, found = 0;
	const textures = materials.map(({ name, mask, color }): DecodedTexture | null => {
		if (!name) return { width: 1, height: 1, pixels: color, packagePath: 'material', pixelFormat: 'RGBA', normalReconstructed: false };
		wanted++;
		const key = textureKey(name, mask);
		const binding = bindings?.get(key);
		const label = mask && mask !== name ? `${name} (mask: ${mask})` : name;
		if (!binding) issues.add(`Missing: ${label}`);
		else if (binding.substitute) issues.add(`Substitute: ${label} → ${binding.substitute}`);
		else found++;
		let image = cache.get(key);
		if (!image && binding) {
			const t = binding.texture;
			image = { width: t.width, height: t.height, pixels: t.decode().data, packagePath: binding.substitute ?? label,
				pixelFormat: 'PS2 RGBA', normalReconstructed: false, flipY: false };
			cache.set(key, image);
		}
		return image ?? { width: 1, height: 1, pixels: color, packagePath: name, pixelFormat: 'RGBA', normalReconstructed: false };
	});
	// Only character thumbnails need the animation count. Other props
	// look for matching cutscene clips when opened in the viewer.
	const actor = parts.some(p => p.skin || p.nativeSkin) || bones.some(b => b.name === 'swaist');
	const clips = (options || actor) && companions ? await companions.motion(model) : [];
	const drivers = options && clips.length ? [animationDriver(model, clips)] : [];
	const idle = clips.find(c => c.name.toLowerCase() === 'idle_stance');
	const positions = drivers.length || idle ? lod.positions.slice() : lod.positions;
	if (idle) poseDff(model, idle.load(), 0, positions);
	const mesh: RenderableMesh = { lods: [{ ...lod, positions }], upAxis: 'z-up' };
	return { mesh, textures, wanted, found, textureNote: [...issues].join('; ') || undefined,
		damageParts, extras, drivers, animations: clips.length, pose: idle?.name };
}

export async function loadPs2Icon(node: Node) {
	const { image, positions, uv } = readPs2Icon(await bytes(await node.blob!()));
	const numVertices = positions.length / 3;
	const mesh: RenderableMesh = { upAxis: 'y-up', lods: [{
		positions, uv, numVertices, indices: Uint32Array.from({ length: numVertices }, (_, i) => i),
		sections: [{ materialIndex: 0, firstIndex: 0, numTriangles: numVertices / 3 }],
	}] };
	const textures: DecodedTexture[] = [{ width: 128, height: 128, pixels: image.data, packagePath: node.name,
		normalReconstructed: false, pixelFormat: 'PS2 BGR555', flipY: false }];
	return { mesh, textures };
}

/** The PSS source stays downloadable; create its playable MP4 only on request. */
export function pssNode(id: string, name: string, blob: Blob): Node {
	return container(id, name, blob, 'PS2 PSS', async () => [
		decoded(id, name.replace(/\.pss$/i, '.mp4'), 'MPEG-2 → MP4', async () => {
			const worker = new Worker(new URL('./pss-worker.ts', import.meta.url), { type: 'module' });
			try {
				const data = await blob.arrayBuffer();
				return await new Promise<Blob>((resolve, reject) => {
					worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.mp4);
					worker.onerror = e => reject(new Error(e.message));
					worker.postMessage(data, [data]);
				});
			} finally {
				worker.terminate();
			}
		}),
	]);
}

export function gtaDisc(files: Map<string, Blob>, loadDirectory: (path: string) => Promise<void>, viceCity: boolean) {
	let ide: Promise<Map<string, string>> | undefined;
	let wheels: Promise<Uint8Array> | undefined;
	let wheelTypes = new Map<string, { name: string; scale: number }>();
	const loadBindings = async () => {
		await loadDirectory('data/maps/*');
		const map = new Map<string, string>();
		for (const [path, blob] of files) {
			if (!path.endsWith('.ide')) continue;
			const text = await blob.text();
			if (path === 'data/default.ide') wheelTypes = readWheelBindings(text);
			for (const [key, value] of readIde(text)) map.set(key, value);
		}
		return map;
	};
	let ped: Promise<ReturnType<typeof indexIfp>['clips']> | undefined;
	let additional: Promise<ReturnType<typeof indexIfp>['clips']> | undefined;
	let cuts: Promise<ReturnType<typeof cutsceneIndex>> | undefined;
	function cutsceneIndex(data: Uint8Array, dir: Uint8Array) {
		const actors = new Map<string, ReturnType<typeof indexIfp>['clips']>();
		const heads = new Map<string, Motion[]>();
		for (const e of readDir(dir, data.length)) {
			const b = data.subarray(e.offset, e.offset + e.length);
			if (/\.ifp$/i.test(e.name)) {
				for (const clip of indexIfp(b).clips) {
					const actor = clip.name.toLowerCase();
					const list = actors.get(actor) ?? [];
					list.push({ ...clip, name: `${e.name.slice(0, -4)} · ${clip.name}` });
					actors.set(actor, list);
				}
			} else if (/\.ska$/i.test(e.name)) {
				const actor = e.name.slice(0, -4).split('_').pop()!.toLowerCase();
				const list = heads.get(actor + 'h') ?? [];
				const duration = new DataView(b.buffer, b.byteOffset, b.byteLength).getFloat32(8, true);
				list.push({ name: e.name, duration, load: () => readSka(b) });
				heads.set(actor + 'h', list);
			}
		}
		return { actors, heads };
	}
	async function motion(base: string, model: Model): Promise<Motion[]> {
		if (model.damageParts.length) return [];
		await loadDirectory('anim');
		const names = new Set(model.bones.map(b => b.name));
		const clips: Motion[] = [];
		const bank = files.get('anim/ped.ifp');
		const native = model.parts.some(p => p.nativeSkin);
		if (bank && (names.has('swaist') || (native && model.bones.some(b => b.id === 1)))) {
			ped ??= bytes(bank).then(data => indexIfp(data).clips);
			const fits = (c: { bones: string[] }) => c.bones.length && (native
				? c.bones.includes('pelvis') && c.bones.includes('spine') : c.bones.every(b => names.has(b)));
			clips.push(...(await ped).filter(fits));
			const extra = files.get('anim/anim.img'), index = files.get('anim/anim.dir');
			if (native && extra && index) {
				additional ??= Promise.all([bytes(extra), bytes(index)]).then(([data, dir]) =>
					readDir(dir, data.length).filter(e => /\.ifp$/i.test(e.name)).flatMap(e =>
						indexIfp(data.subarray(e.offset, e.offset + e.length)).clips.map(c =>
							({ ...c, name: `${e.name.slice(0, -4)} · ${c.name}` }))));
				clips.push(...(await additional).filter(fits));
			}
		}
		const img = files.get('anim/cuts.img'), dir = files.get('anim/cuts.dir');
		if (img && dir) {
			cuts ??= Promise.all([bytes(img), bytes(dir)]).then(([data, index]) => cutsceneIndex(data, index));
			const { actors, heads } = await cuts;
			if (model.parts.some(p => p.skin)) return heads.get(base) ?? [];
			for (const clip of actors.get(base) ?? []) {
				if (clip.bones.some(n => names.has(n))) clips.push(clip);
			}
		}
		return clips;
	}
	const dictionaries = new Map<string, Blob>();
	// Some models reference a shared texture outside their IDE dictionary.
	// Build an index only on a miss; accept duplicates only if identical.
	let owners: Promise<Map<string, string[]>> | undefined;
	async function indexTextures() {
		const result = new Map<string, string[]>();
		for (const [key, blob] of dictionaries) {
			try {
				for (const texture of readTxd(await bytes(blob))) {
					const name = texture.name.toLowerCase();
					for (const id of [name, textureKey(name, texture.mask)]) {
						const list = result.get(id) ?? [];
						list.push(key);
						result.set(id, list);
					}
				}
			} catch {
				// An unreadable unrelated TXD must not break this model.
			}
		}
		return result;
	}
	const cache = new Map<string, Promise<ReturnType<typeof readTxd>>>();
	function dictionary(name: string) {
		const blob = name.startsWith('models/') ? files.get(name) : dictionaries.get(name) ?? files.get(`models/${name}.txd`);
		if (!blob) return [];
		let result = cache.get(name);
		if (!result) {
			result = bytes(blob).then(readTxd);
			if (cache.size >= 12) cache.delete(cache.keys().next().value!);
			cache.set(name, result);
		}
		return result;
	}
	const shared = new Map<string, Promise<string | undefined>>();
	const matches = (t: Ps2Texture, id: string) => t.name.toLowerCase() === id || textureKey(t.name, t.mask) === id;
	async function resolveShared(id: string, keys: string[]) {
		if (keys.length === 1) return keys[0];
		let first: ReturnType<typeof readTxd>[number] | undefined;
		let pixels: Uint8Array | undefined;
		for (const key of keys) {
			const t = (await dictionary(key)).find(t => matches(t, id));
			if (!t) return;
			if (!first) { first = t; continue; }
			if (t.width !== first.width || t.height !== first.height) return;
			pixels ??= first.decode().data;
			const other = t.decode().data;
			if (!pixels.every((value, i) => value === other[i])) return;
		}
		return keys[0];
	}
	async function lookup(id: string) {
		if (!dictionaries.size) return;
		const index = await (owners ??= indexTextures());
		const candidates = index.get(id);
		if (!candidates) return;
		if (!shared.has(id)) shared.set(id, resolveShared(id, candidates));
		const key = await shared.get(id);
		if (key) return (await dictionary(key)).find(t => matches(t, id));
	}
	async function bind(name: string, mask: string, local: Ps2Texture[][]): Promise<Binding | undefined> {
		const id = textureKey(name, mask);
		// Prefer the assigned dictionary, then an unambiguous shared
		// diffuse/mask pair. Never merge two different masked copies.
		for (const dict of local) {
			const t = dict.find(t => matches(t, id)) ?? dict.find(t => matches(t, name));
			if (t) return { texture: t };
		}
		const sharedTexture = await lookup(id) ?? await lookup(name);
		if (sharedTexture) return { texture: sharedTexture };
		if (mask && mask !== name) {
			const base = await lookup(textureKey(name, ''));
			const alpha = await lookup(mask);
			if (base && alpha) return { texture: maskedTexture(base, alpha) };
		}
		// Missing on the Vice City PS2 disc. Use only on-disc alternatives
		// and keep the original references marked partial in the gap report.
		if (!viceCity) return;
		const substitute = name === 'wirefence' && mask === 'wirefence' ? 'wire2'
			: name === 'black' && mask === 'barbwire64ha' ? 'sjmbarb'
			: name === 'bluallu' && !mask ? 'bluemetal' : undefined;
		if (!substitute) return;
		const texture = await lookup(textureKey(substitute, '')) ?? await lookup(substitute);
		if (texture) return { texture, substitute };
	}
	function model(id: string, name: string, blob: Blob): Node {
		const node: Node = { id, name, kind: 'file', isContainer: false, size: blob.size, format: 'DFF',
			blob: async () => binary(await bytes(blob), 'application/octet-stream') };
		const base = name.toLowerCase().replace(/\.dff$/, '');
		const gtaModel: Companions = {
			async textures(materials) {
				const table = await (ide ??= loadBindings());
				const keys = new Set([table.get(base) ?? base, base, 'generic', 'misc', 'particle']);
				// Vice City ships both IMG/generic.txd and MODELS/GENERIC.TXD.
				if (dictionaries.has('generic')) keys.add('models/generic.txd');
				const local = await Promise.all([...keys].map(dictionary));
				const bindings = new Map<string, Binding>();
				for (const { name, mask } of materials) {
					const id = textureKey(name, mask);
					if (!name || bindings.has(id)) continue;
					const binding = await bind(name, mask, local);
					if (binding) bindings.set(id, binding);
				}
				return bindings;
			},
			async wheel() {
				await (ide ??= loadBindings());
				const type = wheelTypes.get(base);
				if (!type) return;
				await loadDirectory('models/generic');
				const source = files.get('models/generic/wheels.dff');
				if (source) return { ...type, data: await (wheels ??= bytes(source)) };
			},
			motion: model => motion(base, model),
		};
		node.meta = { gtaModel };
		return node;
	}
	return (id: string, path: string, name: string, blob: Blob): Node | undefined => {
		if (path.endsWith('.dff')) return model(id, name, blob);
		const dataNode = gtaData(id, name, blob);
		if (dataNode) return dataNode;
		// Numbered copies on the DVD reduce seek times. Only the original
		// has a directory; keep every copy downloadable without re-indexing.
		const original = path.replace(/_\d+\.(img|raw)$/, '.$1');
		if ((original !== path && files.get(original)?.size === blob.size) ||
			(path.endsWith('.dir') && files.has(path.slice(0, -4) + '.img')) ||
			(path.endsWith('.sdt') && files.has(path.slice(0, -4) + '.raw'))) {
			return { id, name, kind: 'file', isContainer: false, size: blob.size,
				meta: { gtaCompanion: true }, blob: async () => binary(await bytes(blob), 'application/octet-stream') };
		}
		const dir = files.get(path.replace(/\.img$/, '.dir'));
		if (path.endsWith('.img') && dir) {
			return container(id, name, blob, 'GTA IMG', async () => {
				const entries = readDir(await bytes(dir), blob.size);
				return entries.map(e => {
					const file = blob.slice(e.offset, e.offset + e.length);
					const childId = `${id}/${e.name}`;
					if (/\.txd$/i.test(e.name)) {
						dictionaries.set(e.name.slice(0, -4).toLowerCase(), file);
						return txdNode(childId, e.name, file);
					}
					// IMG v1 truncates names to 24 bytes, including their extension.
					if (/\.dff$/i.test(e.name) || (e.name.length === 24 && /\.d$/i.test(e.name))) return model(childId, e.name, file);
					return gtaData(childId, e.name, file) ?? { id: childId, name: e.name, kind: 'file', size: e.length, isContainer: false,
						blob: async () => binary(await bytes(file), 'application/octet-stream') };
				});
			});
		}
		if (path.endsWith('.vb')) {
			return container(id, name, blob, 'PS2 VB', async () => [
				{ ...decoded(id, name.replace(/\.vb$/i, '.wav'), 'PS-ADPCM stereo', async () =>
					binary(decodeVb(await bytes(blob)), 'audio/wav'), 44 + blob.size * 3.5),
					meta: { decoded: true, gtaVoice: !path.startsWith('audio/music/') } },
			]);
		}
		const sdt = files.get(path.replace(/\.raw$/, '.sdt'));
		if (path.endsWith('.raw') && sdt) {
			return container(id, name, blob, 'GTA sound bank', async () => {
				if (blob.size === 80 && sdt.size > 12 && isSilentBank(await bytes(blob))) {
					return [json(id, 'Silent placeholder', () => ({
						description: 'No sample payloads on disc. SDT ranges describe a larger bank.',
						declaredSamples: sdt.size / 12, actualBytes: blob.size,
					}))];
				}
				return readSdt(await bytes(sdt), blob.size).map(({ index, offset, length, rate }) =>
					decoded(id, `${name.slice(0, -4)}_${String(index).padStart(4, '0')}.wav`, `PS-ADPCM ${rate} Hz`, async () => {
						const samples = decodePsAdpcm(await bytes(blob.slice(offset, offset + length)));
						return binary(encodeWav(samples, rate, 1), 'audio/wav');
					}, 44 + Math.floor(length / 16) * 56));
			});
		}
	};
}
