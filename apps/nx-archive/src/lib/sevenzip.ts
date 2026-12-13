/// <reference lib="dom.asynciterable" />
/** Release the decoder and its WASM dictionary after each listing or block. */
import { parseSevenZip, type SevenZipRunner } from '@tootallnate/sevenzip';
import { materialize } from './psx';

// Chrome can reject memory-backed Blobs after only a few hundred MiB.
// Keep disc images in origin-private temporary storage. A Web Lock protects
// each live tab/scan's files; locks are released even on worker termination.
const scratchName = 'nx-archive-7z-';
let scratch: Promise<FileSystemDirectoryHandle> | undefined;
let release: (() => void) | undefined;

/** Discard the scan worker's temporary files before it posts its final index. */
export async function clearSevenZipScratch() {
	if (!scratch) return;
	try {
		const dir = await scratch;
		await (await navigator.storage.getDirectory()).removeEntry(dir.name, { recursive: true });
	} catch {
		// An interrupted write can leave a locked file. Sweep it on next use.
	} finally {
		release?.();
		release = undefined;
		scratch = undefined;
	}
}

async function openScratch() {
	const root = await navigator.storage.getDirectory();
	for await (const name of root.keys()) {
		if (!name.startsWith(scratchName)) continue;
		await navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
			if (lock) await root.removeEntry(name, { recursive: true }).catch(() => {});
		});
	}
	const name = scratchName + crypto.randomUUID();
	return new Promise<FileSystemDirectoryHandle>((resolve, reject) => {
		navigator.locks.request(name, async () => {
			resolve(await root.getDirectoryHandle(name, { create: true }));
			if (typeof window !== 'undefined') {
				window.addEventListener('pagehide', (event) => {
					if (!event.persisted) void clearSevenZipScratch();
				});
			}
			await new Promise<void>((done) => { release = done; });
		}).catch(reject);
	});
}

const runInWorker: SevenZipRunner = async (source, paths, size) => {
	let output: FileSystemFileHandle | undefined;
	if (size && size >= 128 * 1024 * 1024 && typeof navigator.storage?.getDirectory === 'function' && navigator.locks) {
		const dir = await (scratch ??= openScratch());
		output = await dir.getFileHandle(crypto.randomUUID(), { create: true });
	}
	const worker = new Worker(new URL('./sevenzip-worker.ts', import.meta.url), { type: 'module' });
	try {
		return await new Promise<Blob>((resolve, reject) => {
			worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
			worker.onerror = (event) => reject(new Error(event.message || '7z worker failed'));
			worker.postMessage({ source, paths, output });
		});
	} finally {
		worker.terminate();
	}
};

export async function sevenZipEntries(blob: Blob) {
	const browser = typeof Worker !== 'undefined' && typeof navigator !== 'undefined' && !('Bun' in globalThis);
	return parseSevenZip(await materialize(blob), browser ? runInWorker : undefined);
}
