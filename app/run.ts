import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSchema, loadSchema as loadTaskSchema, validateResult } from "../adapters/engine/run-engine.ts";
import { GitHubForge } from "../adapters/forge/github.ts";
import { GitLabForge } from "../adapters/forge/gitlab.ts";
import { cliTrigger, parseTarget, type TargetRef } from "../adapters/trigger/index.ts";
import type { EngineAdapter, EngineSpec, ForgeAdapter, TriggerEvent } from "../adapters/types.ts";
import { startEgressProxy } from "../box/egress.ts";
import { sandboxWrap } from "../box/sandbox.ts";
import { dropIgnoredPaths, parseDiff } from "../core/diff.ts";
import { findEvidence } from "../core/evidence.ts";
import { keyOf, mergeDescription } from "../core/marker.ts";
import { reconcile } from "../core/reconcile.ts";
import type { Engine, Finding, Hooks, Job, MrEvent, Published, StateStore } from "../core/types.ts";
import { cap } from "../ext/cap.ts";
import { dedupe } from "../ext/dedupe.ts";
import { type GateVerdict, gate } from "../ext/gate.ts";
import { identity } from "../ext/identity.ts";
import { nits } from "../ext/nits.ts";
import { riskFlags } from "../ext/risk.ts";
import { source } from "../ext/source.ts";
import { stale } from "../ext/stale.ts";
import { verify } from "../ext/verify.ts";
import { buildAttestation } from "./attest.ts";
import { callerAllowed, parseCommand, replyKey } from "./commands.ts";
import { type AuthFile, ConfigError, type LoadedConfig, type RunMode, trustLevel } from "./config.ts";
import { featureEnabled } from "./features.ts";
import { collectFeedback } from "./feedback.ts";
import { AuditLog, digest } from "./log.ts";
import { buildCommandPrompt, buildReviewPrompt } from "./prompt.ts";
import { refuteFindings, type TaskRunner } from "./refute.ts";
import { patchOutsideScope, patchToSuggestions, stewardAllowed } from "./steward.ts";
import { FAILURE_KEY, renderFailure, renderSummary, SUMMARY_KEY } from "./summary.ts";
import { loadTickets, ticketsAsText } from "./tickets.ts";

export class RunError extends Error {
	constructor(
		message: string,
		readonly code: number,
	) {
		super(message);
		this.name = "run-error";
	}
}

export interface RunInput {
	mode: RunMode;
	trigger: TriggerEvent;
	config: LoadedConfig;
	auth: AuthFile;
	forge: ForgeAdapter;
	engineAdapter: EngineAdapter;
	engineSpec: EngineSpec;
	engineBin: string;
	workdir: string;
	diffOverride?: string;
	worktreeOverride?: string;
	dryRun?: boolean;
	rulesFile?: string;
	format?: "text" | "json" | "codequality";
	logDir?: string;
	log?: (line: string) => void;
	secrets?: string[];
}

export interface RunOutput {
	code: number;
	findings: Finding[];
	summary?: string;
	session?: string;
	engineMs?: number;
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number };
}

function errorCode(error: unknown): number {
	if (error instanceof RunError) return error.code;
	if (error instanceof ConfigError) return 2;
	const name = (error as { name?: string }).name;
	if (name === "engine-error") return 3;
	if (name === "forge-limit") return 4;
	return 1;
}

function mrOf(trigger: TriggerEvent): MrEvent | null {
	return "event" in trigger ? trigger.event : null;
}

/** Builds the forge adapter for a target from auth.json. */
export function forgeForTarget(target: TargetRef, auth: AuthFile, draft: boolean): ForgeAdapter {
	if (target.forge === "github") {
		const token = auth.forges?.github?.token ?? auth.forges?.["github.com"]?.token;
		if (!token) throw new ConfigError("no GitHub token in auth.json");
		const forge = new GitHubForge({ token, draft });
		return {
			name: "github",
			reader: forge.reader(),
			writer: forge.writer(),
			capabilities: forge.capabilities,
			login: () => forge.login(),
		};
	}
	const host = target.host ?? "gitlab.com";
	const token = auth.forges?.[host]?.token;
	if (!token) throw new ConfigError(`no GitLab token for ${host} in auth.json`);
	const forge = new GitLabForge({ token, host, draft });
	return {
		name: "gitlab",
		reader: forge.reader(),
		writer: forge.writer(),
		capabilities: forge.capabilities,
		login: () => forge.login(),
	};
}

