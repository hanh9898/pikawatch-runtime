import { readRecorded } from "../adapters/trigger/replay.ts";
import type { TriggerEvent } from "../adapters/types.ts";

export interface ReplayPort {
	reads: Record<string, unknown>;
	writes: unknown[];
}

export interface ReplayResult {
	ok: boolean;
	differences: string[];
	events: number;
}

/** Replays recorded port traffic and compares the writes with the recording (I10). */
export async function replayFile(path: string, replay: (event: TriggerEvent) => Promise<ReplayPort>): Promise<ReplayResult> {
	const records = readRecorded(path);
	const differences: string[] = [];
	let events = 0;
	for (const record of records) {
		if (!record.event) continue;
		events++;
		const actual = await replay(record.event);
		const expected = JSON.stringify(record.writes ?? []);
		const got = JSON.stringify(actual.writes);
		if (expected !== got) differences.push(`event ${JSON.stringify(record.event)}: writes differ: expected ${expected} got ${got}`);
	}
	return { ok: differences.length === 0, differences, events };
}
