#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
import { claudeCodeAdapter } from "../adapters/engine/claude-code.ts";
import { fakeAdapter } from "../adapters/engine/fake/adapter.ts";
import { piAdapter } from "../adapters/engine/pi.ts";
import { runGit } from "../adapters/forge/git.ts";
import { GitHubForge } from "../adapters/forge/github.ts";
import { GitLabForge } from "../adapters/forge/gitlab.ts";
import { LocalGitForge } from "../adapters/forge/local-git.ts";
import { ciTrigger, parseTarget } from "../adapters/trigger/index.ts";
import type { EngineAdapter, EngineSpec, ForgeAdapter, TriggerEvent } from "../adapters/types.ts";
import type { Finding, ForgeReader, ForgeWriter, MrEvent } from "../core/types.ts";
import {
	type AuthFile,
	ConfigError,
	type LoadedConfig,
	loadAuth,
	loadOperatorConfig,
	mergeLayers,
	type RunMode,
	stateDir,
} from "./config.ts";
import { doctorReport, formatDoctor } from "./doctor.ts";
import { installExtension } from "./extensions.ts";
import { runInit } from "./init.ts";
import { AuditLog } from "./log.ts";
import { replayFile } from "./replay.ts";
import { mineRules, rulesPatch } from "./rules.ts";
import { runReview } from "./run.ts";
import { sarifLog } from "./sarif.ts";
import { runScheduledTask } from "./schedules.ts";
import { runWatch } from "./watch.ts";
import { startWebhookServer } from "./webhook-server.ts";

export const HELP = `pikawatch — merge request review runtime

Usage:
  pikawatch <command> [options]

Commands:
  review [link|owner/repo#n|group/project!n]   Review a merge request, or a local diff
  watch                                        Poll assigned merge requests
  webhook                                      Run the webhook server
  ci                                           Run from CI environment variables
  init [--dry-run] [--ci]                      Write operator config with default switches
  doctor                                       Report engine, sandbox, token and feedback health
  config                                       Print the effective config and its sources
  replay <file>                                Replay a recorded run and compare writes
  schedule --task <remind|health>              Run a scheduled task (used by CI schedules)
  rules mine --since <date>                    Mine rules from past reviews (operator)
  ext install <package>[@<version>]            Install an extension package (operator)

review options:
  --diff <file|->          Review a diff file instead of a merge request; no forge writes
  --worktree               Review the uncommitted changes of the current worktree
  --format text|json|codequality
  --rules <file>           Use a local rules file (operator trust level only)
  --dry-run                Do not write to the forge
  --engine <name>          pi | claude-code | fake
  --record <file>          Append the trigger event to a replay recording

watch options:
  --interval <seconds>
webhook options:
  --host <host> --port <port>
`;

interface ParsedArgs {
	positionals: string[];
	flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
	const positionals: string[] = [];
	const flags: Record<string, string | boolean> = {};
	const valueFlags = new Set(["diff", "format", "rules", "engine", "record", "interval", "host", "port", "task", "since"]);
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith("--")) {
			const name = arg.slice(2);
			if (valueFlags.has(name)) {
				flags[name] = argv[++i] ?? "";
			} else {
				flags[name] = true;
			}
		} else {
			positionals.push(arg);
		}
	}
	return { positionals, flags };
}

function gitDefaultBranchFile(cwd: string) {
	return async (_repo: string, path: string): Promise<string | null> => {
		for (const ref of ["origin/HEAD", "origin/main"]) {
			const r = await runGit(["show", `${ref}:${path}`], { cwd });
			if (r.code === 0) return r.stdout;
		}
		return null;
	};
}

