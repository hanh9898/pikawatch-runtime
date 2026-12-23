import type { ForgeReader, ForgeWriter, MrEvent } from "../core/types.ts";

export interface GitSource {
	diff(ev: MrEvent): Promise<string>;
	commits(ev: MrEvent, limit: number): Promise<{ sha: string; message: string }[]>;
	headFile(ev: MrEvent, path: string): Promise<string | null>;
	defaultBranchFile(path: string): Promise<string | null>;
	isAncestor(older: string, newer: string): Promise<boolean>;
	diffBetween(older: string, newer: string): Promise<string>;
}

export interface EngineTask {
	prompt: string;
	schema: object;
	worktree: string;
	write: boolean;
	resume?: string;
}

export interface EngineSpec {
	bin: string;
	wrap: string[];
	env: Record<string, string>;
	runDir: string;
	timeoutMs: number;
	model?: string;
	thinking?: string;
	args: string[];
}

export interface EngineUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	costUsd?: number;
}

export interface EngineRun {
	result: unknown;
	session?: string;
	usage: EngineUsage;
	argv: string[];
	ms: number;
}

export interface EngineAdapter {
	name: string;
	configPaths: string[];
	version(spec: EngineSpec): Promise<string>;
	run(task: EngineTask, spec: EngineSpec): Promise<EngineRun>;
	exportHtml?(session: string, out: string, spec: EngineSpec): Promise<void>;
}

export type TriggerEvent =
	| { kind: "mr"; event: MrEvent; action: "opened" | "reopened" | "readyForReview" | "push"; actor: string }
	| {
			kind: "command";
			event: MrEvent;
			commentId: string;
			thread: string;
			author: string;
			text: string;
			path?: string;
			line?: number;
	  }
	| { kind: "issue"; repo: string; issue: number; actor: string }
	| { kind: "schedule"; task: "remind" | "health" };

export interface ForgeCapabilities {
	draft: boolean;
	suggestion: boolean;
	status: boolean;
	description: boolean;
	label: boolean;
	threadSummary: boolean;
	issue: boolean;
	push: boolean;
	approve: boolean;
	autoMerge: boolean;
}

export interface ForgeAdapter {
	name: string;
	reader: ForgeReader;
	writer: ForgeWriter;
	capabilities: ForgeCapabilities;
	login(): Promise<string>;
	gitSource?: GitSource;
}
