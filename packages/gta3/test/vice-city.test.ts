import { expect, it } from 'vitest';
import { displayFont, indexIfp, isSilentBank, readGxt, readTxd } from '../src/index';
import { readNative } from '../src/native';

const words = (...values: number[]) => new Uint8Array(Uint32Array.from(values).buffer);
const floats = (...values: number[]) => new Uint8Array(Float32Array.from(values).buffer);
const text = (s: string) => new TextEncoder().encode(s);
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap(b => [...b]));
function chunk(type: number | string, ...parts: Uint8Array[]) {
	const data = join(...parts);
	return join(typeof type === 'string' ? join(text(type), words(data.length)) : words(type, data.length, 0xc02ffff), data);
}

it('distinguishes swizzled 4-bit transfers from linear transfers with the same raster version', () => {
	const pixels = new Uint8Array(64);
	pixels[0] = 0x21;
	pixels[1] = 0x43;
	const palette = new Uint8Array(96);
	for (let i = 0; i < 16; i++) palette[i * 4] = i;
	const raster = (w: number, h: number) => chunk(21,
		chunk(1, text('PS2\0')), chunk(2, text('tile')), chunk(2),
		chunk(1, chunk(1, words(32, 4, 4, 0x24504, ...Array(8).fill(0), 144, 176, 0, 0)),
			chunk(1, new Uint8Array(32), words(w, h, 0x52), new Uint8Array(36), pixels, new Uint8Array(80), palette)));
	const [linear, tiled] = readTxd(chunk(22, chunk(1, words(2)), raster(32, 4), raster(16, 2)));
	const a = linear.decode().data, b = tiled.decode().data;
	expect([0, 1, 2, 3].map(i => a[i * 4])).toEqual([1, 2, 3, 4]);
	expect([0, 68, 8, 76].map(i => b[i * 4])).toEqual([1, 2, 3, 4]);
});

it('uses the lower HUD alphabet rather than the sans-serif cells for Vice City Display', () => {
	const data = new Uint8Array(512 * 512 * 4);
	data[((360 + 2) * 512 + 11 * 32) * 4 + 3] = 255;
	const font = displayFont({ width: 512, height: 512, data }, 'vc-display');
	expect(font.glyphs.find(g => g.codepoints.includes(65))).toMatchObject({ y: 2, height: 1, codepoints: [65, 97] });
});

it('reads the RGBA palette and first indexed mip of a D3D8 texture inside a PS2 dictionary', () => {
	const header = new Uint8Array(88);
	const v = new DataView(header.buffer);
	v.setUint32(0, 8, true);
	v.setUint32(72, 0x2600, true);
	v.setUint16(80, 1, true);
	v.setUint16(82, 1, true);
	header[84] = 8;
	const palette = new Uint8Array(1024);
	palette.set([255, 32, 0, 255], 12);
	const [texture] = readTxd(chunk(22, chunk(21, chunk(1, header, palette, words(1), Uint8Array.of(3)))));
	expect([...texture.decode().data]).toEqual([255, 32, 0, 255]);
});

it('decodes PS2 DMA strips, including parity and fresh batches without bridge triangles', () => {
	const batch = join(words(0, 0, 0, 0x68048000),
		floats(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0),
		words(0, 0, 0, 0x64048001), floats(0, 0, 1, 0, 0, 1, 1, 1));
	const packet = join(words(0x6000000e, 0, 0, 0), batch, batch);
	const native = chunk(0x510, chunk(1, words(4, packet.length, 1), packet));
	const geom = readNative(join(chunk(0x50e, words(1, 1, 6, 6, 2)), native));
	expect(geom.indices).toEqual([0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7]);
	expect(geom.sections).toEqual([{ slot: 2, start: 0, count: 12 }]);
	expect(geom.uv.slice(-2)).toEqual([1, 1]);
	expect(() => readNative(native.slice(0, -1))).toThrow(/Truncated/);
});

it('reads KRTS times after the scale vector and preserves the HAnim bone ID', () => {
	const motion = chunk('ANPK', chunk('INFO', words(1), text('bank')), chunk('NAME', text('move')),
		chunk('DGAN', chunk('CPAN', chunk('ANIM', text('Root'), new Uint8Array(24), words(1, 0, 0, 31)),
			chunk('KRTS', floats(0, 0, 0, 1, 2, 3, 4, 1, 2, 1, 1.5)))));
	const clip = indexIfp(motion).clips[0];
	expect(clip.duration).toBe(1.5);
	expect(clip.load().tracks[0]).toMatchObject({
		boneId: 31, keys: [{ translation: [2, 3, 4], scale: [1, 2, 1], time: 1.5 }],
	});
});

it('preserves repeated keys across MAIN and mission GXT tables', () => {
	const table = (code: number) => join(chunk('TKEY', words(0), text('LABEL\0\0\0')), chunk('TDAT', words(code)));
	const data = join(chunk('TABL', text('MAIN\0\0\0\0'), words(32), text('TAXI\0\0\0\0'), words(64)),
		table(65), text('TAXI\0\0\0\0'), table(66));
	expect(readGxt(data)).toEqual({ 'MAIN/LABEL': 'A', 'TAXI/LABEL': 'B' });
});

it('requires the exact silent SPU marker, not just an 80-byte file', () => {
	const b = new Uint8Array(80);
	b[16] = b[32] = b[48] = 12;
	b[49] = 1;
	b[64] = 7;
	b.fill(0x77, 66);
	expect(isSilentBank(b)).toBe(true);
	b[31] = 1;
	expect(isSilentBank(b)).toBe(false);
});
