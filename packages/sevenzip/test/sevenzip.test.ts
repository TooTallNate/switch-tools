import { describe, expect, it, vi } from 'vitest';
import { parseSevenZip, readSevenZipPrefix, runSevenZip } from '../src/index';

// 7zz a test.7z test foo.txt — one solid LZMA2 block and a compressed header.
const archive = new Blob([Uint8Array.from(atob(
	'N3q8ryccAARipreAdwAAAAAAAAAhAAAAAAAAABlvF+YBAAV0ZXN0aGkAAACBMweuD85vVl76Dfokg9wXd2LyF6CdJmFH0vpC7POW73PQJ0vrY8wVqe/UqjVKc0Mq8Mgs/FUv7QO3Atab+XO75cOQ90ezV6FQYPAXojGIs2H++tqPOJ31+KXf6JKjqcRczz7hsM/vAAAAABcGCgEJbQAHCwEAASMDAQEFXQAQAAAMgJIKAXVYXVAAAA==',
), (c) => c.charCodeAt(0))]);

describe('7z', () => {
	it('stops at the requested byte within a solid member', async () => {
		expect(await (await readSevenZipPrefix(archive, 'foo.txt', 2)).text()).toBe('te');
		expect(await (await readSevenZipPrefix(archive, 'test/α.txt', 1)).text()).toBe('h');
	});

	it('lists without extracting and shares solid decoding across concurrent reads', async () => {
		const run = vi.fn((blob: Blob, paths?: string[]) => runSevenZip(blob, paths));
		const entries = await parseSevenZip(archive, run);
		expect(entries.map((e) => [e.name, e.isDirectory, e.size])).toEqual([
			['test', true, 0],
			['foo.txt', false, 4],
			['test/α.txt', false, 2],
		]);
		expect(run).toHaveBeenCalledTimes(1);
		const texts = await Promise.all(entries.map(async (e) => (await e.data()).text()));
		expect(texts).toEqual(['', 'test', 'hi']);
		expect(run).toHaveBeenCalledTimes(2);
	});

	it('reports an incomplete download before loading WASM', async () => {
		const run = vi.fn();
		await expect(parseSevenZip(archive.slice(0, 100), run)).rejects.toThrow('expected at least 184 bytes, got 100');
		expect(run).not.toHaveBeenCalled();
	});

	it('rejects corrupt solid data even when the decoder emits all bytes', async () => {
		const bytes = new Uint8Array(await archive.arrayBuffer());
		bytes[40] ^= 2;
		const entries = await parseSevenZip(new Blob([bytes]));
		await expect(entries[2].data()).rejects.toThrow(/CRC Failed/);
	});
});
