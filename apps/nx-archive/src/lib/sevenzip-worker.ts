/// <reference lib="webworker" />
/** WORKERFS seeks in the input File; large outputs go straight to OPFS. */
import { runSevenZip } from '@tootallnate/sevenzip';

self.onmessage = async ({ data: { source, paths, output } }) => {
	let writer: FileSystemSyncAccessHandle | undefined;
	try {
		if (output) writer = await output.createSyncAccessHandle();
		const result = await runSevenZip(source, paths, writer && {
			write(bytes) {
				if (writer!.write(bytes) !== bytes.length) throw new Error('7z: incomplete disk write');
			},
			async finish() {
				writer!.close();
				writer = undefined;
				return output.getFile();
			},
		});
		self.postMessage({ result });
	} catch (error) {
		self.postMessage({ error: String(error) });
	} finally {
		writer?.close();
	}
};
