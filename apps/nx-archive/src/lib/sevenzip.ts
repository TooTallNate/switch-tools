/** Release the decoder and its WASM dictionary after each listing or block. */
import { parseSevenZip, type SevenZipRunner } from '@tootallnate/sevenzip';
import { materialize } from './psx';

const runInWorker: SevenZipRunner = async (source, paths) => {
	const worker = new Worker(new URL('./sevenzip-worker.ts', import.meta.url), { type: 'module' });
	try {
		return await new Promise<Blob>((resolve, reject) => {
			worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
			worker.onerror = (event) => reject(new Error(event.message || '7z worker failed'));
			worker.postMessage({ source, paths });
		});
	} finally {
		worker.terminate();
	}
};

export async function sevenZipEntries(blob: Blob) {
	const browser = typeof Worker !== 'undefined' && typeof navigator !== 'undefined' && !('Bun' in globalThis);
	return parseSevenZip(await materialize(blob), browser ? runInWorker : undefined);
}
