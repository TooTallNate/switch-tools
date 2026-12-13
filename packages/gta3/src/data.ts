/**
 * PS2 III data tables. References: GTAMods Wiki (GXT, SCM header,
 * Waterpro.dat, CULLZONE.DAT), PS2SDK ROMDIR and ELF32 definitions.
 * The SCM output describes sections and mission entry points, not code.
 */
import { text, view } from './rw.js';

export function readGxt(b: Uint8Array): Record<string, string> {
	const v = view(b);
	const end = 8 + v.getUint32(4, true);
	// Vice City prefixes the main and mission dictionaries with TABL.
	// Only the main table omits the repeated eight-byte name at its offset.
	if (text(b.subarray(0, 4)) === 'TABL') {
		if (end > b.length || (end - 8) % 12) throw new Error('Invalid GXT table directory');
		const all: Record<string, string> = Object.create(null);
		for (let p = 8; p < end; p += 12) {
			const name = text(b.subarray(p, p + 8));
			const start = v.getUint32(p + 8, true) + (name === 'MAIN' ? 0 : 8);
			if (start < end || text(b.subarray(start, start + 4)) !== 'TKEY') throw new Error(`Invalid GXT table ${name}`);
			for (const [key, value] of Object.entries(readGxt(b.subarray(start)))) all[`${name}/${key}`] = value;
		}
		return all;
	}
	if (text(b.subarray(0, 4)) !== 'TKEY' || (end - 8) % 12 || text(b.subarray(end, end + 4)) !== 'TDAT') {
		throw new Error('Invalid GXT directory');
	}
	const limit = end + 8 + v.getUint32(end + 4, true);
	if (limit > b.length) throw new Error('Truncated GXT');
	const decoder = new TextDecoder('utf-16le');
	const strings: Record<string, string> = Object.create(null);
	for (let i = 8; i < end; i += 12) {
		const start = end + 8 + v.getUint32(i, true);
		if (start >= limit) throw new Error('GXT offset out of range');
		let p = start;
		while (p + 1 < limit && v.getUint16(p, true)) p += 2;
		strings[text(b.subarray(i + 4, i + 12))] = decoder.decode(b.subarray(start, p));
	}
	return strings;
}

export function readScm(b: Uint8Array) {
	const v = view(b);
	const u32 = (i: number) => v.getUint32(i, true);
	function next(p: number) {
		if (v.getUint16(p, true) !== 2 || b[p + 2] !== 1 || u32(p + 3) <= p || u32(p + 3) > b.length) throw new Error('Invalid SCM section');
		return u32(p + 3);
	}
	const objects = next(0), directory = next(objects), code = next(directory);
	const models = [];
	for (let i = objects + 12; i + 24 <= directory; i += 24) models.push(text(b.subarray(i, i + 24)));
	const count = v.getUint16(directory + 16, true);
	if (directory + 20 + count * 4 > code) throw new Error('Truncated mission table');
	const missions = Array.from({ length: count }, (_, index) => {
		const p = directory + 20 + index * 4;
		const offset = u32(p), end = index + 1 === count ? b.length : u32(p + 4);
		if (end > b.length || offset > end) throw new Error('Invalid mission offset');
		// SCRIPT_NAME (03A4) normally follows the mission's setup commands.
		const label = b.subarray(offset, Math.min(offset + 128, end));
		let name = '';
		for (let i = 0; i + 10 <= label.length; i++) {
			if (label[i] === 0xa4 && label[i + 1] === 3) { name = text(label.subarray(i + 2, i + 10)); break; }
		}
		return { index, name, offset, size: end - offset };
	});
	return { codeOffset: code, mainSize: u32(directory + 8), largestMission: u32(directory + 12), missions, models };
}

export function readGtaDat(name: string, b: Uint8Array) {
	const v = view(b);
	const floats = (p: number, count: number) => Array.from({ length: count }, (_, i) => v.getFloat32(p + i * 4, true));
	if (/^chase\d+\.dat$/i.test(name)) {
		if (b.length % 28) throw new Error('Truncated vehicle recording');
		return Array.from({ length: b.length / 28 }, (_, frame) => ({
			frame, position: floats(frame * 28 + 16, 3),
			right: Array.from({ length: 3 }, (_, i) => v.getInt8(frame * 28 + 6 + i) / 127),
			forward: Array.from({ length: 3 }, (_, i) => v.getInt8(frame * 28 + 9 + i) / 127),
		}));
	}
	if (/^waterpro\.dat$/i.test(name)) {
		const count = v.getUint32(0, true);
		if (count > 48) throw new Error('Invalid water table');
		return Array.from({ length: count }, (_, i) => ({
			height: v.getFloat32(4 + i * 4, true), rectangle: floats(196 + i * 16, 4),
		}));
	}
	const attributes = 4 + 512 * 52;
	const count = v.getUint32(0, true), zones = v.getUint32(attributes, true);
	if (count > 512 || zones > 512) throw new Error('Invalid cull zone count');
	return {
		cullZones: Array.from({ length: count }, (_, i) => ({
			center: floats(4 + 52 * i, 3), bounds: floats(16 + 52 * i, 6), firstIndex: v.getUint32(40 + 52 * i, true),
		})),
		attributeZones: Array.from({ length: zones }, (_, i) => ({
			bounds: floats(attributes + 4 + i * 28, 6), flags: v.getUint16(attributes + 28 + 28 * i, true),
		})),
	};
}

export function readIrx(b: Uint8Array) {
	const v = view(b);
	if (v.getUint32(0) !== 0x7f454c46 || b[4] !== 1 || b[5] !== 1) throw new Error('Expected ELF32 LE');
	const table = v.getUint32(32, true), stride = v.getUint16(46, true), count = v.getUint16(48, true);
	if (stride < 40 || table + stride * count > b.length) throw new Error('Invalid IRX section table');
	const header = table + stride * v.getUint16(50, true);
	const strings = v.getUint32(header + 16, true);
	const sections = Array.from({ length: count }, (_, i) => {
		const p = table + stride * i;
		const start = strings + v.getUint32(p, true);
		return { name: text(b.subarray(start, start + 64)), type: v.getUint32(p + 4, true),
			offset: v.getUint32(p + 16, true), size: v.getUint32(p + 20, true) };
	});
	return { machine: v.getUint16(18, true), entryPoint: v.getUint32(24, true), sections };
}

export function readRomDir(b: Uint8Array) {
	const entries = [];
	const v = view(b);
	if (text(b.subarray(0, 10)) !== 'RESET' || text(b.subarray(16, 26)) !== 'ROMDIR') throw new Error('Missing ROMDIR');
	let offset = 0;
	for (let p = 0; p + 16 <= b.length && b[p]; p += 16) {
		const name = text(b.subarray(p, p + 10)), size = v.getUint32(p + 12, true);
		if (offset + size > b.length) throw new Error(`Truncated IOP module ${name}`);
		entries.push({ name, offset, size, infoSize: v.getUint16(p + 10, true) });
		offset += Math.ceil(size / 16) * 16;
	}
	return entries;
}
