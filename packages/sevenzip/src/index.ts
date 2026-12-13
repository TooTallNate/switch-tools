/**
 * 7z via the 7-Zip CLI (7z-wasm). `l -slt` lists the solid block index
 * for each path. A solid block shares one compression dictionary, so
 * extract its members together, in archive order, on first access.
 * See 7-Zip's DOC/7zFormat.txt and the CLI switches -slt, -so and -spd.
 */
export interface SevenZipEntry {
	name: string;
	size: number;
	isDirectory: boolean;
	data(): Promise<Blob>;
}

export function isSevenZip(head: Uint8Array): boolean {
	return [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c].every((b, i) => head[i] === b);
}

/** Omit paths to list the archive; otherwise return the raw concatenated bytes. */
export type SevenZipRunner = (source: Blob, paths?: string[], size?: number) => Promise<Blob>;

/** A sink can spool a large block to disk instead of building an in-memory Blob. */
export interface SevenZipSink {
	write(bytes: Uint8Array): void;
	finish(): Promise<Blob>;
}

/**
 * Read a bounded prefix of a large member for directory probing. The CLI
 * decompresses sequentially, so unwind the synchronous stdout callback as
 * soon as enough bytes have arrived. A partial read cannot verify the CRC;
 * the normal extraction still does so when the member itself is opened.
 */
export async function readSevenZipPrefix(source: Blob, path: string, limit: number): Promise<Blob> {
	if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError('Invalid 7z prefix size');
	const done = new Error('7z prefix complete');
	const pieces: Blob[] = [];
	let remaining = limit;
	try {
		return await runSevenZip(source, [path], {
			write(bytes) {
				const part = new Blob([bytes.subarray(0, remaining) as BlobPart]);
				pieces.push(part);
				remaining -= part.size;
				if (!remaining) throw done;
			},
			async finish() { return new Blob(pieces); },
		});
	} catch (err) {
		if (err !== done) throw err;
		return new Blob(pieces);
	}
}

export async function runSevenZip(source: Blob, paths?: string[], sink?: SevenZipSink): Promise<Blob> {
	const { default: SevenZip } = await import('7z-wasm');
	const lines: string[] = [];
	const errors: string[] = [];
	const { FS, WORKERFS, callMain } = await SevenZip({
		print: (line) => lines.push(line),
		printErr: (line) => errors.push(line),
	});
	FS.mkdir('/input');
	const file = '/input/archive.7z';
	if ('FileReaderSync' in globalThis) {
		// WORKERFS reads only requested ranges, including the end header.
		FS.mount(WORKERFS, { blobs: [{ name: 'archive.7z', data: source }] }, '/input');
	} else {
		// Non-worker runtimes (Node / Bun).
		FS.writeFile(file, new Uint8Array(await source.arrayBuffer()));
	}

	const chunks: Blob[] = [];
	const args = ['-bd', '-t7z', '-p', file];
	if (paths) {
		// Keep user paths out of both the command line and the filesystem.
		FS.writeFile('/paths', paths.join('\n'));
		args.unshift('x', '-so', '-spd', '-i@/paths');
		// Emscripten's regular stdout is line-buffered UTF-8. Consume binary
		// writes before that conversion and snapshot the reused WASM buffer.
		const write = FS.write;
		FS.write = (stream, bytes, offset, length, ...rest) => {
			if ((stream as { fd?: number }).fd !== 1) {
				return write(stream, bytes, offset, length, ...rest);
			}
			const view = new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset + offset, length);
			if (sink) sink.write(view);
			else chunks.push(new Blob([view]));
			return length;
		};
	} else {
		args.unshift('l', '-slt', '-ba');
	}
	// Emscripten sets process.exitCode in Node/Bun, even on success.
	// This is a library call; leave the host CLI's exit status alone.
	const host = (globalThis as { process?: { exitCode?: number } }).process;
	const previous = host?.exitCode;
	try {
		// The CLI returns its exit code despite the void typings.
		const code = callMain(args) as unknown as number;
		if (code) throw new Error(`7z: ${errors.join(' ').trim() || `exit code ${code}`}`);
	} finally {
		if (host && host.exitCode !== previous) host.exitCode = previous;
	}
	if (!paths) return new Blob([lines.join('\n')]);
	return sink ? sink.finish() : new Blob(chunks);
}

export async function parseSevenZip(
	source: Blob,
	run: SevenZipRunner = (blob, paths) => runSevenZip(blob, paths),
): Promise<SevenZipEntry[]> {
	const head = new Uint8Array(await source.slice(0, 32).arrayBuffer());
	if (!isSevenZip(head)) throw new Error('7z: invalid signature');
	if (head.length < 32) throw new Error('7z: incomplete start header');
	const header = new DataView(head.buffer);
	const end = 32n + header.getBigUint64(12, true) + header.getBigUint64(20, true);
	if (end > BigInt(source.size)) {
		throw new Error(`7z: incomplete archive (expected at least ${end} bytes, got ${source.size})`);
	}

	interface Block {
		paths: string[];
		size: number;
		data?: Promise<Blob>;
	}
	const blocks = new Map<string, Block>();
	const entries: SevenZipEntry[] = [];
	const listing = await (await run(source)).text();
	// A scan can request many siblings at once. Only run one decoder at a time.
	let pending = Promise.resolve();
	for (const record of listing.split('\n\n')) {
		if (!record) continue;
		const fields = new Map<string, string>();
		for (const line of record.split('\n')) {
			if (!line) continue;
			const sep = line.indexOf(' = ');
			if (sep < 0) throw new Error('7z: unsupported listing or filename');
			fields.set(line.slice(0, sep), line.slice(sep + 3));
		}
		const name = fields.get('Path');
		const size = Number(fields.get('Size'));
		if (!name || !Number.isSafeInteger(size) || size < 0) throw new Error('7z: invalid file record');
		const isDirectory = fields.get('Attributes')?.startsWith('D') ?? false;
		if (!size) {
			entries.push({ name, size, isDirectory, data: async () => new Blob() });
			continue;
		}
		const id = fields.get('Block');
		if (!id) throw new Error(`7z: missing compression block for ${name}`);
		const block: Block = blocks.get(id) ?? { paths: [], size: 0 };
		blocks.set(id, block);
		const offset = block.size;
		block.size += size;
		block.paths.push(name);
		entries.push({
			name, size, isDirectory,
			async data() {
				if (fields.get('Encrypted') === '+') throw new Error('7z: encrypted files are unsupported');
				if (!block.data) {
					block.data = pending.then(async () => {
						const bytes = await run(source, block.paths, block.size);
						if (bytes.size !== block.size) throw new Error(`7z: unexpected size for block ${id}`);
						return bytes;
					});
					pending = block.data.then(() => {}, () => {});
				}
				return (await block.data).slice(offset, offset + size);
			},
		});
	}
	return entries;
}
