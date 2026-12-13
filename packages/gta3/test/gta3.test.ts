import { describe, expect, it } from 'vitest';
import { displayFont, pssAudio, readDff, readDir, readSdt, readTxd } from '../src/index';

const bytes = (...values: number[]) => Uint8Array.from(values);
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap(p => Array.from(p)));
const words = (...values: number[]) => new Uint8Array(Uint32Array.from(values).buffer);
const floats = (...values: number[]) => new Uint8Array(Float32Array.from(values).buffer);
const ascii = (s: string) => new TextEncoder().encode(s);
const chunk = (id: number, ...parts: Uint8Array[]) => {
	const payload = join(...parts);
	return join(words(id, payload.length, 0x310), payload);
};

describe('GTA III PS2', () => {
	it('bounds IMG sector ranges and SDT byte ranges against their respective files', () => {
		const directory = new Uint8Array(32);
		directory.set(join(words(2, 1), ascii('test.dff')));
		expect(readDir(directory, 6144)).toEqual([{ name: 'test.dff', offset: 4096, length: 2048 }]);
		expect(() => readDir(directory, 6143)).toThrow(/IMG/);
		expect(readSdt(words(16, 32, 12000), 48)[0].rate).toBe(12000);
		expect(() => readSdt(words(16, 32, 12000), 47)).toThrow(/SDT/);
	});

	it('decodes low-nibble-first PS2 indexed pixels with GS half-range alpha', () => {
		const palette = new Uint8Array(64);
		palette.set(bytes(255, 0, 0, 128, 0, 255, 0, 64), 4);
		const header = words(2, 1, 4, 0x24504, ...Array(8).fill(0), 81, 144, 0, 0);
		const pixels = join(new Uint8Array(80), bytes(0x21), new Uint8Array(80), palette);
		const txd = chunk(22, chunk(1, words(1)), chunk(21,
			chunk(1, ascii('PS2\0')), chunk(2, ascii('tile')), chunk(2),
			chunk(1, chunk(1, header), chunk(1, pixels))));
		expect(readTxd(txd)[0].decode().data).toEqual(bytes(255, 0, 0, 255, 0, 255, 0, 128));
	});

	it('maps both cases to upright atlas cells and ignores faint edge noise', () => {
		const data = new Uint8Array(512 * 512 * 4);
		data[(88 * 512 + 32) * 4 + 3] = 255;
		data[(88 * 512 + 63) * 4 + 3] = 4;
		const font = displayFont({ width: 512, height: 512, data });
		expect(font.glyphs.find(g => g.codepoints.includes(97))).toMatchObject({
			codepoints: [65, 97], width: 1, height: 1, y: 8, advance: 2,
		});
	});

	it('places an indexed triangle at its atomic frame translation', () => {
		const frame = join(floats(1, 0, 0, 0, 1, 0, 0, 0, 1, 3, 4, 5), words(-1, 0));
		const material = chunk(7, chunk(1, words(0, -1, 0, 0)));
		const geometry = chunk(15, chunk(1,
			words(2, 1, 3, 1), floats(1, 1, 1), words(1, 2 << 16),
			floats(0, 0, 0, 1), words(1, 0), floats(0, 0, 0, 1, 0, 0, 0, 1, 0)),
			chunk(8, chunk(1, words(1, -1)), material));
		const dff = chunk(16, chunk(1, words(1)), chunk(14, chunk(1, words(1), frame)),
			chunk(26, chunk(1, words(1)), geometry), chunk(20, chunk(1, words(0, 0, 5, 0))));
		const mesh = readDff(dff);
		expect([...mesh.positions]).toEqual([3, 4, 5, 4, 4, 5, 3, 5, 5]);
		expect([...mesh.indices]).toEqual([0, 1, 2]);
	});

	it('reassembles private PSS audio across packet boundaries and interleaves stereo PCM', () => {
		const packet = (payload: Uint8Array) => join(bytes(0, 0, 1, 0xbd, 0, payload.length + 7,
			0x80, 0, 0, 0xff, 0xa0, 0, 0), payload);
		const header = join(ascii('SShd'), words(24, 1, 48000, 2, 4, -1, -1), ascii('SSbd'), words(8));
		const wav = pssAudio(join(packet(join(header, bytes(1, 0, 2, 0))), packet(bytes(3, 0, 4, 0))))!;
		expect(wav.slice(44)).toEqual(bytes(1, 0, 3, 0, 2, 0, 4, 0));
	});
});
