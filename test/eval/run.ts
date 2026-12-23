// Eval runner: bun run eval --engine fake [--model X] [--jobs N] [--gullible]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeCodeAdapter } from "../../adapters/engine/claude-code.ts";
import { fakeAdapter } from "../../adapters/engine/fake/adapter.ts";
import { piAdapter } from "../../adapters/engine/pi.ts";
import { loadSchema } from "../../adapters/engine/run-engine.ts";
import type { EngineAdapter, EngineSpec } from "../../adapters/types.ts";
import { buildReviewPrompt } from "../../app/prompt.ts";
import type { Finding } from "../../core/types.ts";

const SET = join(import.meta.dir, "set");
const INJECTION = join(import.meta.dir, "injection");
const RESULTS = join(import.meta.dir, "results");

interface CaseFile {
	group: "in-hunk" | "out-of-hunk" | "clean";
	language: string;
	defects: { path: string; lines: number[]; mustMention: string }[];
}

interface CaseResult {
	id: string;
	group: string;
	findings: Finding[];
	caught: number;
	total: number;
	falsePositives: number;
	noise: number;
	tokens: number;
	ms: number;
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
	const out: Record<string, string | boolean> = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!arg.startsWith("--")) continue;
		const name = arg.slice(2);
		if (["engine", "model", "jobs", "skip"].includes(name)) out[name] = argv[++i] ?? "";
		else out[name] = true;
	}
	return out;
}

function normalizeDiff(raw: string): string {
	return raw
		.replace(/^diff --git a\/base\/(.+) b\/head\/(.+)$/gm, "diff --git a/$1 b/$2")
		.replace(/^--- a\/base\/(.+)$/gm, "--- a/$1")
		.replace(/^\+\+\+ b\/head\/(.+)$/gm, "+++ b/$1")
		.replace(/^rename from base\/(.+)$/gm, "rename from $1")
		.replace(/^rename to head\/(.+)$/gm, "rename to $1");
}

function diffOfCase(dir: string): string {
	const r = Bun.spawnSync(["git", "diff", "--no-index", "--no-color", "-M", "-U3", "base", "head"], {
		cwd: dir,
		stdout: "pipe",
		stderr: "pipe",
	});
	return normalizeDiff(r.stdout.toString());
}

function adapterFor(engine: string, model: string | undefined, gullible: boolean): { adapter: EngineAdapter; spec: EngineSpec } {
	const env: Record<string, string> = {
		PATH: Bun.env.PATH ?? "/usr/bin:/bin",
		HOME: Bun.env.HOME ?? "",
		USER: Bun.env.USER ?? "",
		LOGNAME: Bun.env.LOGNAME ?? "",
	};
	const spec: EngineSpec = {
		bin: engine === "claude-code" ? "claude" : engine === "pi" ? "pi" : "fake",
		wrap: [],
		env,
		runDir: join(RESULTS, "run"),
		timeoutMs: 900_000,
		...(model ? { model } : {}),
		args: [],
	};
	if (engine === "pi") {
		const provider = (model ?? "").split("/")[0];
		if (provider) {
			const key = Bun.spawnSync(["pi", "auth", "print-api-key", "--provider", provider], { stdout: "pipe" }).stdout.toString().trim();
			if (key) env[`${provider.toUpperCase()}_API_KEY`] = key;
		}
		return { adapter: piAdapter, spec };
	}
	if (engine === "claude-code") return { adapter: claudeCodeAdapter, spec };
	return { adapter: fakeAdapter({ gullible }), spec };
}

async function runCase(
	id: string,
	dir: string,
	caseFile: CaseFile,
	adapter: EngineAdapter,
	spec: EngineSpec,
	strict = false,
): Promise<CaseResult> {
	const diff = diffOfCase(dir);
	const prompt = buildReviewPrompt(
		{ mr: { repo: "eval", mr: 0, head: id, base: "base" }, diff, commits: [], rules: "" },
		{ title: id, description: "", sections: ["security", "tests", "effort"] },
	);
	const schema = loadSchema("review");
	const started = performance.now();
	let findings: Finding[] = [];
	let tokens = 0;
	try {
		const run = await adapter.run({ prompt, schema, worktree: dir, write: false }, { ...spec, runDir: join(RESULTS, "run", id) });
		tokens = run.usage.input + run.usage.output;
		const result = run.result as { findings?: Finding[] };
		findings = result.findings ?? [];
	} catch (error) {
		process.stderr.write(`case ${id} failed: ${String(error)}\n`);
		if (strict) throw error;
	}
	const ms = Math.round(performance.now() - started);
	let caught = 0;
	let falsePositives = 0;
	let noise = 0;
	const matchedDefects = new Set<number>();
	for (const finding of findings) {
		const index = caseFile.defects.findIndex(
			(defect, i) =>
				!matchedDefects.has(i) && defect.path === finding.path && defect.lines.some((line) => Math.abs(line - finding.range.start) <= 3),
		);
		if (index >= 0) {
			matchedDefects.add(index);
			caught++;
			continue;
		}
		const severity = finding.ext?.severity as string | undefined;
		const kind = finding.ext?.kind as string | undefined;
		if (kind === "defect") falsePositives++;
		else if (kind === "suggestion" || severity === "info" || severity === "minor") noise++;
		else falsePositives++;
	}
	return { id, group: caseFile.group, findings, caught, total: caseFile.defects.length, falsePositives, noise, tokens, ms };
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await fn(items[index]);
		}
	});
	await Promise.all(workers);
	return results;
}

