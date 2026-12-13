/** RenderWare chunks have a 12-byte little-endian type, length, version header. */
export const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
export const text = (b: Uint8Array) => new TextDecoder().decode(b).split('\0', 1)[0];

export function* chunks(bytes: Uint8Array): Generator<{ type: number; data: Uint8Array }, void> {
	const v = view(bytes);
	for (let i = 0; i + 12 <= bytes.length;) {
		const type = v.getUint32(i, true);
		const end = i + 12 + v.getUint32(i + 4, true);
		if (end > bytes.length) throw new Error(`Truncated RenderWare chunk ${type}`);
		yield { type, data: bytes.subarray(i + 12, end) };
		i = end;
	}
}
