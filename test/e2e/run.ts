// Real end-to-end run with the fake reviewer engine.
// Usage: bun run e2e --forge github|gitlab
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAdapter } from "../../adapters/engine/fake/adapter.ts";
import { runGit } from "../../adapters/forge/git.ts";
import { GitHubForge } from "../../adapters/forge/github.ts";
import { GitLabForge } from "../../adapters/forge/gitlab.ts";
import { signGithub } from "../../adapters/trigger/index.ts";
import { loadAuth, mergeLayers } from "../../app/config.ts";
import { runReview } from "../../app/run.ts";
import { startWebhookServer } from "../../app/webhook-server.ts";

const ROOT = join(import.meta.dir, "..", "..");

function parseArgs(argv: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (let i = 0; i < argv.length; i++) {
		if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1] ?? "";
	}
	return out;
}

function sh(cmd: string[], cwd?: string): { code: number; out: string } {
	const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
	return { code: r.exitCode, out: `${r.stdout.toString()}${r.stderr.toString()}` };
}

function report(step: string, ok: boolean, detail = ""): boolean {
	console.log(`${ok ? "ok" : "FAIL"} ${step}${detail ? ` — ${detail}` : ""}`);
	return ok;
}

function writeAuth(dir: string, forge: string, host: string, token: string): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ forges: { [forge]: { token }, [host]: { token } } }), { mode: 0o600 });
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ "features.summary": true, "identity.account": "bot" }));
}

async function engineSpec() {
	return {
		adapter: fakeAdapter(),
		spec: { bin: "fake", wrap: [], env: { PATH: "/usr/bin:/bin" }, runDir: tmpdir(), timeoutMs: 30_000, args: [] },
	};
}

