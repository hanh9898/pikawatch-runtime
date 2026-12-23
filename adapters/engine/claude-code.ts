import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EngineAdapter, EngineRun, EngineSpec, EngineTask } from "../types.ts";
import { EngineError, inlineFindingSchema, preparePrompt, spawnEngine, validateResult } from "./run-engine.ts";

const THINKING_MAP: Record<string, string> = { off: "low", minimal: "low", low: "low", medium: "medium", high: "high" };

/** Claude Code rejects the draft dialect key, so pass plain JSON Schema. */
function claudeSchema(schema: object): object {
	const inlined = inlineFindingSchema(schema) as Record<string, unknown>;
	delete inlined.$schema;
	delete inlined.$id;
	return inlined;
}

interface ClaudeOutput {
	is_error?: boolean;
	result?: string;
	structured_output?: unknown;
	session_id?: string;
	usage?: {
		input_tokens?: number;
		output_tokens?: number;
		cache_read_input_tokens?: number;
		cache_creation_input_tokens?: number;
	};
	total_cost_usd?: number;
}

/** Claude Code headless adapter. Reads `structured_output` from the JSON result. */
export const claudeCodeAdapter: EngineAdapter = {
	name: "claude-code",
	configPaths: [".claude", ".mcp.json", ".claude.json", ".gitmodules", ".ripgreprc", "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".husky"],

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
		mkdirSync(join(engineDir, "claude"), { recursive: true });
		mkdirSync(join(engineDir, "home"), { recursive: true });
		mkdirSync(join(engineDir, "tmp"), { recursive: true });
		const sessionId = crypto.randomUUID();
		const schemaFile = join(engineDir, "schema.json");
		Bun.write(schemaFile, JSON.stringify(task.schema));
		const prepared = preparePrompt(task.prompt, task.prompt, spec.runDir);
		const tools = task.write ? "Read,Grep,Glob,Bash,Edit,Write" : "Read,Grep,Glob,Bash";
		const argv = [
			...spec.wrap,
			spec.bin,
			"-p",
			"--output-format",
			"json",
			"--json-schema",
			JSON.stringify(claudeSchema(task.schema)),
			"--setting-sources",
			"project",
			"--strict-mcp-config",
			"--permission-mode",
			"dontAsk",
			"--tools",
			tools,
			"--allowedTools",
			tools,
			"--max-turns",
			"80",
			"--session-id",
			sessionId,
			...(spec.model ? ["--model", spec.model] : []),
			...(spec.thinking ? ["--effort", THINKING_MAP[spec.thinking] ?? spec.thinking] : []),
			...(task.resume ? ["--resume", task.resume, "--fork-session"] : []),
			...spec.args,
		];
		const sharedLogin = !spec.env.ANTHROPIC_API_KEY;
		const env: Record<string, string> = {
			...spec.env,
			PATH: spec.env.PATH ?? "/usr/bin:/bin",
			TMPDIR: join(engineDir, "tmp"),
			CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
			ENABLE_CLAUDEAI_MCP_SERVERS: "false",
			...(sharedLogin
				? { HOME: spec.env.HOME ?? homedir() }
				: { HOME: join(engineDir, "home"), CLAUDE_CONFIG_DIR: join(engineDir, "claude") }),
		};
		const r = await spawnEngine({ argv, env, stdin: prepared.prompt, timeoutMs: spec.timeoutMs, cwd: task.worktree });
		prepared.cleanup();
		let output: ClaudeOutput;
		try {
			output = JSON.parse(r.stdout) as ClaudeOutput;
		} catch {
			throw new EngineError(`claude-code returned no JSON result (exit ${r.code}): ${r.stderr.slice(0, 300)}`);
		}
		if (output.is_error === true || output.structured_output === undefined) {
			throw new EngineError(
				`claude-code failed: is_error=${output.is_error ?? false}: ${(output.result ?? "").slice(0, 300)} ${r.stderr.slice(0, 200)}`,
			);
		}
		validateResult(task.schema, output.structured_output);
		return {
			result: output.structured_output,
			session: output.session_id ?? sessionId,
			usage: {
				input: output.usage?.input_tokens ?? 0,
				output: output.usage?.output_tokens ?? 0,
				cacheRead: output.usage?.cache_read_input_tokens ?? 0,
				cacheWrite: output.usage?.cache_creation_input_tokens ?? 0,
				...(output.total_cost_usd !== undefined ? { costUsd: output.total_cost_usd } : {}),
			},
			argv,
			ms: r.ms,
		};
	},
};
