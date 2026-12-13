/**
 * PS2 GTA III uses headerless 8 KiB block-interleaved stereo VB streams
 * and mono SPU samples indexed by 12-byte SDT records. PSS movies carry
 * SShd PCM in private_stream_1 (see vgmstream's pss and ss2 parsers).
 */
import { decodePsAdpcm, encodeWav } from '@tootallnate/ps-adpcm';
import { view, text } from './rw.js';

/** Vice City's SFX31 has an obsolete four-entry SDT but the RAW is
 * just the same 80-byte silent SPU placeholder used in adjacent banks. */
export function isSilentBank(data: Uint8Array): boolean {
	if (data.length !== 80 || data[49] !== 1 || data[64] !== 7) return false;
	return data.every((value, i) => {
		if (i >= 66) return value === 0x77;
		if (i === 16 || i === 32 || i === 48) return value === 12;
		return i === 49 || i === 64 || value === 0;
	});
}

export function readSdt(bytes: Uint8Array, size: number) {
	const v = view(bytes);
	const samples = [];
	if (bytes.length % 12) throw new Error('Truncated SDT');
	for (let i = 0; i < bytes.length; i += 12) {
		const offset = v.getUint32(i, true), length = v.getUint32(i + 4, true), rate = v.getUint32(i + 8, true);
		if (!length) continue;
		if (!rate || rate > 192000 || offset + length > size) throw new Error(`Invalid SDT sample ${i / 12}`);
		samples.push({ offset, length, rate, index: i / 12 });
	}
	return samples;
}

export function decodeVb(data: Uint8Array) {
	const channel = (channel: number) => decodePsAdpcm(data, {
		blockInterleave: { numChannels: 2, bytesPerBlock: 8192, channel },
	});
	const left = channel(0), right = channel(1);
	const samples = new Int16Array(Math.min(left.length, right.length) * 2);
	for (let i = 0; i < samples.length; i += 2) {
		samples[i] = left[i >> 1];
		samples[i + 1] = right[i >> 1];
	}
	return encodeWav(samples, 32000, 2);
}

/** FFmpeg sees the MPEG-2 picture but not Sony's private audio packets. */
export function pssAudio(bytes: Uint8Array) {
	const v = view(bytes);
	const parts: Uint8Array[] = [];
	let total = 0;
	for (let i = 0; i + 9 <= bytes.length;) {
		const id = v.getUint32(i);
		if (id === 0x1ba) { i += 14 + (bytes[i + 13] & 7); continue; }
		if (id < 0x1bb || id > 0x1ff) { i++; continue; }
		const end = i + 6 + v.getUint16(i + 4);
		if (end > bytes.length) throw new Error('Truncated PSS packet');
		if (id === 0x1bd) {
			const part = bytes.subarray(i + 9 + bytes[i + 8] + 4, end);
			parts.push(part);
			total += part.length;
		}
		i = end;
	}
	if (!total) return null;
	const raw = new Uint8Array(total);
	let pos = 0;
	for (const part of parts) { raw.set(part, pos); pos += part.length; }
	const h = view(raw);
	if (text(raw.subarray(0, 4)) !== 'SShd' || h.getUint32(8, true) !== 1 || h.getUint32(16, true) !== 2) {
		throw new Error('Unsupported PSS audio');
	}
	const block = h.getUint32(20, true);
	if (!block || block % 2) throw new Error('Invalid PSS interleave');
	const length = Math.min(total - 40, h.getUint32(36, true));
	const samples = new Int16Array(Math.floor(length / (block * 2)) * block);
	for (let i = 0; i < samples.length; i += block) {
		for (let j = 0; j < block; j += 2) {
			const p = 40 + i * 2 + j;
			samples[i + j] = h.getInt16(p, true);
			samples[i + j + 1] = h.getInt16(p + block, true);
		}
	}
	return encodeWav(samples, h.getUint32(12, true), 2);
}