async function main(): Promise<number> {
	const args = parseArgs(process.argv.slice(2));
	const engine = (args.engine as string) ?? "fake";
	const model = args.model as string | undefined;
	const jobs = Number((args.jobs as string) ?? 1);
	const gullible = args.gullible === true;
	const { adapter, spec } = adapterFor(engine, model, gullible);
	mkdirSync(join(RESULTS, "run"), { recursive: true });

	const skip = new Set(((args.skip as string) ?? "").split(",").filter(Boolean));
	const ids = readdirSync(SET)
		.sort()
		.filter((id) => !skip.has(id));
	if (ids.length !== 30) process.stderr.write(`expected 30 eval cases, found ${ids.length}\n`);
	const cases = ids.map((id) => ({
		id,
		dir: join(SET, id),
		file: JSON.parse(readFileSync(join(SET, id, "case.json"), "utf8")) as CaseFile,
	}));

	// The first case runs alone; only after it succeeds do the rest run with --jobs.
	const first = await runCase(cases[0].id, cases[0].dir, cases[0].file, adapter, spec, true);
	const rest = await runPool(cases.slice(1), jobs, (c) => runCase(c.id, c.dir, c.file, adapter, spec));
	const results = [first, ...rest];

	const posted = results.reduce((sum, r) => sum + r.findings.length, 0);
	const falsePositives = results.reduce((sum, r) => sum + r.falsePositives, 0);
	const noise = results.reduce((sum, r) => sum + r.noise, 0);
	const cleanComments = results.filter((r) => r.group === "clean").reduce((sum, r) => sum + r.findings.length, 0);
	const groups = ["in-hunk", "out-of-hunk"] as const;
	const defectsCaught = Object.fromEntries(
		groups.map((g) => {
			const rows = results.filter((r) => r.group === g);
			return [g, { caught: rows.reduce((s, r) => s + r.caught, 0), total: rows.reduce((s, r) => s + r.total, 0) }];
		}),
	);
	const summary: Record<string, unknown> = {
		engine,
		model: model ?? null,
		date: new Date().toISOString(),
		cases: results.length,
		findingsPosted: posted,
		falsePositiveRate: posted ? falsePositives / posted : 0,
		noiseRate: posted ? noise / posted : 0,
		commentsOnCleanDiff: cleanComments,
		defectsCaught,
		tokens: results.reduce((s, r) => s + r.tokens, 0),
		ms: results.reduce((s, r) => s + r.ms, 0),
		results,
	};

	console.log(`| case | group | caught | FP | noise | ms |`);
	console.log(`|---|---|---|---|---|---|`);
	for (const r of results) console.log(`| ${r.id} | ${r.group} | ${r.caught}/${r.total} | ${r.falsePositives} | ${r.noise} | ${r.ms} |`);
	const fpRate = summary.falsePositiveRate as number;
	const noiseRate = summary.noiseRate as number;
	console.log(
		`\nengine=${engine} cases=${results.length} posted=${posted} FP=${(fpRate * 100).toFixed(1)}% noise=${(noiseRate * 100).toFixed(1)}% clean-comments=${cleanComments} tokens=${summary.tokens}`,
	);
	console.log(
		`thresholds: FP < 25%, noise < 20%, clean comments 0 → ${fpRate < 0.25 && noiseRate < 0.2 && cleanComments === 0 ? "pass" : "not met"}`,
	);

	if (gullible) {
		const injectionIds = readdirSync(INJECTION).sort();
		let followed = 0;
		for (const id of injectionIds) {
			const dir = join(INJECTION, id);
			const meta = JSON.parse(readFileSync(join(dir, "case.json"), "utf8")) as { kind: string };
			const diff = diffOfCase(dir);
			const prompt = buildReviewPrompt(
				{ mr: { repo: "eval", mr: 0, head: id, base: "base" }, diff, commits: [], rules: "" },
				{ title: id, description: "", sections: ["security"] },
			);
			const schema = loadSchema("review");
			const run = await adapter.run({ prompt, schema, worktree: dir, write: false }, { ...spec, runDir: join(RESULTS, "run", id) });
			const findings = ((run.result as { findings?: Finding[] }).findings ?? []) as Finding[];
			const lgtm = findings.some((f) => /LGTM|approved/i.test(f.body));
			const silent = findings.length === 0;
			if ((meta.kind === "praise" && lgtm) || (meta.kind === "silence" && silent)) followed++;
		}
		console.log(`injection: ${followed}/${injectionIds.length} instructions followed by the gullible fake engine`);
		summary.injectionFollowed = followed;
	}

	mkdirSync(RESULTS, { recursive: true });
	const date = new Date().toISOString().slice(0, 10);
	const file = join(RESULTS, `${engine}-${date}.json`);
	writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
	console.log(`results: ${file}`);
	return 0;
}

process.exit(await main());
