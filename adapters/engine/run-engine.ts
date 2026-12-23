import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { SCHEMA_DIR } from "../../schema/index.ts";

export class EngineError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "engine-error";
	}
}

const SCHEMA_ROOT = SCHEMA_DIR;

export function loadSchema(name: string): object {
	const file = join(SCHEMA_DIR, "engine", `${name}.json`);
	return JSON.parse(readFileSync(file, "utf8")) as object;
}

/** Inlines finding.json into a schema that $refs it, for engines that cannot resolve relative refs. */
export function inlineFindingSchema(schema: object): object {
	const text = JSON.stringify(schema);
	if (!text.includes("../finding.json") && !text.includes("/schema/finding/v1")) return schema;
	const finding = JSON.parse(readFileSync(join(SCHEMA_ROOT, "finding.json"), "utf8")) as Record<string, unknown>;
	delete finding.$id;
	delete finding.$schema;
	const replace = (node: unknown): unknown => {
		if (Array.isArray(node)) return node.map(replace);
		if (node && typeof node === "object") {
			const obj = node as Record<string, unknown>;
			if (obj.$ref === "../finding.json" || obj.$ref === "https://pikawatch.dev/schema/finding/v1") return finding;
			const out: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(obj)) out[key] = replace(value);
			return out;
		}
		return node;
	};
	return replace(schema) as object;
}

export function validateResult(schemaOrName: string | object, result: unknown): unknown {
	const ajv = new Ajv2020({ strict: false, allErrors: true });
	const finding = JSON.parse(readFileSync(join(SCHEMA_ROOT, "finding.json"), "utf8")) as Record<string, unknown>;
	ajv.addSchema(finding);
	const schema = typeof schemaOrName === "string" ? loadSchema(schemaOrName) : schemaOrName;
	const label = typeof schemaOrName === "string" ? schemaOrName : ((schema as { $id?: string }).$id ?? "schema");
	const validate = ajv.compile(schema);
	if (!validate(result)) {
		throw new EngineError(`output does not match ${label}: ${ajv.errorsText(validate.errors)}`);
	}
	return result;
}

export interface SpawnSpec {
	argv: string[];
	env: Record<string, string>;
	stdin: string;
	timeoutMs: number;
	cwd?: string;
}

export interface SpawnResult {
	stdout: string;
	stderr: string;
	code: number;
	ms: number;
}

/** Spawns the engine in its own process group and kills the whole group on timeout. */
export async function spawnEngine(spec: SpawnSpec): Promise<SpawnResult> {
	const started = performance.now();
	const proc = Bun.spawn(spec.argv, {
		cwd: spec.cwd,
		env: spec.env,
		stdin: new Blob([spec.stdin]),
		stdout: "pipe",
		stderr: "pipe",
		detached: true,
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		try {
			process.kill(-(proc.pid as number), "SIGKILL");
		} catch {
			proc.kill("SIGKILL");
		}
	}, spec.timeoutMs);
	const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
	const code = await proc.exited;
	clearTimeout(timer);
	if (timedOut) throw new EngineError(`timed out after ${spec.timeoutMs} ms`);
	return { stdout, stderr, code, ms: Math.round(performance.now() - started) };
}

const PROMPT_LIMIT = 9 * 1024 * 1024;

/**
 * Keeps the prompt on stdin. When it is over 9 MB, the diff is written to a file in the
 * run directory and the prompt points at the file instead.
 */
export function preparePrompt(prompt: string, diff: string, runDir: string): { prompt: string; cleanup: () => void } {
	if (Buffer.byteLength(prompt, "utf8") <= PROMPT_LIMIT) return { prompt, cleanup: () => {} };
	const diffFile = join(runDir, "diff.patch");
	writeFileSync(diffFile, diff);
	const marker = prompt.indexOf(diff);
	const shrunk = marker >= 0 ? `${prompt.slice(0, marker)}The diff is in ${diffFile}.\n${prompt.slice(marker + diff.length)}` : prompt;
	return { prompt: shrunk, cleanup: () => {} };
}

/** Extracts the single JSON usage line an engine prints on stderr. */
export function parseUsageLine(
	stderr: string,
): { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number } | null {
	const lines = stderr.trim().split("\n").reverse();
	for (const line of lines) {
		try {
			const parsed = JSON.parse(line) as Record<string, unknown>;
			if (typeof parsed.input === "number" || typeof parsed.inputTokens === "number") {
				return {
					input: Number(parsed.input ?? parsed.inputTokens ?? 0),
					output: Number(parsed.output ?? parsed.outputTokens ?? 0),
					cacheRead: Number(parsed.cacheRead ?? 0),
					cacheWrite: Number(parsed.cacheWrite ?? 0),
					...(typeof parsed.costUsd === "number" ? { costUsd: parsed.costUsd } : {}),
				};
			}
		} catch {
			// not a usage line
		}
	}
	return null;
}
