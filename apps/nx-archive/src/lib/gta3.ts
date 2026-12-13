/**
 * GTA III PS2 disc glue. IMG/DIR and RAW/SDT are sibling pairs, and
 * IDE records bind DFF names to TXD dictionaries across directories.
 * Keep lookups scoped to this disc, not the globally open file.
 */
import { bitmapFontToTtf, encodePng } from '@tootallnate/bitmap-font';
import { decodePsAdpcm, encodeWav } from '@tootallnate/ps-adpcm';
import { decodeVb, displayFont, readDff, readDir, readIde, readSdt, readTxd } from '@tootallnate/gta3';
import type { Node } from './archive';
import type { DecodedTexture } from './uasset-material-chain';
import type { RenderableMesh } from '../components/mesh-viewer';

const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const binary = (b: Uint8Array, type: string) => new Blob([b as BlobPart], { type });

function decoded(id: string, name: string, format: string, blob: () => Promise<Blob>, size?: number): Node {
	return { id: `${id}/${name}`, name, kind: 'file', isContainer: false, format, size, meta: { decoded: true }, blob };
}

function container(id: string, name: string, blob: Blob, format: string, getChildren: () => Promise<Node[]>): Node {
	return { id, name, kind: 'gta3', isContainer: true, size: blob.size, format, blob: async () => blob, getChildren };
}

export function txdNode(id: string, name: string, blob: Blob): Node {
	return container(id, name, blob, 'PS2 TXD', async () => {
		const nodes: Node[] = [];
		const names = new Set<string>();
		for (const texture of readTxd(await bytes(blob))) {
			let label = texture.name || 'texture';
			for (let i = 2; names.has(label); i++) label = `${texture.name} (${i})`;
			names.add(label);
			nodes.push(decoded(id, `${label}.png`, 'PS2 raster', async () => binary(encodePng(texture.decode()), 'image/png')));
			if (/^fonts\.txd$/i.test(name) && label === 'font1' && texture.width === 512 && texture.height === 512) {
				nodes.push(decoded(id, 'GTA III PS2 Display.ttf', 'Traced bitmap font', async () =>
					binary(bitmapFontToTtf(displayFont(texture.decode())), 'font/ttf')));
			}
		}
		return nodes;
	});
}

type Dictionaries = () => Promise<ReturnType<typeof readTxd>[]>;

export async function loadDff(node: Node) {
	const { materials, ...lod } = readDff(await bytes(await node.blob!()));
	const resolve = node.meta?.gtaTextures as Dictionaries | undefined;
	const dictionaries = await resolve?.() ?? [];
	const cache = new Map<string, DecodedTexture>();
	let wanted = 0, found = 0;
	const textures = materials.map(({ name, color }): DecodedTexture | null => {
		if (!name) return { width: 1, height: 1, pixels: color, packagePath: 'material', pixelFormat: 'RGBA', normalReconstructed: false };
		wanted++;
		let image = cache.get(name);
		if (!image) {
			for (const dict of dictionaries) {
				const t = dict.find(t => t.name.toLowerCase() === name);
				if (!t) continue;
				image = { width: t.width, height: t.height, pixels: t.decode().data, packagePath: name,
					pixelFormat: 'PS2 RGBA', normalReconstructed: false, flipY: false };
				cache.set(name, image);
				break;
			}
		}
		if (image) found++;
		return image ?? null;
	});
	const mesh: RenderableMesh = { lods: [lod], upAxis: 'z-up' };
	return { mesh, textures, wanted, found };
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

export function gtaDisc(files: Map<string, Blob>, loadIdeDirectories: () => Promise<void>) {
	let ide: Promise<Map<string, string>> | undefined;
	const bindings = async () => {
		await loadIdeDirectories();
		const map = new Map<string, string>();
		for (const [path, blob] of files) {
			if (path.endsWith('.ide')) for (const [key, value] of readIde(await blob.text())) map.set(key, value);
		}
		return map;
	};
	const dictionaries = new Map<string, Blob>();
	const cache = new Map<string, Promise<ReturnType<typeof readTxd>>>();
	function dictionary(name: string) {
		const blob = dictionaries.get(name) ?? files.get(`models/${name}.txd`);
		if (!blob) return [];
		let result = cache.get(name);
		if (!result) {
			result = bytes(blob).then(readTxd);
			if (cache.size >= 12) cache.delete(cache.keys().next().value!);
			cache.set(name, result);
		}
		return result;
	}
	function model(id: string, name: string, blob: Blob): Node {
		const node: Node = { id, name, kind: 'file', isContainer: false, size: blob.size, format: 'DFF',
			blob: async () => binary(await bytes(blob), 'application/octet-stream') };
		const gtaTextures: Dictionaries = async () => {
			const base = name.toLowerCase().replace(/\.dff$/, '');
			const table = await (ide ??= bindings());
			const keys = new Set([table.get(base) ?? base, base, 'generic', 'misc', 'particle']);
			return Promise.all([...keys].map(dictionary));
		};
		node.meta = { gtaTextures };
		return node;
	}
	return (id: string, path: string, name: string, blob: Blob): Node | undefined => {
		if (path.endsWith('.dff')) return model(id, name, blob);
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
					if (/\.dff$/i.test(e.name)) return model(childId, e.name, file);
					return { id: childId, name: e.name, kind: 'file', size: e.length, isContainer: false,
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
			return container(id, name, blob, 'GTA sound bank', async () =>
				readSdt(await bytes(sdt), blob.size).map(({ index, offset, length, rate }) =>
					decoded(id, `${name.slice(0, -4)}_${String(index).padStart(4, '0')}.wav`, `PS-ADPCM ${rate} Hz`, async () => {
						const samples = decodePsAdpcm(await bytes(blob.slice(offset, offset + length)));
						return binary(encodeWav(samples, rate, 1), 'audio/wav');
					}, 44 + Math.floor(length / 16) * 56)));
		}
	};
}
