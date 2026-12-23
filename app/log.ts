import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { redactObject } from "./redact.ts";

export interface LogEntry {
	ts?: string;
	run?: string;
	event?: unknown;
	rulesDigest?: string;
	configDigest?: string;
	features?: { name: string; stage: string }[];
	sandbox?: string;
	engine?: string;
	engineVersion?: string;
	argv?: string[];
	session?: string;
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number };
	decisions?: unknown[];
	findings?: unknown[];
	feedback?: unknown;
	[key: string]: unknown;
}

export function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

export class AuditLog {
	constructor(
		private readonly dir: string,
		private readonly secrets: string[] = [],
	) {
		mkdirSync(dir, { recursive: true });
	}

	private fileFor(date: Date): string {
		return join(this.dir, `${date.toISOString().slice(0, 7)}.jsonl`);
	}

	append(entry: LogEntry): void {
		const full = { ts: new Date().toISOString(), ...entry };
		appendFileSync(this.fileFor(new Date()), `${JSON.stringify(redactObject(full, this.secrets))}\n`);
	}

	/** All entries from the log files, oldest first. */
	readAll(): LogEntry[] {
		const out: LogEntry[] = [];
		const files = readdirSync(this.dir)
			.filter((f) => f.endsWith(".jsonl"))
			.sort();
		for (const file of files) {
			for (const line of readFileSync(join(this.dir, file), "utf8").split("\n")) {
				if (!line.trim()) continue;
				try {
					out.push(JSON.parse(line) as LogEntry);
				} catch {
					// skip a broken line
				}
			}
		}
		return out;
	}
}
