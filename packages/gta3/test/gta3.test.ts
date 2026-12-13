import { describe, expect, it } from 'vitest';
import {
	displayFont, maskedTexture, poseDff, pssAudio, readCol, readDff, readDir, readGxt, readIfp, readPs2Icon,
	readSdt, readSka, readTxd, readWheelBindings,
} from '../src/index';

const bytes = (...values: number[]) => Uint8Array.from(values);
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap(p => Array.from(p)));
const words = (...values: number[]) => new Uint8Array(Uint32Array.from(values).buffer);
const floats = (...values: number[]) => new Uint8Array(Float32Array.from(values).buffer);
const ascii = (s: string) => new TextEncoder().encode(s);
const chunk = (id: number, ...parts: Uint8Array[]) => {
	const payload = join(...parts);
	return join(words(id, payload.length, 0x310), payload);
};

// One triangle instanced once per named frame, at a different X coordinate.
function frames(names: string[]) {
	const geometry = chunk(15, chunk(1,
		words(2, 1, 3, 1), floats(1, 1, 1), words(1, 2 << 16),
		floats(0, 0, 0, 1), words(1, 0), floats(0, 0, 0, 1, 0, 0, 0, 1, 0)),
		chunk(8, chunk(1, words(1, -1)), chunk(7, chunk(1, words(0, -1, 0, 0)))));
	const list = chunk(14, chunk(1, words(names.length), ...names.map((_, i) =>
		join(floats(1, 0, 0, 0, 1, 0, 0, 0, 1, i, 0, 0), words(-1, 0)))),
		...names.map(n => chunk(3, chunk(0x253f2fe, ascii(n)))));
	return chunk(16, chunk(1, words(names.length)), list, chunk(26, chunk(1, words(1)), geometry),
		...names.map((_, i) => chunk(20, chunk(1, words(i, 0, 5, 0)))));
}

describe('GTA III PS2', () => {
	it('keeps only the close detail variant of each static prop', () => {
		const model = readDff(frames(['gate_l1', 'gate_l0', 'post_l1']));
		expect(model.parts.map(part => model.bones[part.frame].name)).toEqual(['gate_l0', 'post_l1']);
	});

	it('combines separate diffuse and opacity maps across different resolutions', () => {
		const image = (name: string, data: Uint8Array) => ({
			name, mask: '', width: data.length / 4, height: 1, depth: 32,
			decode: () => ({ width: data.length / 4, height: 1, data }),
		});
		const base = image('metal', bytes(30, 45, 60, 255));
		const mask = image('wires', bytes(120, 120, 120, 0, 50, 50, 50, 192));
		expect(maskedTexture(base, mask).decode().data).toEqual(bytes(30, 45, 60, 0, 30, 45, 60, 192));
		expect(base.decode().data[3]).toBe(255);
	});

	it('chooses mutually exclusive vehicle parts, hides the distant shell, and retains unpaired parts', () => {
		const car = frames(['chassis_vlo', 'chassis_hi', 'door_lf_hi_ok', 'door_lf_hi_dam',
			'bonnet_hi_dam', 'bonnet_hi_ok', 'extra1', 'windscreen_hi_ok']);
		const intact = readDff(car);
		expect(intact.damageParts).toEqual(['door_lf', 'bonnet']);
		expect([...intact.positions.filter((_, i) => i % 9 === 0)]).toEqual([1, 2, 5, 7]);
		const dented = readDff(car, { damaged: ['door_lf'], extras: ['extra1'] });
		expect([...dented.positions.filter((_, i) => i % 9 === 0)]).toEqual([1, 3, 5, 6, 7]);
	});

	it('looks up vehicle wheels by IDE model ID and scales each instance at its dummy', () => {
		const types = readWheelBindings('160, wheel_custom, generic, 2, 20, 70, 0\n91, demo, demo, car, A, B, C, 10, 7, 0, 160, 0.8');
		const mesh = readDff(frames(['chassis_hi', 'wheel_rf_dummy', 'wheel_lf_dummy']), {
			wheel: { ...types.get('demo')!, data: frames(['wheel_custom_l0']) },
		});
		expect(mesh.numVertices).toBe(15);
		expect(mesh.positions[30]).toBeCloseTo(1.8);
		expect(mesh.positions[39]).toBeCloseTo(1.2);
	});

	it('interpolates an ANPK translation on the matching frame without changing the bind pose', () => {
		function section(tag: string, ...parts: Uint8Array[]) {
			const data = join(...parts);
			return join(ascii(tag), words(data.length), data, new Uint8Array((-data.length) & 3));
		}
		const bank = section('ANPK', section('INFO', words(1), ascii('test')), section('NAME', ascii('move\0')),
			section('DGAN', section('INFO', words(1, 0)), section('CPAN',
				section('ANIM', ascii('Body'), new Uint8Array(24), words(2, 0, 1, -1, -1)),
				section('KRT0', floats(0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, -1, 2, 4, 6, 1)))));
		const model = readDff(frames(['body']));
		const out = model.positions.slice();
		poseDff(model, readIfp(bank).clips[0], 0.5, out);
		expect([...out.slice(0, 3)]).toEqual([1, 2, 3]);
		expect([...model.positions.slice(0, 3)]).toEqual([0, 0, 0]);
	});

	it('follows SKA previous-key links when tracks are interleaved out of order', () => {
		const key = (time: number, link: number) => join(floats(0, 0, 0, 1, 0, 0, 0, time), words(link));
		const clip = readSka(join(words(4, 0), floats(3), key(0, -1), key(0, -1), key(1, 36), key(3, 0)));
		expect(clip.tracks.map(t => t.keys.map(k => k.time))).toEqual([[0, 3], [0, 1]]);
	});

	it('reads the PS2 icon mesh and opaque BGR555 texture after its animation', () => {
		const b = join(words(0x10000, 1, 7, 0, 3), new Uint8Array(72), words(1, 1, 0, 0, 1),
			words(0, 1, 0, 0), bytes(31, 0), new Uint8Array(32766));
		expect(readPs2Icon(b).image.data.slice(0, 4)).toEqual(bytes(255, 0, 0, 255));
		expect(() => readPs2Icon(b.slice(0, -1))).toThrow(/Truncated/);
	});

	it('reads collision records consecutively and checks primitive counts', () => {
		const record = join(ascii('COLL'), words(104), new Uint8Array(64),
			words(1), floats(2, 3, 4, 5), words(0, 0, 0, 0, 0));
		expect(readCol(join(record, record))[1].spheres[0].center).toEqual([3, 4, 5]);
		expect(readCol(join(record, new Uint8Array(2048 - record.length)))).toHaveLength(1);
		expect(() => readCol(join(record, bytes(0, 0, 1)))).toThrow(/COLL/);
		record[72] = 50;
		expect(() => readCol(record)).toThrow(/Invalid COLL/);
	});

	it('resolves GXT UTF-16 strings by byte offset, not key order', () => {
		const table = join(ascii('TKEY'), words(12, 4), ascii('LABEL\0\0\0'), ascii('TDAT'), words(8), bytes(65, 0, 0, 0, 66, 0, 0, 0));
		expect(readGxt(table).LABEL).toBe('B');
	});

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
			chunk(1, ascii('PS2\0')), chunk(2, ascii('tile')), chunk(2, ascii('TileGrid\0')),
			chunk(1, chunk(1, header), chunk(1, pixels))));
		const [texture] = readTxd(txd);
		expect(texture.mask).toBe('tilegrid');
		expect(texture.decode().data).toEqual(bytes(255, 0, 0, 255, 0, 255, 0, 128));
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