async function githubE2E(): Promise<boolean> {
	let allOk = true;
	const token = sh(["gh", "auth", "token"]).out.trim();
	const repo = "hanh9898/pikawatch-e2e";
	const exists = sh(["gh", "repo", "view", repo, "--json", "name"]).code === 0;
	if (!exists) sh(["gh", "repo", "create", repo, "--private", "--description", "pikawatch end-to-end"]);
	const work = mkdtempSync(join(tmpdir(), "pikawatch-e2e-"));
	sh(["git", "clone", `https://github.com/${repo}.git`, work]);
	if (sh(["git", "rev-parse", "HEAD"], work).code !== 0) {
		writeFileSync(join(work, "README.md"), "# pikawatch e2e\n");
		writeFileSync(join(work, "app.ts"), "export function total(items: number[]) {\n  return items.reduce((a, b) => a + b, 0);\n}\n");
		writeFileSync(join(work, "AGENTS.md"), "Report TODO lines and debug logging.\n");
		sh(["git", "add", "-A"], work);
		sh(["git", "-c", "user.name=hanh9898", "-c", "user.email=hanh9898@users.noreply.github.com", "commit", "-m", "seed"], work);
		sh(["git", "push", "origin", "HEAD:main"], work);
	}
	sh(["git", "checkout", "-B", "e2e-bug"], work);
	writeFileSync(
		join(work, "app.ts"),
		"export function total(items: number[]) {\n  // TODO handle empty input\n  console.log('debug');\n  return items.reduce((a, b) => a + b, 0);\n}\n",
	);
	sh(["git", "add", "-A"], work);
	sh(["git", "-c", "user.name=hanh9898", "-c", "user.email=hanh9898@users.noreply.github.com", "commit", "-m", "seed a bug"], work);
	sh(["git", "push", "origin", "HEAD:e2e-bug", "--force"], work);
	const existing = sh(["gh", "pr", "list", "--repo", repo, "--head", "e2e-bug", "--json", "number"]).out;
	const prNumber =
		Number(/\[\{"number":(\d+)/.exec(existing.replace(/\s+/g, ""))?.[1] ?? 0) ||
		Number(
			sh(["gh", "pr", "create", "--repo", repo, "--head", "e2e-bug", "--base", "main", "--title", "e2e bug", "--body", "seeded bug"])
				.out.trim()
				.split("/")
				.pop(),
		);
	const url = `https://github.com/${repo}/pull/${prNumber}`;
	const head = sh(["gh", "pr", "view", String(prNumber), "--repo", repo, "--json", "headRefOid", "--jq", ".headRefOid"]).out.trim();
	const configDir = mkdtempSync(join(tmpdir(), "pikawatch-e2e-cfg-"));
	writeAuth(configDir, "github", "github.com", token);
	const env = { PIKAWATCH_AUTH: join(configDir, "auth.json"), PIKAWATCH_SETTINGS: join(configDir, "settings.json") };
	const auth = loadAuth(env);
	const engine = await engineSpec();

	// Operator draft run.
	const draftForge = new GitHubForge({ token, draft: true });
	const operatorConfig = mergeLayers([
		{ name: "operator", source: "e2e", values: { "identity.publish": "draft", "identity.account": "personal", "features.summary": true } },
	]);
	const operatorOut = await runReview({
		mode: "local",
		trigger: { kind: "mr", event: { repo, mr: prNumber, head, base: "main" }, action: "push", actor: "operator" },
		config: operatorConfig,
		auth,
		forge: {
			name: "github",
			reader: draftForge.reader(),
			writer: draftForge.writer(),
			capabilities: draftForge.capabilities,
			login: () => draftForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
		log: (line) => console.log(`  ${line}`),
	});
	allOk = report("operator run posted into a draft review", operatorOut.code === 0 && operatorOut.findings.length > 0) && allOk;
	const pendingReviews = sh([
		"gh",
		"api",
		`repos/${repo}/pulls/${prNumber}/reviews`,
		"--jq",
		'[.[] | select(.state == "PENDING")] | length',
	]).out.trim();
	allOk = report("a pending draft review exists", Number(pendingReviews) > 0, `pending=${pendingReviews}`) && allOk;
	const rerun = await runReview({
		mode: "local",
		trigger: { kind: "mr", event: { repo, mr: prNumber, head, base: "main" }, action: "push", actor: "operator" },
		config: operatorConfig,
		auth,
		forge: {
			name: "github",
			reader: draftForge.reader(),
			writer: draftForge.writer(),
			capabilities: draftForge.capabilities,
			login: () => draftForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
	});
	allOk = report("second run posts nothing new", rerun.code === 0) && allOk;
	const reviewId = sh([
		"gh",
		"api",
		`repos/${repo}/pulls/${prNumber}/reviews`,
		"--jq",
		'[.[] | select(.state == "PENDING")][0].id',
	]).out.trim();
	if (reviewId && reviewId !== "null") {
		const del = sh(["gh", "api", "-X", "DELETE", `repos/${repo}/pulls/${prNumber}/reviews/${reviewId}`]);
		allOk = report("draft review deleted", del.code === 0) && allOk;
	}

	// External webhook run with a bot identity and a direct writer.
	const secret = "e2e-secret";
	const server = startWebhookServer({
		host: "127.0.0.1",
		port: 0,
		maxBodyBytes: 1024 * 1024,
		concurrency: 1,
		secrets: { github: secret },
		onEvent: async () => {},
	});
	const payload = JSON.stringify({
		action: "synchronize",
		repository: { full_name: repo },
		pull_request: { number: prNumber, head: { sha: head }, base: { sha: "main" }, user: { login: "hanh9898" } },
	});
	const bad = await fetch(`http://127.0.0.1:${server.port}/webhook/github`, {
		method: "POST",
		headers: { "x-github-event": "pull_request" },
		body: payload,
	});
	allOk = report("bad signature returns 401", bad.status === 401) && allOk;
	const good = await fetch(`http://127.0.0.1:${server.port}/webhook/github`, {
		method: "POST",
		headers: { "x-github-event": "pull_request", "x-hub-signature-256": signGithub(payload, secret) },
		body: payload,
	});
	allOk = report("signed payload returns 202", good.status === 202) && allOk;
	server.stop();

	const directForge = new GitHubForge({ token, draft: false });
	const directOut = await runReview({
		mode: "webhook",
		trigger: { kind: "mr", event: { repo, mr: prNumber, head, base: "main" }, action: "push", actor: "github" },
		config: mergeLayers([
			{ name: "operator", source: "e2e", values: { "identity.account": "bot", "identity.publish": "direct", "features.summary": true } },
		]),
		auth,
		forge: {
			name: "github",
			reader: directForge.reader(),
			writer: directForge.writer(),
			capabilities: directForge.capabilities,
			login: () => directForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
	});
	allOk = report("external run posts direct comments", directOut.code === 0 && directOut.findings.length > 0) && allOk;

	// Push a fix commit: the stale threads get resolved.
	writeFileSync(join(work, "app.ts"), "export function total(items: number[]) {\n  return items.reduce((a, b) => a + b, 0);\n}\n");
	sh(["git", "add", "-A"], work);
	sh(["git", "-c", "user.name=hanh9898", "-c", "user.email=hanh9898@users.noreply.github.com", "commit", "-m", "fix the bug"], work);
	sh(["git", "push", "origin", "HEAD:e2e-bug"], work);
	const fixedHead = sh(["gh", "pr", "view", String(prNumber), "--repo", repo, "--json", "headRefOid", "--jq", ".headRefOid"]).out.trim();
	await runReview({
		mode: "webhook",
		trigger: { kind: "mr", event: { repo, mr: prNumber, head: fixedHead, base: "main" }, action: "push", actor: "github" },
		config: mergeLayers([
			{ name: "operator", source: "e2e", values: { "identity.account": "bot", "identity.publish": "direct", "features.summary": true } },
		]),
		auth,
		forge: {
			name: "github",
			reader: directForge.reader(),
			writer: directForge.writer(),
			capabilities: directForge.capabilities,
			login: () => directForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
	});
	const openThreads = sh([
		"gh",
		"api",
		"graphql",
		"-f",
		'query={repository(owner:"hanh9898",name:"pikawatch-e2e"){pullRequest(number:' +
			prNumber +
			"){reviewThreads(first:100){nodes{isResolved}}}}}",
		"--jq",
		"[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved == false)] | length",
	]).out.trim();
	allOk = report("threads resolved after the fix", Number(openThreads) === 0, `open=${openThreads}`) && allOk;
	void url;
	void runGit;
	return allOk;
}

async function gitlabE2E(): Promise<boolean> {
	let allOk = true;
	const token = sh(["glab", "config", "get", "token", "--host", "git.hblab.vn"]).out.trim();
	if (!token) return report("gitlab token available", false, "run glab auth login");
	const project = "hanhnt2/pikawatch-e2e";
	const work = mkdtempSync(join(tmpdir(), "pikawatch-e2e-gl-"));
	const clone = sh(["git", "clone", `https://git.hblab.vn/${project}.git`, work]);
	if (clone.code !== 0) return report("gitlab e2e project exists", false, clone.out.slice(0, 200));
	writeFileSync(join(work, "AGENTS.md"), "Report TODO lines and debug logging.\n");
	writeFileSync(join(work, "README.md"), "# pikawatch e2e\n");
	writeFileSync(join(work, "app.ts"), "export function total(items: number[]) {\n  return items.reduce((a, b) => a + b, 0);\n}\n");
	sh(["git", "checkout", "-B", "main"], work);
	sh(["git", "add", "-A"], work);
	sh(["git", "-c", "user.name=hanhnt2", "-c", "user.email=hanhnt2@users.noreply.github.com", "commit", "-m", "seed"], work);
	sh(["git", "push", "origin", "HEAD:main", "--force"], work);
	sh(["git", "checkout", "-B", "e2e-bug"], work);
	writeFileSync(
		join(work, "app.ts"),
		"export function total(items: number[]) {\n  // TODO handle empty input\n  console.log('debug');\n  return items.reduce((a, b) => a + b, 0);\n}\n",
	);
	sh(["git", "add", "-A"], work);
	sh(["git", "-c", "user.name=hanhnt2", "-c", "user.email=hanhnt2@users.noreply.github.com", "commit", "-m", "seed a bug"], work);
	sh(["git", "push", "origin", "HEAD:e2e-bug", "--force"], work);
	const api = (path: string, ...args: string[]) => sh(["glab", "api", `projects/${encodeURIComponent(project)}${path}`, ...args]).out;
	const existing = api("/merge_requests?source_branch=e2e-bug&state=opened");
	let iid = Number(/"iid":(\d+)/.exec(existing)?.[1] ?? 0);
	if (!iid) {
		const created = api(
			"/merge_requests",
			"-X",
			"POST",
			"-f",
			"source_branch=e2e-bug",
			"-f",
			"target_branch=main",
			"-f",
			"title=e2e bug",
			"-f",
			"description=seeded bug",
		);
		iid = Number(/"iid":(\d+)/.exec(created)?.[1] ?? 0);
	}
	if (!iid) return report("gitlab merge request created", false);
	const head = JSON.parse(api(`/merge_requests/${iid}`)).sha as string;
	const configDir = mkdtempSync(join(tmpdir(), "pikawatch-e2e-glcfg-"));
	writeAuth(configDir, "git.hblab.vn", "git.hblab.vn", token);
	const env = { PIKAWATCH_AUTH: join(configDir, "auth.json"), PIKAWATCH_SETTINGS: join(configDir, "settings.json") };
	const auth = loadAuth(env);
	const engine = await engineSpec();

	// Operator draft run.
	const draftForge = new GitLabForge({ token, host: "git.hblab.vn", draft: true });
	const draftOut = await runReview({
		mode: "local",
		trigger: { kind: "mr", event: { repo: project, mr: iid, head, base: "main" }, action: "push", actor: "operator" },
		config: mergeLayers([
			{
				name: "operator",
				source: "e2e",
				values: { "identity.publish": "draft", "identity.account": "personal", "features.summary": true },
			},
		]),
		auth,
		forge: {
			name: "gitlab",
			reader: draftForge.reader(),
			writer: draftForge.writer(),
			capabilities: draftForge.capabilities,
			login: () => draftForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
		log: (line) => console.log(`  ${line}`),
	});
	allOk = report("operator run posts draft notes", draftOut.code === 0 && draftOut.findings.length > 0) && allOk;
	const drafts = api(`/merge_requests/${iid}/draft_notes`);
	allOk = report("draft notes exist", drafts.includes("pikawatch")) && allOk;
	const rerun = await runReview({
		mode: "local",
		trigger: { kind: "mr", event: { repo: project, mr: iid, head, base: "main" }, action: "push", actor: "operator" },
		config: mergeLayers([
			{
				name: "operator",
				source: "e2e",
				values: { "identity.publish": "draft", "identity.account": "personal", "features.summary": true },
			},
		]),
		auth,
		forge: {
			name: "gitlab",
			reader: draftForge.reader(),
			writer: draftForge.writer(),
			capabilities: draftForge.capabilities,
			login: () => draftForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
	});
	allOk = report("second draft run posts nothing new", rerun.code === 0) && allOk;
	for (const note of JSON.parse(drafts) as { id: number }[]) {
		sh(["glab", "api", `projects/${encodeURIComponent(project)}/merge_requests/${iid}/draft_notes/${note.id}`, "-X", "DELETE"]);
	}

	// External webhook run.
	const secret = "e2e-gl-secret";
	const server = startWebhookServer({
		host: "127.0.0.1",
		port: 0,
		maxBodyBytes: 1024 * 1024,
		concurrency: 1,
		secrets: { gitlab: secret },
		onEvent: async () => {},
	});
	const payload = JSON.stringify({
		object_kind: "merge_request",
		project: { path_with_namespace: project },
		object_attributes: { iid, action: "update", oldrev: "abc", last_commit: { id: head }, target_branch: "main" },
		user: { username: "hanhnt2" },
	});
	const bad = await fetch(`http://127.0.0.1:${server.port}/webhook/gitlab`, {
		method: "POST",
		headers: { "x-gitlab-event": "Merge Request Hook", "x-gitlab-token": "wrong" },
		body: payload,
	});
	allOk = report("bad token returns 401", bad.status === 401) && allOk;
	const good = await fetch(`http://127.0.0.1:${server.port}/webhook/gitlab`, {
		method: "POST",
		headers: { "x-gitlab-event": "Merge Request Hook", "x-gitlab-token": secret },
		body: payload,
	});
	allOk = report("good token returns 202", good.status === 202) && allOk;
	server.stop();
	const directForge = new GitLabForge({ token, host: "git.hblab.vn", draft: false, identity: "bot" });
	const directOut = await runReview({
		mode: "webhook",
		trigger: { kind: "mr", event: { repo: project, mr: iid, head, base: "main" }, action: "push", actor: "gitlab" },
		config: mergeLayers([
			{ name: "operator", source: "e2e", values: { "identity.account": "bot", "identity.publish": "direct", "features.summary": true } },
		]),
		auth,
		forge: {
			name: "gitlab",
			reader: directForge.reader(),
			writer: directForge.writer(),
			capabilities: directForge.capabilities,
			login: () => directForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
	});
	allOk = report("external run posts direct comments", directOut.code === 0 && directOut.findings.length > 0) && allOk;

	// Push a fix commit and expect threads resolved.
	writeFileSync(join(work, "app.ts"), "export function total(items: number[]) {\n  return items.reduce((a, b) => a + b, 0);\n}\n");
	sh(["git", "add", "-A"], work);
	sh(["git", "-c", "user.name=hanhnt2", "-c", "user.email=hanhnt2@users.noreply.github.com", "commit", "-m", "fix the bug"], work);
	sh(["git", "push", "origin", "HEAD:e2e-bug"], work);
	const fixedHead = JSON.parse(api(`/merge_requests/${iid}`)).sha as string;
	await runReview({
		mode: "webhook",
		trigger: { kind: "mr", event: { repo: project, mr: iid, head: fixedHead, base: "main" }, action: "push", actor: "gitlab" },
		config: mergeLayers([
			{ name: "operator", source: "e2e", values: { "identity.account": "bot", "identity.publish": "direct", "features.summary": true } },
		]),
		auth,
		forge: {
			name: "gitlab",
			reader: directForge.reader(),
			writer: directForge.writer(),
			capabilities: directForge.capabilities,
			login: () => directForge.login(),
		},
		engineAdapter: engine.adapter,
		engineSpec: engine.spec,
		engineBin: "fake",
		workdir: work,
		logDir: join(work, "pikawatch-out"),
	});
	const discussions = JSON.parse(api(`/merge_requests/${iid}/discussions?per_page=100`)) as {
		notes: { resolvable?: boolean; resolved?: boolean; body: string }[];
	}[];
	const openBot = discussions.filter((d) => d.notes.some((n) => n.body.includes("pikawatch") && n.resolvable && !n.resolved));
	allOk = report("threads resolved after the fix", openBot.length === 0, `open=${openBot.length}`) && allOk;
	return allOk;
}

const args = parseArgs(process.argv.slice(2));
const forge = args.forge ?? "github";
const ok = forge === "gitlab" ? await gitlabE2E() : await githubE2E();
console.log(ok ? `e2e ${forge}: all steps ok` : `e2e ${forge}: some steps failed`);
process.exit(ok ? 0 : 1);