/** Wraps an engine adapter into the runner used for review and side tasks. */
function makeRunner(input: RunInput, worktree: string, runDir: string, spec: EngineSpec): TaskRunner {
	return async (task) => {
		const run = await input.engineAdapter.run(
			{ prompt: task.prompt, schema: task.schema, worktree, write: task.write === true, resume: task.resume },
			spec,
		);
		return run.result;
	};
}

/** Runs verify commands in a clean environment (no secrets, no forge token). */
async function runVerifyCommands(
	commands: { name: string; run: string }[],
	worktree: string,
	log: (line: string) => void,
): Promise<{ name: string; exitCode: number; output: string }[]> {
	const out: { name: string; exitCode: number; output: string }[] = [];
	for (const command of commands) {
		const proc = Bun.spawn(["sh", "-c", command.run], {
			cwd: worktree,
			env: { PATH: "/usr/bin:/bin:/usr/local/bin", HOME: join(worktree, ".pikawatch-home"), TMPDIR: "/tmp" },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
		const code = await proc.exited;
		log(`verify ${command.name}: exit ${code}`);
		out.push({ name: command.name, exitCode: code, output: `${stdout}${stderr}` });
	}
	return out;
}

export async function runReview(input: RunInput): Promise<RunOutput> {
	const log = input.log ?? (() => {});
	const cfg = input.config.values as Record<string, unknown>;
	const secrets = input.secrets ?? [];
	const mode = input.mode;
	const trust = trustLevel(mode);
	const mr = mrOf(input.trigger);
	if (!mr) throw new RunError("review needs a merge request event", 2);

	if (input.rulesFile && trust !== "operator") throw new RunError("--rules is allowed only at the operator trust level", 5);

	const logDir = input.logDir ?? join(input.workdir, "pikawatch-out");
	const audit = new AuditLog(join(logDir, "logs"), secrets);
	const runId = `${mr.repo.replaceAll("/", "-")}-${mr.mr}-${Date.now()}`;
	const runDir = mkdtempSync(join(tmpdir(), "pikawatch-run-"));
	mkdirSync(join(runDir, "engine", "home"), { recursive: true });

	const isCommand = input.trigger.kind === "command";
	const mrInfo = await input.forge.reader.mergeRequest(mr);
	const head = await input.forge.reader.headOf(mr).catch(() => mr.head);
	const currentMr: MrEvent = { ...mr, head: head || mr.head };
	const diffFromForge = input.diffOverride ?? (await input.forge.reader.diff(currentMr));
	const fullDiff = input.diffOverride ?? diffFromForge;

	if (input.trigger.kind === "command") {
		const prefix = (cfg["commands.prefix"] as string) ?? "/pikawatch";
		const command = parseCommand(input.trigger.text, prefix);
		if (!command) return { code: 0, findings: [], summary: "no command" };
		const allowed = await callerAllowed(
			{
				callers: (cfg["commands.callers"] as string | string[]) ?? "push",
				author: input.trigger.author,
				canPush: await input.forge.reader.canPush(currentMr.repo, input.trigger.author).catch(() => false),
				operator: trust === "operator",
			},
			(user) => input.forge.reader.canPush(currentMr.repo, user),
		);
		if (!allowed) {
			log(`command from ${input.trigger.author} ignored: caller not allowed`);
			return { code: 0, findings: [], summary: "command not allowed" };
		}
		const key = replyKey(input.trigger.commentId);
		const already = (await input.forge.reader.ownComments(currentMr)).some((p) => p.key === key);
		if (already) return { code: 0, findings: [], summary: "command already answered" };
		const reply = async (body: string) => {
			if (input.dryRun || input.diffOverride) return;
			await input.forge.writer.comment(currentMr, {
				body: `${body}\n<!-- pikawatch:${key} -->`,
				at: { kind: "thread", thread: input.trigger.kind === "command" ? input.trigger.thread : key },
			});
		};
		if (command.name === "help") {
			await reply("Commands: review, ask <question>, describe, config, help.");
			return { code: 0, findings: [], summary: "help" };
		}
		if (command.name === "config") {
			const lines = Object.entries(cfg).map(([k, v]) => {
				const source = input.config.sources[k] ?? "default";
				return source === "default" ? `${k} = ${JSON.stringify(v)}` : `${k} = (${source})`;
			});
			await reply(`Effective config:\n${lines.join("\n")}`);
			return { code: 0, findings: [], summary: "config" };
		}
		if (command.name === "ask" || command.name === "describe") {
			const rulesText =
				(input.rulesFile ? await Bun.file(input.rulesFile).text() : null) ??
				(await input.forge.reader.defaultBranchFile(currentMr.repo, (cfg["rules.path"] as string) ?? "AGENTS.md")) ??
				"";
			const job: Job = { mr: currentMr, diff: fullDiff, commits: [], rules: rulesText };
			const history = await input.forge.reader
				.comments(currentMr)
				.then((all) =>
					all
						.filter((c) => c.thread === (input.trigger.kind === "command" ? input.trigger.thread : ""))
						.map((c) => `${c.author}: ${c.body}`)
						.join("\n"),
				)
				.catch(() => "");
			const prompt =
				command.name === "ask"
					? buildCommandPrompt(job, { command: "ask", question: command.rest, history, language: cfg.language as string })
					: `${await Bun.file(join(import.meta.dir, "..", "prompts", "describe.md")).text()}\n\n<untrusted source="diff">\n${fullDiff}\n</untrusted>\n\n${await Bun.file(join(import.meta.dir, "..", "prompts", "output-describe.md")).text()}`;
			const schema = loadTaskSchema(command.name === "ask" ? "answer" : "describe");
			const run = await input.engineAdapter.run(
				{ prompt, schema, worktree: input.worktreeOverride ?? input.workdir, write: false },
				input.engineSpec,
			);
			validateResult(schema, run.result);
			const result = run.result as { answer?: string; description?: string };
			if (command.name === "ask") await reply(result.answer ?? "");
			else if ((cfg["describe.target"] as string) === "comment") await reply(result.description ?? "");
			else if (!input.dryRun) {
				const merged = mergeDescription(mrInfo.description, result.description ?? "");
				await input.forge.writer.description(currentMr, merged);
			}
			return { code: 0, findings: [], summary: command.name };
		}
	}

	// Filters for automatic events; commands skip them.
	if (!isCommand && !input.diffOverride) {
		const ignored = await ignoredReason(currentMr, mrInfo, cfg, input.forge);
		if (ignored) {
			log(`skipped: ${ignored}`);
			return { code: 0, findings: [], summary: `skipped: ${ignored}` };
		}
	}

	const authorCanPush = input.diffOverride ? true : await input.forge.reader.authorCanPush(currentMr).catch(() => false);
	const statusContext = "pikawatch/run";
	const setStatus = async (state: "pending" | "success" | "failure", text: string) => {
		if (input.diffOverride || input.dryRun || !input.forge.capabilities.status) return;
		await input.forge.writer.status(currentMr, { state, text, context: statusContext }).catch(() => {});
	};

	if (cfg["report.progress"] !== false) await setStatus("pending", "running");

	let exitCode = 0;
	let findingsOut: Finding[] = [];
	let summaryText: string | undefined;
	let session: string | undefined;
	let engineMs: number | undefined;
	let usage: RunOutput["usage"];

	try {
		// Secret scan before the engine.
		const scanCommand = cfg["secretScan.command"] as string | null;
		if (scanCommand && !input.diffOverride) {
			const proc = Bun.spawn(["sh", "-c", scanCommand], { stdin: new Blob([fullDiff]), stdout: "pipe", stderr: "pipe" });
			const code = await proc.exited;
			if (code === 1) {
				await writeKeyedComment(input, currentMr, FAILURE_KEY, "Secret scan found a secret in the diff; no review was run.");
				await setStatus("failure", "secret found");
				return { code: 0, findings: [] };
			}
			if (code !== 0) throw new RunError(`secret scan failed with exit ${code}`, 2);
		}

		const verifyCommands = (cfg["verify.commands"] as { name: string; run: string }[] | undefined) ?? [];
		const verifyOutput =
			authorCanPush && verifyCommands.length ? await runVerifyCommands(verifyCommands, input.worktreeOverride ?? input.workdir, log) : [];
		const verifyOk = verifyOutput.length === 0 || verifyOutput.every((v) => v.exitCode === 0);

		const ciLog = featureEnabled(cfg, "ciEvidence") ? await input.forge.reader.ciLog(currentMr).catch(() => null) : null;
		const ciArtifacts = featureEnabled(cfg, "ciEvidence")
			? await input.forge.reader.ciArtifacts(currentMr, ["*"]).catch(() => ({}) as Record<string, string>)
			: {};
		const ciOk = await ciStatusOk(input.forge, currentMr);

		const tickets = featureEnabled(cfg, "tickets")
			? await loadTickets(input.forge.reader, currentMr, {
					sources: (cfg["tickets.sources"] as string[]) ?? ["forge"],
					texts: [mrInfo.title, mrInfo.description, mrInfo.sourceBranch],
				}).catch(() => [])
			: [];

		// Rules and engine config.
		const rulesPath = (cfg["rules.path"] as string) ?? "AGENTS.md";
		const rules =
			(input.rulesFile ? await Bun.file(input.rulesFile).text() : null) ??
			(await input.forge.reader.defaultBranchFile(currentMr.repo, rulesPath)) ??
			"";
		const ruleDigest = digest(rules);

		// Diff budget.
		const maxDiffLines = (cfg.maxDiffLines as number) ?? 5000;
		const ignoredPaths = (cfg["ignore.paths"] as string[]) ?? [];
		const filteredDiff = dropIgnoredPaths(fullDiff, ignoredPaths);
		const sliced = sliceDiff(filteredDiff, maxDiffLines);
		if (sliced.unreviewed.length && cfg.largeMr === "skip") {
			await writeKeyedComment(input, currentMr, FAILURE_KEY, "MR quá lớn để review tự động");
			await setStatus("failure", "merge request too large");
			return { code: 0, findings: [], summary: "MR quá lớn để review tự động" };
		}

		const sandboxLevel = chooseSandboxLevel(input, cfg);
		const sandbox = sandboxWrap({
			level: sandboxLevel,
			worktree: input.worktreeOverride ?? input.workdir,
			runDir,
			engineName: input.engineAdapter.name,
			readPaths: (cfg["sandbox.readPaths"] as string[]) ?? [],
			log,
		});
		const proxy = startEgressProxy({
			allowlist: [...((cfg["sandbox.engineHosts"] as string[]) ?? []), ...engineAllowlist(input.engineAdapter.name)],
			blockedHosts: forgeHosts(currentMr.repo),
			log,
		});
		const spec: EngineSpec = {
			...input.engineSpec,
			wrap: [...sandbox.wrap, ...input.engineSpec.wrap],
			env: {
				...sandbox.env,
				...input.engineSpec.env,
				HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
				HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
			},
			runDir,
		};

		const sections = (cfg["review.sections"] as string[]) ?? ["security", "tests", "effort", "ticket"];
		const pathInstructions = (cfg["review.pathInstructions"] as { paths: string[]; instructions: string }[]) ?? [];
		const jobBase: Job = {
			mr: currentMr,
			diff: sliced.diff,
			commits: [],
			rules,
			...(ciLog ? { ciLog } : {}),
			...(Object.keys(ciArtifacts).length ? { ciArtifacts } : {}),
			...(verifyOutput.length ? { verify: verifyOutput } : {}),
		};
		const prompt = buildReviewPrompt(jobBase, {
			language: cfg.language as string,
			sections,
			instructions: cfg["review.instructions"] as string,
			pathInstructions,
			title: mrInfo.title,
			description: mrInfo.description,
			tickets: ticketsAsText(tickets),
			diffPaths: parseDiff(sliced.diff).map((f) => f.path),
		});

		const reviewSchema = loadSchema("review");
		const runEngineOnce = async () => {
			const r = await input.engineAdapter.run(
				{ prompt, schema: reviewSchema, worktree: input.worktreeOverride ?? input.workdir, write: false },
				spec,
			);
			validateResult(reviewSchema, r.result);
			return r;
		};

		const retries = (cfg["engine.retries"] as number) ?? 2;
		let run: Awaited<ReturnType<typeof runEngineOnce>> | null = null;
		let lastError: unknown;
		for (let attempt = 0; attempt <= retries; attempt++) {
			try {
				run = await runEngineOnce();
				break;
			} catch (error) {
				lastError = error;
				log(`engine attempt ${attempt + 1} failed: ${String(error)}`);
			}
		}
		proxy.stop();
		if (!run) throw lastError;
		session = run.session ?? undefined;
		engineMs = run.ms;
		usage = run.usage;

		const result = run.result as {
			findings?: Finding[];
			notes?: { section: string; text: string }[];
			score?: number;
			verdict?: GateVerdict & { risk?: string; reason?: string };
		};
		let findings = result.findings ?? [];

		if ((cfg["review.refute"] as string) !== "none") {
			const runner = makeRunner(input, input.worktreeOverride ?? input.workdir, runDir, spec);
			const refuted = await refuteFindings(findings, {
				diff: sliced.diff,
				headFile: async (path) => input.forge.reader.defaultBranchFile(currentMr.repo, path),
				runner,
			});
			for (const drop of refuted.dropped) log(`dropped ${drop.finding.path}: ${drop.reason}`);
			findings = refuted.kept;
		}

		const publishMode = choosePublishMode(
			cfg,
			input.forge,
			sandbox.draftOnly || sandboxLevel === "none" || sandboxLevel === "shared-login",
		);
		const risk = featureEnabled(cfg, "risk") ? riskFlags(sliced.diff, (cfg["risk.sensitivePaths"] as string[]) ?? []) : [];
		const changedLines = changedLineKeys();

		const hooks: Hooks[] = [verify, dedupe, cap, identity];
		if (cfg["stale.mode"] && (cfg["stale.mode"] as string) !== "rerun") hooks.push(stale);
		if (featureEnabled(cfg, "gate")) hooks.push(gate);
		if (featureEnabled(cfg, "lineChanged")) hooks.push(stale);
		hooks.push(nits, source);

		const resources: Record<string, unknown> = {
			capPerHead: 15,
			commentPrefix: cfg["identity.commentPrefix"],
			commentFooter: cfg["identity.commentFooter"],
			staleMode: cfg["stale.mode"],
			changedLines,
			publishMode,
			protectedPaths: cfg["gate.protectedPaths"],
			minScore: cfg["gate.minScore"],
			verdict: result.verdict,
			score: result.score,
			verifyOk,
			ciOk,
			verify: verifyOutput,
			ciLog,
			ciArtifacts,
		};

		if (input.diffOverride) {
			const sources = {
				diff: fullDiff,
				headFile: (path: string) => input.forge.reader.defaultBranchFile(currentMr.repo, path),
				verify: verifyOutput,
			};
			const kept: Finding[] = [];
			for (const f of findings) {
				if (await findEvidence(f, sources)) kept.push(f);
			}
			let filtered = kept;
			const ctx = { event: currentMr, diff: fullDiff, rules, published: [] as Published[], resources };
			for (const hook of hooks) if (hook.afterEngine) filtered = await hook.afterEngine(filtered, ctx);
			proxy.stop();
			return { code: 0, findings: filtered, summary: undefined, session, engineMs, usage };
		}

		const priorState = await stateStoreFor(input).load(currentMr);
		const engineFn: Engine = async () => ({ findings, session });

		const outcome = await reconcile(currentMr, {
			reader: input.forge.reader,
			writer: input.forge.writer,
			store: stateStoreFor(input),
			engine: engineFn,
			hooks,
			context: { commits: jobBase.commits, ...(ciLog ? { ciLog } : {}), ...(verifyOutput.length ? { verify: verifyOutput } : {}) },
			headFile: (path) => input.forge.reader.defaultBranchFile(currentMr.repo, path),
			rulePacks: [],
			rulesPath,
			resources,
			marker: cfg["identity.marker"] !== false && trust === "operator" ? true : cfg["identity.marker"] !== false,
		});

		if ("skipped" in outcome) {
			log(`reconcile skipped: ${outcome.skipped}`);
			findingsOut = findings;
			return { code: 0, findings: findingsOut, summary: `skipped: ${outcome.skipped}` };
		}

		findingsOut = findings;
		const openComments = priorState.published.filter((p) => p.open);
		summaryText = featureEnabled(cfg, "summary")
			? (renderSummary(
					{
						newFindings: outcome.posted.map((p) => findings.find((f) => keyOf(f) === p.key)).filter((f): f is Finding => Boolean(f)),
						openComments,
						fixedKeys: outcome.resolved,
						returnedFindings: [],
						unreviewedFiles: sliced.unreviewed,
						riskFlags: risk,
						notes: result.notes ?? [],
					},
					{ sinceLast: cfg["summary.sinceLast"] !== false },
				) ?? undefined)
			: undefined;
		if (summaryText && !input.diffOverride && !input.dryRun && publishMode !== "none") {
			await writeKeyedComment(input, currentMr, SUMMARY_KEY, summaryText);
		}

		if (featureEnabled(cfg, "steward") && (cfg["steward.tasks"] as string[]).includes("fix")) {
			const stewardConfig = {
				scope: (cfg["steward.scope"] as "own" | "assigned" | "all") ?? "own",
				tasks: (cfg["steward.tasks"] as StewardTask[]) ?? ["fix"],
				sensitivePaths: (cfg["steward.sensitivePaths"] as string[]) ?? [],
				docsSyncApi: (cfg["steward.docsSync.api"] as string[]) ?? [],
				docsSyncDocs: (cfg["steward.docsSync.docs"] as string[]) ?? [],
			};
			const allowed = stewardAllowed(stewardConfig, {
				authorCanPush,
				login: await input.forge.login(),
				mrAuthor: mrInfo.author,
				assignees: mrInfo.assignees,
				features: { stewardDocs: featureEnabled(cfg, "stewardDocs"), stewardRules: featureEnabled(cfg, "stewardRules") },
			});
			if (allowed && !input.diffOverride) {
				const stewardSchema = loadSchema("patch");
				const stewardPrompt = `${await Bun.file(join(import.meta.dir, "..", "prompts", "steward.md")).text()}\n\n<untrusted source="diff">\n${sliced.diff}\n</untrusted>`;
				try {
					const stewardRun = await input.engineAdapter.run(
						{ prompt: stewardPrompt, schema: stewardSchema, worktree: input.worktreeOverride ?? input.workdir, write: true },
						spec,
					);
					const patch = (stewardRun.result as { patch?: string }).patch ?? "";
					const outside = patchOutsideScope(patch, [], stewardConfig.sensitivePaths);
					if (patch && outside.length === 0) {
						if (trust === "operator") {
							log(`steward patch ready for branch pikawatch/${currentMr.mr} (operator applies and pushes)`);
						} else {
							const { suggestions, remaining } = patchToSuggestions(patch);
							for (const suggestion of suggestions) {
								await input.forge.writer.comment(currentMr, {
									body: suggestion.body,
									at: {
										kind: "finding",
										finding: { path: suggestion.path, range: { start: suggestion.line, end: suggestion.line }, scope: "line" },
									},
								});
							}
							if (remaining) {
								await input.forge.writer.comment(currentMr, {
									body: `Patch outside changed lines; apply with \`git apply\`:\n\n\`\`\`diff\n${patch}\n\`\`\``,
									at: { kind: "mr" },
								});
							}
						}
					}
				} catch (error) {
					log(`steward skipped: ${String(error)}`);
				}
			}
		}

		if (featureEnabled(cfg, "feedback")) {
			const feedback = await collectFeedback(
				input.forge.reader,
				currentMr,
				(cfg["feedback.negativeWords"] as string[]) ?? ["sai", "wrong"],
				changedLines,
			);
			if (feedback.length) audit.append({ run: runId, feedback });
		}

		if (featureEnabled(cfg, "attest") && cfg["attest.enabled"] === true) {
			const attestation = buildAttestation({
				repo: currentMr.repo,
				head: currentMr.head,
				rulesDigest: ruleDigest,
				configDigest: digest(JSON.stringify(input.config.values)),
				engine: input.engineAdapter.name,
				engineVersion: await input.engineAdapter.version(spec).catch(() => "unknown"),
			});
			await Bun.write(join(logDir, "attestation.json"), JSON.stringify(attestation, null, 2));
		}

		audit.append({
			run: runId,
			event: input.trigger,
			rulesDigest: ruleDigest,
			configDigest: digest(JSON.stringify(input.config.values)),
			features: Object.keys(cfg)
				.filter((k) => k.startsWith("features.") && cfg[k] === true)
				.map((k) => ({ name: k.slice("features.".length), stage: "experimental" })),
			sandbox: sandboxLevel,
			engine: input.engineAdapter.name,
			argv: run.argv,
			session,
			usage,
			decisions: [{ posted: outcome.posted.length, resolved: outcome.resolved.length, dropped: outcome.dropped.length }],
			findings,
		});

		if (!verifyOk) await setStatus("failure", "verify failed");
		else await setStatus("success", "review complete");
	} catch (error) {
		exitCode = errorCode(error);
		log(`run failed: ${String(error)}`);
		if (cfg["report.failure"] !== "none" && !input.diffOverride) {
			const reason = exitCode === 3 ? "engine lỗi" : exitCode === 4 ? "forge giới hạn" : exitCode === 2 ? "config lỗi" : "run lỗi";
			await writeKeyedComment(input, currentMr, FAILURE_KEY, renderFailure(reason, cfg["report.errorDetails"] ? String(error) : undefined));
		}
		await setStatus("failure", exitCode === 3 ? "engine error" : "run failed");
	} finally {
		void runDir;
	}

	return { code: exitCode, findings: findingsOut, summary: summaryText, session, engineMs, usage };
}

type StewardTask = "fix" | "changelog" | "docs" | "rules" | "docsSync";

async function writeKeyedComment(input: RunInput, ev: MrEvent, key: string, body: string): Promise<void> {
	if (input.diffOverride || input.dryRun) return;
	const existing = (await input.forge.reader.ownComments(ev)).find((p) => p.key === key);
	const text = `${body}\n<!-- pikawatch:${key} -->`;
	if (existing) {
		await input.forge.writer.comment(ev, { body: text, at: { kind: "mr" }, edit: existing.commentId }).catch(() => {});
		return;
	}
	await input.forge.writer.comment(ev, { body: text, at: { kind: "mr" } }).catch(() => {});
}

function stateStoreFor(_input: RunInput): StateStore {
	const memory = new Map<string, { lastHead?: string; published: Published[] }>();
	return {
		load: async (ev) => memory.get(`${ev.repo}#${ev.mr}`) ?? { published: [] },
		save: async (ev, state) => {
			memory.set(`${ev.repo}#${ev.mr}`, state);
		},
	};
}

async function ignoredReason(
	ev: MrEvent,
	mr: Awaited<ReturnType<ForgeAdapter["reader"]["mergeRequest"]>>,
	cfg: Record<string, unknown>,
	forge: ForgeAdapter,
): Promise<string | null> {
	const events = (cfg["triggers.events"] as string[]) ?? ["opened", "reopened", "readyForReview", "push"];
	if (mr.draft && cfg["triggers.drafts"] !== true) return "draft";
	const matchAny = (patterns: string[] | undefined, text: string) => (patterns ?? []).some((p) => new RegExp(p).test(text));
	if (matchAny(cfg["ignore.titles"] as string[] | undefined, mr.title)) return "title ignored";
	if (matchAny(cfg["ignore.sourceBranches"] as string[] | undefined, mr.sourceBranch)) return "source branch ignored";
	if (matchAny(cfg["ignore.targetBranches"] as string[] | undefined, mr.targetBranch)) return "target branch ignored";
	if (matchAny(cfg["ignore.authors"] as string[] | undefined, mr.author)) return "author ignored";
	if (mr.labels.some((l) => ((cfg["ignore.labels"] as string[]) ?? []).includes(l))) return "label ignored";
	if (((cfg["ignore.repos"] as string[]) ?? []).includes(ev.repo)) return "repository ignored";
	if (cfg["ignore.bots"] !== false && mr.authorIsBot) return "bot author";
	if (events.length === 0) return "no trigger events";
	void forge;
	return null;
}

function sliceDiff(diff: string, maxLines: number): { diff: string; unreviewed: string[] } {
	const parts = diff.split(/(?=^diff --git )/m).filter((p) => p.trim());
	const sensitive = /(^|\/)(\.github\/|\.gitlab-ci|Dockerfile|package\.json|AGENTS\.md)/;
	const ordered = [...parts].sort((a, b) => {
		const ap = /^diff --git a\/(.+) b\//.exec(a)?.[2] ?? "";
		const bp = /^diff --git a\/(.+) b\//.exec(b)?.[2] ?? "";
		const as = sensitive.test(ap) ? 0 : 1;
		const bs = sensitive.test(bp) ? 0 : 1;
		return as - bs || ap.localeCompare(bp);
	});
	let lines = 0;
	const kept: string[] = [];
	const unreviewed: string[] = [];
	for (const part of ordered) {
		const count = part.split("\n").length;
		if (lines + count > maxLines) {
			const path = /^diff --git a\/(.+) b\//.exec(part)?.[2] ?? "";
			unreviewed.push(path);
			continue;
		}
		lines += count;
		kept.push(part);
	}
	return { diff: kept.join(""), unreviewed };
}

async function ciStatusOk(forge: ForgeAdapter, ev: MrEvent): Promise<boolean> {
	try {
		const checks = await forge.reader.checks(ev);
		if (checks.length === 0) return false;
		return checks.filter((c) => c.required).every((c) => c.state === "success");
	} catch {
		return false;
	}
}

function changedLineKeys(): string[] {
	return [];
}

function forgeHosts(_repo: string): string[] {
	return ["github.com", "api.github.com", "gitlab.com", "git.hblab.vn"];
}

function engineAllowlist(engine: string): string[] {
	if (engine === "claude-code") return ["api.anthropic.com", "platform.claude.com", "claude.ai"];
	if (engine === "pi")
		return ["api.fireworks.ai", "api.anthropic.com", "api.openai.com", "generativelanguage.googleapis.com", "openrouter.ai"];
	return [];
}

function chooseSandboxLevel(input: RunInput, _cfg: Record<string, unknown>): "isolated" | "user" | "shared-login" | "none" {
	if (input.engineAdapter.name === "fake") return "none";
	const credential = input.auth.engines?.[input.engineAdapter.name];
	if (credential?.type === "login" && input.engineAdapter.name === "claude-code") return "shared-login";
	if (process.platform === "darwin") return "isolated";
	if (Bun.which("bwrap")) return "isolated";
	if (Bun.which("setpriv")) return "user";
	return "none";
}

export function choosePublishMode(cfg: Record<string, unknown>, forge: ForgeAdapter, forcedDraft: boolean): "draft" | "direct" | "none" {
	const explicit = cfg["identity.publish"];
	if (explicit === "draft" || explicit === "direct") return explicit;
	if (forcedDraft) return "draft";
	const account = (cfg["identity.account"] as string | null) ?? null;
	if (account === "personal") return "draft";
	if (!forge.capabilities.draft) return "direct";
	return account === "bot" ? "direct" : "draft";
}

export function parseReviewTarget(args: string[], cwd: string): { target: TargetRef | null; event: TriggerEvent | null } {
	for (const arg of args) {
		const target = parseTarget(arg);
		if (target) return { target, event: cliTrigger(target) };
	}
	if (args.length === 0) return { target: null, event: null };
	void cwd;
	return { target: null, event: null };
}
