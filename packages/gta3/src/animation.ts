/**
 * GTA III ANPK animations (GTAMods Wiki: IFP, ANPK version) and the
 * PS2 cutscene SKA streams. SKA stores RenderWare quaternion/translation
 * keys interleaved in time; the last word links to the preceding key as
 * a byte offset from the start of the key array, not a bone index.
 */
import { text, view } from './rw.js';

export interface Key {
	time: number;
	rotation: number[];
	translation?: number[];
	scale?: number[];
}

export interface Track {
	name: string;
	keys: Key[];
	boneId?: number;
	child?: number;
	sibling?: number;
}

export interface Clip {
	name: string;
	duration: number;
	tracks: Track[];
}

function key(v: DataView, p: number, translated: boolean): Key {
	const floats = (start: number, n: number) => Array.from({ length: n }, (_, i) => v.getFloat32(start + 4 * i, true));
	return {
		rotation: floats(p, 4),
		translation: translated ? floats(p + 16, 3) : undefined,
		time: v.getFloat32(p + (translated ? 28 : 16), true),
	};
}

export function readSka(bytes: Uint8Array): Clip {
	const v = view(bytes);
	const count = v.getUint32(0, true);
	const duration = v.getFloat32(8, true);
	if (!count || count * 36 + 12 > bytes.length || !Number.isFinite(duration) || duration < 0) throw new Error('Invalid SKA header');
	const tracks: Track[] = [];
	const owners: Track[] = [];
	for (let i = 0; i < count; i++) {
		const p = 12 + i * 36;
		const frame = key(v, p, true);
		let track: Track;
		if (frame.time === 0) {
			track = { name: `Track ${tracks.length}`, keys: [] };
			tracks.push(track);
		} else {
			track = owners[v.getUint32(p + 32, true) / 36];
			if (!track) throw new Error(`Invalid SKA key link at ${i}`);
		}
		track.keys.push(frame);
		owners.push(track);
	}
	return { name: 'SKA', duration, tracks };
}

/** IFP chunks have an eight-byte header and four-byte alignment. */
function* sections(data: Uint8Array) {
	const v = view(data);
	for (let p = 0; p + 8 <= data.length;) {
		const end = p + 8 + v.getUint32(p + 4, true);
		const type = text(data.subarray(p, p + 4));
		if (end > data.length) throw new Error(`Truncated IFP ${type}`);
		yield { type, data: data.subarray(p + 8, end) };
		p = Math.ceil(end / 4) * 4;
	}
}

/** Keep banks compact while matching cutscene actors to models. */
export function indexIfp(bytes: Uint8Array) {
	const [bank] = sections(bytes);
	if (bank?.type !== 'ANPK') throw new Error('Expected ANPK animation bank');
	const [info, ...parts] = sections(bank.data);
	const clips = [];
	for (let i = 0; i < parts.length; i += 2) {
		if (parts[i].type !== 'NAME' || parts[i + 1]?.type !== 'DGAN') throw new Error('Invalid IFP clip');
		const name = text(parts[i].data);
		const channels: (Omit<Track, 'keys'> & { read(): Key[] })[] = [];
		let duration = 0;
		for (const channel of sections(parts[i + 1].data)) {
			if (channel.type !== 'CPAN') continue;
			const [bone, keys] = sections(channel.data);
			const header = view(bone.data);
			const count = header.getUint32(28, true);
			if (!count) continue;
			const boneName = text(bone.data.subarray(0, 28));
			const stride = keys?.type === 'KR00' ? 20 : keys?.type === 'KRT0' ? 32 : keys?.type === 'KRTS' ? 44 : 0;
			if (!stride || count * stride > keys.data.length) throw new Error(`Invalid IFP keys: ${name}/${boneName}`);
			const v = view(keys.data);
			duration = Math.max(duration, v.getFloat32(count * stride - 4, true));
			channels.push({
				name: boneName,
				boneId: bone.data.length === 44 ? header.getInt32(40, true) : undefined,
				child: bone.data.length >= 48 ? header.getInt32(40, true) : undefined,
				sibling: bone.data.length >= 48 ? header.getInt32(44, true) : undefined,
				read: () => Array.from({ length: count }, (_, j) => {
					const p = j * stride;
					const frame = key(v, p, stride >= 32);
					if (stride === 44) {
						frame.scale = [28, 32, 36].map(offset => v.getFloat32(p + offset, true));
						frame.time = v.getFloat32(p + 40, true);
					}
					return frame;
				}),
			});
		}
		const load = (): Clip => ({
			name, duration,
			tracks: channels.map(({ read, ...info }) => ({ ...info, keys: read() })),
		});
		clips.push({ name, duration, bones: channels.map(c => c.name.toLowerCase()), load });
	}
	if (clips.length !== view(info.data).getUint32(0, true)) throw new Error('Incorrect IFP clip count');
	return { name: text(info.data.subarray(4)), clips };
}

export function readIfp(bytes: Uint8Array) {
	const bank = indexIfp(bytes);
	return { name: bank.name, clips: bank.clips.map(c => c.load()) };
}
