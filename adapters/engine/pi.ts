import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EngineAdapter, EngineRun, EngineSpec, EngineTask, EngineUsage } from "../types.ts";
import { EngineError, inlineFindingSchema, preparePrompt, spawnEngine, validateResult } from "./run-engine.ts";

const PKG_ROOT = join(import.meta.dir, "..", "..");

function piNodeBin(): string {
	const local = join(homedir(), ".local", "share", "pi-node", "current", "bin");
	return existsSync(local) ? local : "";
}

interface PiEvent {
	type?: string;
	id?: string;
	message?: {
		role?: string;
		usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
		content?: { type?: string; name?: string; arguments?: unknown }[];
	};
	toolName?: string;
	arguments?: unknown;
}

/** Pi coding agent adapter (print mode with JSON events). */
export const piAdapter: EngineAdapter = {
	name: "pi",
	configPaths: ["AGENTS.md", "AGENTS.override.md", "CLAUDE.md", ".pi", ".agents"],

	async version(spec: EngineSpec): Promise<string> {
		const r = await spawnEngine({
			argv: [...spec.wrap, spec.bin, "--version"],
			env: { ...spec.env, PATH: spec.env.PATH ?? "/usr/bin:/bin", HOME: join(spec.runDir, "engine", "home") },
			stdin: "",
			timeoutMs: 15_000,
		});
		return r.stdout.trim().split("\n")[0] ?? "unknown";
	},

	async run(task: EngineTask, spec: EngineSpec): Promise<EngineRun> {
		const engineDir = join(spec.runDir, "engine");
		mkdirSync(join(engineDir, "session"), { recursive: true });
		mkdirSync(join(engineDir, "pi-agent"), { recursive: true });
		mkdirSync(join(engineDir, "home"), { recursive: true });
		mkdirSync(join(engineDir, "tmp"), { recursive: true });
		const schemaFile = join(task.worktree, ".pikawatch-schema.json");
		writeFileSync(schemaFile, JSON.stringify(inlineFindingSchema(task.schema)));
		const promptWithSubmit = `${task.prompt}\n\nCall the submit_result tool with the structured result when you are done.`;
		const prepared = preparePrompt(promptWithSubmit, promptWithSubmit, spec.runDir);
		const argv = [
			...spec.wrap,
			spec.bin,
			"-p",
			"--mode",
			"json",
			"--no-extensions",
			"-e",
			join(PKG_ROOT, "adapters", "engine", "pi-submit.ts"),
			"--no-mcp",
			"--approve",
			"--tools",
			task.write ? "read,grep,find,ls,bash,edit,write,submit_result" : "read,grep,find,ls,bash,submit_result",
			"--session-dir",
			join(engineDir, "session"),
			...(spec.model ? ["--model", spec.model] : []),
			...(spec.thinking ? ["--thinking", spec.thinking] : []),
			...(task.resume ? ["--fork", task.resume] : []),
			...spec.args,
		];
		const localBin = piNodeBin();
		const env: Record<string, string> = {
			...spec.env,
			PATH: [localBin, spec.env.PATH ?? "/usr/bin:/bin"].filter(Boolean).join(":"),
			HOME: join(engineDir, "home"),
			TMPDIR: join(engineDir, "tmp"),
			PI_CODING_AGENT_DIR: join(engineDir, "pi-agent"),
			PI_OFFLINE: "1",
		};
		let r: Awaited<ReturnType<typeof spawnEngine>>;
		try {
			r = await spawnEngine({ argv, env, stdin: prepared.prompt, timeoutMs: spec.timeoutMs, cwd: task.worktree });
		} finally {
			prepared.cleanup();
			rmSync(schemaFile, { force: true });
		}
		let result: unknown;
		let session: string | undefined;
		const usage: EngineUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
		let sawResult = false;
		for (const line of r.stdout.split("\n")) {
			if (!line.trim()) continue;
			let event: PiEvent;
			try {
				event = JSON.parse(line) as PiEvent;
			} catch {
				continue;
			}
			if (event.type === "session" && typeof event.id === "string") session = event.id;
			if (event.type !== "message_end" || !event.message) continue;
			const u = event.message.usage;
			if (u) {
				usage.input += u.input ?? 0;
				usage.output += u.output ?? 0;
				usage.cacheRead += u.cacheRead ?? 0;
				usage.cacheWrite += u.cacheWrite ?? 0;
				if (u.cost?.total) usage.costUsd = (usage.costUsd ?? 0) + u.cost.total;
			}
			for (const block of event.message.content ?? []) {
				if (block.type === "toolCall" && block.name === "submit_result") {
					result = block.arguments;
					sawResult = true;
				}
			}
		}
		if (!sawResult) {
			// Fall back to a plain JSON result on stdout (used by the fake CLI).
			try {
				result = JSON.parse(r.stdout);
				sawResult = true;
			} catch {
				// not plain JSON
			}
		}
		if (!sawResult) throw new EngineError(`pi produced no submit_result (exit ${r.code})`);
		validateResult(task.schema, result);
		return { result, session, usage, argv, ms: r.ms };
	},

	async exportHtml(session: string, out: string, spec: EngineSpec): Promise<void> {
		const r = await spawnEngine({
			argv: [...spec.wrap, spec.bin, "--export", session, out],
			env: { ...spec.env, PATH: spec.env.PATH ?? "/usr/bin:/bin" },
			stdin: "",
			timeoutMs: 30_000,
		});
		if (r.code !== 0 || !existsSync(out)) throw new EngineError(`pi --export failed: ${r.stderr.trim()}`);
	},
};

export function readSessionFile(path: string): string {
	return readFileSync(path, "utf8");
}
