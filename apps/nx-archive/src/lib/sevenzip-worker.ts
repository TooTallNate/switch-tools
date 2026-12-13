/** WORKERFS uses FileReaderSync to seek directly in a browser File. */
import { runSevenZip } from '@tootallnate/sevenzip';

self.onmessage = async ({ data: { source, paths } }) => {
	try {
		self.postMessage({ result: await runSevenZip(source, paths) });
	} catch (error) {
		self.postMessage({ error: String(error) });
	}
};