/** A forge that reads one diff and never writes. Used by --diff and --worktree. */
function diffForge(diff: string, cwd: string, title: string): ForgeAdapter {
	const reader: ForgeReader = {
		headOf: async () => "local",
		diff: async () => diff,
		defaultBranchFile: gitDefaultBranchFile(cwd),
		ownComments: async () => [],
		mergeRequest: async (ev) => ({
			title,
			description: "",
			url: `local:${cwd}`,
			author: "local",
			authorIsBot: false,
			draft: false,
			labels: [],
			assignees: [],
			reviewers: [],
			sourceBranch: "HEAD",
			targetBranch: "origin/HEAD",
			isFork: false,
			updatedAt: new Date().toISOString(),
			...ev,
		}),
		comments: async () => [],
		checks: async () => [],
		isProtected: async () => false,
		ciLog: async () => null,
		ciArtifacts: async () => ({}),
		linkedIssues: async () => [],
		feedback: async () => [],
		assignedMrs: async () => [],
		openMrs: async () => [],
		newIssues: async () => [],
		orgSettings: async () => ({ settings: null, rules: null }),
		canPush: async () => true,
		authorCanPush: async () => true,
	};
	const denied = (verb: string): never => {
		throw new Error(`no forge writer in local diff mode (${verb})`);
	};
	const writer: ForgeWriter = {
		comment: async () => denied("comment"),
		resolve: async () => denied("resolve"),
		status: async () => denied("status"),
		description: async () => denied("description"),
		label: async () => denied("label"),
		push: async () => denied("push"),
		approve: async () => denied("approve"),
		merge: async () => denied("merge"),
	};
	return {
		name: "diff",
		reader,
		writer,
		capabilities: {
			draft: false,
			suggestion: false,
			status: false,
			description: false,
			label: false,
			threadSummary: false,
			issue: false,
			push: false,
			approve: false,
			autoMerge: false,
		},
		login: async () => "local",
	};
}

function engineFor(
	name: string,
	cfg: LoadedConfig,
	auth: AuthFile,
	env: Record<string, string | undefined>,
): { adapter: EngineAdapter; spec: EngineSpec; bin: string } {
	const model = (cfg.values["engine.model"] as string | null) ?? undefined;
	const thinking = (cfg.values["engine.thinking"] as string | null) ?? undefined;
	const timeoutMs = Number(cfg.values["engine.timeout"] ?? 900) * 1000;
	const args = (cfg.values["engine.args"] as string[]) ?? [];
	const passEnv = (cfg.values["engine.passEnv"] as string[]) ?? [];
	const envOut: Record<string, string> = {
		PATH: env.PATH ?? "/usr/bin:/bin",
		...(env.HOME ? { HOME: env.HOME } : {}),
		...(env.USER ? { USER: env.USER } : {}),
		...(env.LOGNAME ? { LOGNAME: env.LOGNAME } : {}),
	};
	for (const key of passEnv) if (env[key]) envOut[key] = env[key] as string;
	const credential = auth.engines?.[name];
	if (credential?.type === "env") Object.assign(envOut, credential.env ?? {});
	const base = {
		bin: name === "claude-code" ? "claude" : name,
		wrap: [],
		env: envOut,
		runDir: stateDir(),
		timeoutMs,
		model,
		thinking,
		args,
	};
	if (name === "fake") return { adapter: fakeAdapter(), spec: { ...base, bin: "fake" }, bin: "fake" };
	if (name === "claude-code") return { adapter: claudeCodeAdapter, spec: base, bin: base.bin };
	return { adapter: piAdapter, spec: base, bin: base.bin };
}

async function projectSettings(reader: ForgeReader, ev: MrEvent): Promise<Record<string, unknown>> {
	const text = await reader.defaultBranchFile(ev.repo, ".pikawatch/settings.json");
	if (!text) return {};
	try {
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new ConfigError("cannot parse .pikawatch/settings.json on the default branch");
	}
}

function formatFindings(findings: Finding[], format: string): string {
	if (format === "json") return `${JSON.stringify(findings, null, 2)}\n`;
	if (format === "sarif") return `${JSON.stringify(sarifLog(findings), null, 2)}\n`;
	if (format === "codequality") {
		const rows = findings.map((f) => ({
			description: f.body,
			check_name: (f.ext?.rule as string | undefined) ?? "pikawatch",
			fingerprint: `${f.path}:${f.range.start}:${f.body.length}`,
			severity: f.ext?.severity ?? "major",
			location: { path: f.path, lines: { begin: f.range.start } },
		}));
		return `${JSON.stringify(rows, null, 2)}\n`;
	}
	return findings
		.map((f) => `${f.path}:${f.range.start}-${f.range.end} [${f.scope}] ${f.body}\n  evidence: ${f.evidence.split("\n")[0]}`)
		.join("\n");
}

