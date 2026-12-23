import { pollWatch, type WatchState } from "../adapters/trigger/index.ts";
import type { ForgeAdapter, TriggerEvent } from "../adapters/types.ts";

export interface WatchOptions {
	forge: ForgeAdapter;
	intervalSeconds: number;
	onEvent: (event: TriggerEvent) => Promise<void>;
	log: (line: string) => void;
	signal?: AbortSignal;
	/** Run one poll and stop (tests). */
	once?: boolean;
}

/** Polls assigned merge requests; emits an event only when a head or a comment is new. */
export async function runWatch(options: WatchOptions): Promise<void> {
	let state: WatchState = { heads: {}, comments: {} };
	while (!options.signal?.aborted) {
		try {
			const poll = await pollWatch(options.forge.reader, state);
			state = poll.next;
			for (const event of poll.events) {
				await options.onEvent(event);
			}
		} catch (error) {
			options.log(`watch poll failed: ${String(error)}`);
		}
		if (options.once) return;
		await new Promise((resolve) => setTimeout(resolve, options.intervalSeconds * 1000));
	}
}
