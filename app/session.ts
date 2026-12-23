import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { redact } from "./redact.ts";

export interface SessionRecord {
	id: string;
	engine: string;
	file: string;
}

/** Copies an engine session file next to the log, redacting secrets. */
export function keepSession(source: string, destination: string, secrets: string[]): SessionRecord | null {
	if (!existsSync(source)) return null;
	mkdirSync(dirname(destination), { recursive: true });
	const text = readFileSync(source, "utf8");
	writeFileSync(destination, redact(text, secrets));
	return { id: source, engine: "unknown", file: destination };
}

/** Loads the last session id recorded for a thread, used by ask to resume. */
export function lastSessionFor(logDir: string, key: string): string | null {
	const file = join(logDir, "sessions.json");
	if (!existsSync(file)) return null;
	try {
		const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
		return data[key] ?? null;
	} catch {
		return null;
	}
}

export function rememberSession(logDir: string, key: string, session: string): void {
	mkdirSync(logDir, { recursive: true });
	const file = join(logDir, "sessions.json");
	let data: Record<string, string> = {};
	if (existsSync(file)) {
		try {
			data = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
		} catch {
			data = {};
		}
	}
	data[key] = session;
	writeFileSync(file, JSON.stringify(data, null, 1));
}

export function copySession(source: string, destination: string): void {
	mkdirSync(dirname(destination), { recursive: true });
	copyFileSync(source, destination);
}