async function cmdReview(args: ParsedArgs, env: Record<string, string | undefined>): Promise<number> {
	const cwd = process.cwd();
	const operator = loadOperatorConfig(env);
	const auth = loadAuth(env);
	const mode: RunMode = "local";
	let forge: ForgeAdapter;
	let trigger: TriggerEvent;
	let diffOverride: string | undefined;
	let worktreeOverride: string | undefined;

	if (args.flags.diff) {
		const source = args.flags.diff as string;
		const diff = source === "-" ? await new Response(Bun.stdin.stream()).text() : readFileSync(source, "utf8");
		diffOverride = diff;
		forge = diffForge(diff, cwd, `diff ${source}`);
		trigger = { kind: "mr", event: { repo: "local", mr: 0, head: "local", base: "origin/HEAD" }, action: "push", actor: "local" };
	} else if (args.flags.worktree) {
		const diff = (await runGit(["diff", "HEAD", "--no-color"], { cwd })).stdout;
		diffOverride = diff;
		worktreeOverride = cwd;
		forge = diffForge(diff, cwd, "worktree");
		trigger = { kind: "mr", event: { repo: "local", mr: 0, head: "worktree", base: "HEAD" }, action: "push", actor: "local" };
	} else {
		const target = args.positionals.length ? parseTarget(args.positionals[0]) : null;
		if (!target) throw new ConfigError("give a merge request link, owner/repo#n, group/project!n, --diff or --worktree");
		const draft = false;
		forge = forgeAdapterFor(target, auth, draft);
		trigger = { kind: "mr", event: { repo: target.repo, mr: target.mr, head: "", base: "" }, action: "push", actor: "operator" };
		const head = await forge.reader.headOf(trigger.event);
		const mr = await forge.reader.mergeRequest(trigger.event);
		trigger = { ...trigger, event: { ...trigger.event, head } };
		void mr;
	}

	const ev = "event" in trigger ? trigger.event : { repo: "local", mr: 0, head: "local", base: "local" };
	const project = args.flags.diff || args.flags.worktree ? {} : await projectSettings(forge.reader, ev);
	const config = mergeLayers([operator, { name: "project", source: ".pikawatch/settings.json", values: project }]);
	const engineName = (args.flags.engine as string | undefined) ?? (config.values["engine.name"] as string) ?? "pi";
	const { adapter, spec } = engineFor(engineName, config, auth, env);
	const secrets = collectSecrets(auth);
	const log = (line: string) => process.stderr.write(`${line}\n`);
	const output = await runReview({
		mode,
		trigger,
		config,
		auth,
		forge,
		engineAdapter: adapter,
		engineSpec: spec,
		engineBin: spec.bin,
		workdir: cwd,
		diffOverride,
		worktreeOverride,
		dryRun: args.flags["dry-run"] === true,
		rulesFile: args.flags.rules as string | undefined,
		format: (args.flags.format as "text" | "json" | "codequality") ?? "text",
		log,
		secrets,
	});
	if (args.flags.record) {
		appendFileSync(args.flags.record as string, `${JSON.stringify({ event: trigger, reads: {}, writes: [] })}\n`);
	}
	const format = (args.flags.format as string) ?? "text";
	if (format === "text") {
		if (output.summary) process.stdout.write(`${output.summary}\n`);
		const rendered = formatFindings(output.findings, "text");
		if (rendered) process.stdout.write(`${rendered}\n`);
	} else {
		process.stdout.write(formatFindings(output.findings, format));
	}
	return output.code;
}

function forgeAdapterFor(
	target: { forge: "github" | "gitlab"; repo: string; mr: number; host?: string },
	auth: AuthFile,
	draft: boolean,
): ForgeAdapter {
	if (target.forge === "github") {
		const token = auth.forges?.github?.token ?? auth.forges?.["github.com"]?.token;
		if (!token) throw new ConfigError("no GitHub token in auth.json");
		const forge = new GitHubForge({ token, draft });
		return { name: "github", reader: forge.reader(), writer: forge.writer(), capabilities: forge.capabilities, login: () => forge.login() };
	}
	const host = target.host ?? "gitlab.com";
	const token = auth.forges?.[host]?.token;
	if (!token) throw new ConfigError(`no GitLab token for ${host} in auth.json`);
	const forge = new GitLabForge({ token, host, draft });
	return { name: "gitlab", reader: forge.reader(), writer: forge.writer(), capabilities: forge.capabilities, login: () => forge.login() };
}

