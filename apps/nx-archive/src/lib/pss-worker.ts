/** Transcode PS2 MPEG-2 program streams with Sony private PCM to browser MP4. */
import { pssAudio } from '@tootallnate/gta3';
// @ts-expect-error The single-thread FFmpeg core ships no TS declarations.
import createCore from '@ffmpeg/core';
import wasmURL from '@ffmpeg/core/wasm?url';

self.onmessage = async ({ data }) => {
	try {
		const core = await createCore({ mainScriptUrlOrBlob: `#${btoa(JSON.stringify({ wasmURL }))}` });
		const source = new Uint8Array(data);
		const wav = pssAudio(source);
		core.FS.writeFile('movie.pss', source);
		const args = ['-i', 'movie.pss'];
		if (wav) {
			core.FS.writeFile('audio.wav', wav);
			args.push('-i', 'audio.wav', '-map', '0:v:0', '-map', '1:a:0');
		}
		const status = core.exec(...args, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18',
			'-pix_fmt', 'yuv420p', '-c:a', 'aac', 'movie.mp4');
		if (status) throw new Error(`PSS transcode failed (${status})`);
		self.postMessage({ mp4: new Blob([core.FS.readFile('movie.mp4')], { type: 'video/mp4' }) });
	} catch (e) {
		self.postMessage({ error: String(e) });
	}
};
