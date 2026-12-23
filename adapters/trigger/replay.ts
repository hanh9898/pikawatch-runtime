import { readFileSync } from "node:fs";
import type { MrEvent } from "../../core/types.ts";
import type { TriggerEvent } from "../types.ts";

export interface RecordedEvent {
	event: TriggerEvent;
	reads?: Record<string, unknown>;
	writes?: unknown[];
}

/** Reads a --record JSONL file written by the audit log. */
export function readRecorded(path: string): RecordedEvent[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as RecordedEvent);
}

export function recordedEvents(path: string): TriggerEvent[] {
	return readRecorded(path)
		.map((r) => r.event)
		.filter(Boolean);
}

export function mrOf(event: TriggerEvent): MrEvent | null {
	return "event" in event ? event.event : null;
}