function collectSecrets(auth: AuthFile): string[] {
	const out: string[] = [];
	for (const forge of Object.values(auth.forges ?? {})) if (forge.token) out.push(forge.token);
	for (const engine of Object.values(auth.engines ?? {})) for (const v of Object.values(engine.env ?? {})) out.push(v);
	if (auth.tickets?.backlog?.apiKey) out.push(auth.tickets.backlog.apiKey);
	if (auth.webhook?.secret) out.push(auth.webhook.secret);
	return out;
}

async function cmdConfig(args: ParsedArgs, env: Record<string, string | undefined>): Promise<number> {
	const operator = loadOperatorConfig(env);
	const config = mergeLayers([operator]);
	const asJson = args.flags.json === true;
	for (const line of config.log) process.stderr.write(`${line}\n`);
	if (asJson) {
		process.stdout.write(`${JSON.stringify({ values: config.values, sources: config.sources }, null, 2)}\n`);
		return 0;
	}
	for (const [key, value] of Object.entries(config.values)) {
		const source = config.sources[key];
		const display = source === "default" ? JSON.stringify(value) : `${JSON.stringify(value)} (${source})`;
		process.stdout.write(`${key} = ${display}\n`);
	}
	return 0;
}

async function cmdDoctor(args: ParsedArgs, env: Record<string, string | undefined>): Promise<number> {
	void args;
	const operator = loadOperatorConfig(env);
	const auth = loadAuth(env);
	const config = mergeLayers([operator]);
	const engineName = (config.values["engine.name"] as string) ?? "pi";
	const { adapter, spec } = engineFor(engineName, config, auth, env);
	let version = "unknown";
	try {
		version = await adapter.version(spec);
	} catch {
		version = "not installed";
	}
	const report = doctorReport({
		config,
		engine: engineName,
		engineVersion: version,
		sandbox: process.platform === "darwin" ? "isolated (sandbox-exec)" : "check bubblewrap",
	});
	process.stdout.write(`${formatDoctor(report)}\n`);
	return 0;
}

async function cmdReplay(args: ParsedArgs, env: Record<string, string | undefined>): Promise<number> {
	const file = args.positionals[0];
	if (!file) throw new ConfigError("replay needs a recording file");
	const operator = loadOperatorConfig(env);
	const config = mergeLayers([operator]);
	const auth = loadAuth(env);
	const result = await replayFile(file, async () => {
		const { adapter, spec } = engineFor((config.values["engine.name"] as string) ?? "fake", config, auth, env);
		void adapter;
		void spec;
		return { reads: {}, writes: [] };
	});
	for (const difference of result.differences) process.stderr.write(`${difference}\n`);
	process.stdout.write(`replayed ${result.events} event(s): ${result.ok ? "ok" : "writes differ"}\n`);
	return result.ok ? 0 : 1;
}

async function cmdWebhook(args: ParsedArgs, env: Record<string, string | undefined>): Promise<number> {
	const operator = loadOperatorConfig(env);
	const auth = loadAuth(env);
	const config = mergeLayers([operator]);
	const secret = auth.webhook?.secret;
	if (!secret) throw new ConfigError("webhook.secret is missing from auth.json; refusing to start");
	const server = startWebhookServer({
		host: (args.flags.host as string) ?? (config.values["webhook.host"] as string) ?? "127.0.0.1",
		port: Number((args.flags.port as string) ?? (config.values["webhook.port"] as number) ?? 8787),
		maxBodyBytes: (config.values["webhook.maxBodyBytes"] as number) ?? 5 * 1024 * 1024,
		concurrency: (config.values["webhook.concurrency"] as number) ?? 2,
		secrets: { github: secret, gitlab: secret },
		onEvent: async () => {},
		log: (line) => process.stderr.write(`${line}\n`),
	});
	process.stdout.write(`webhook listening on ${server.port}\n`);
	await new Promise(() => {});
	return 0;
}

async function cmdCi(args: ParsedArgs, env: Record<string, string | undefined>): Promise<number> {
	void args;
	const event = ciTrigger(env, (path) => readFileSync(path, "utf8"));
	if ("unsupported" in event) {
		process.stderr.write(`unsupported CI source: ${event.unsupported}\n`);
		return 2;
	}
	const operator = loadOperatorConfig(env);
	const auth = loadAuth(env);
	const config = mergeLayers([operator]);
	const cwd = process.cwd();
	const diff = (await runGit(["diff", "HEAD~1", "HEAD", "--no-color"], { cwd })).stdout;
	const forge = diffForge(diff, cwd, "ci");
	const { adapter, spec } = engineFor((config.values["engine.name"] as string) ?? "fake", config, auth, env);
	const output = await runReview({
		mode: "ci",
		trigger: event,
		config,
		auth,
		forge,
		engineAdapter: adapter,
		engineSpec: spec,
		engineBin: spec.bin,
		workdir: cwd,
		log: (line) => process.stderr.write(`${line}\n`),
	});
	return output.code;
}

export async function main(argv: string[]): Promise<number> {
	const env = process.env;
	if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
		process.stdout.write(HELP);
		return 0;
	}
	const command = argv[0];
	const args = parseArgs(argv.slice(1));
	try {
		switch (command) {
			case "review":
				return await cmdReview(args, env);
			case "watch": {
				const operator = loadOperatorConfig(env);
				const config = mergeLayers([operator]);
				const cwd = process.cwd();
				const remote = (await runGit(["remote", "get-url", "origin"], { cwd })).stdout.trim();
				const forge = new LocalGitForge(cwd);
				const interval = Number((args.flags.interval as string) ?? config.values["watch.intervalSeconds"] ?? 60);
				void remote;
				await runWatch({
					forge: {
						name: "local-git",
						reader: forge.reader(),
						writer: forge.writer(),
						capabilities: forge.capabilities,
						login: async () => "local",
					},
					intervalSeconds: interval,
					onEvent: async () => {},
					log: (line) => process.stderr.write(`${line}\n`),
				});
				return 0;
			}
			case "webhook":
				return await cmdWebhook(args, env);
			case "ci":
				return await cmdCi(args, env);
			case "init":
				return runInit({
					dryRun: args.flags["dry-run"] === true,
					ci: args.flags.ci === true,
					env,
					log: (line) => process.stdout.write(`${line}\n`),
				});
			case "doctor":
				return await cmdDoctor(args, env);
			case "config":
				return await cmdConfig(args, env);
			case "replay":
				return await cmdReplay(args, env);
			case "schedule":
				return await runScheduledTask(String(args.flags.task ?? "remind"), env);
			case "rules": {
				if (args.positionals[0] !== "mine") {
					process.stderr.write("usage: pikawatch rules mine --since <date>\n");
					return 2;
				}
				const operator = loadOperatorConfig(env);
				const config = mergeLayers([operator]);
				const audit = new AuditLog(stateDir() + "/logs");
				const since = String(args.flags.since ?? "1970-01-01");
				const auth = loadAuth(env);
				const { adapter, spec } = engineFor((config.values["engine.name"] as string) ?? "fake", config, auth, env);
				const runner = async (task: { prompt: string; schema: object; write?: boolean }) =>
					(await adapter.run({ ...task, worktree: process.cwd(), write: false }, spec)).result;
				const rules = await mineRules(audit.readAll(), since, runner);
				process.stdout.write(`${rulesPatch("# AGENTS.md\n", rules)}\n`);
				return 0;
			}
			case "ext": {
				if (args.positionals[0] !== "install" || !args.positionals[1]) {
					process.stderr.write("usage: pikawatch ext install <package>[@<version>]\n");
					return 2;
				}
				const result = await installExtension(args.positionals[1]);
				process.stdout.write(result.output);
				return result.code;
			}
			default:
				process.stderr.write(`unknown command: ${command}\n${HELP}`);
				return 2;
		}
	} catch (error) {
		if (error instanceof ConfigError) {
			process.stderr.write(`config error: ${error.message}\n`);
			return 2;
		}
		process.stderr.write(`${String(error)}\n`);
		return 1;
	}
}

if (import.meta.main) {
	const code = await main(process.argv.slice(2));
	process.exit(code);
}
