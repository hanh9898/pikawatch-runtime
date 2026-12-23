import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { signGithub } from "../../adapters/trigger/index.ts";
import { refuteFindings } from "../../app/refute.ts";
import { startWebhookServer } from "../../app/webhook-server.ts";
import { gate } from "../../ext/gate.ts";
import { baseInput, runReview, scriptedAdapter, testConfig } from "./helpers.ts";

const TOKEN = "tok-secret";
const DIFF = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,2 @@\n+const a = 1000;\n+// TODO later\n";

function setup() {
	const forge = new FakeForge(TOKEN);
	const ev = { repo: "r/x", mr: 1, head: "h0", base: "b" };
	forge.diffs.set("h0", DIFF);
	forge.setHead(ev, "h0");
	return { forge, ev };
}

test("webhook rejects a wrong signature or token, accepts the right one, and refuses to start without a secret", async () => {
	expect(() =>
		startWebhookServer({ host: "127.0.0.1", port: 0, maxBodyBytes: 1024, concurrency: 1, secrets: {}, onEvent: async () => {} }),
	).toThrow();
	const received: unknown[] = [];
	const firstEvent = Promise.withResolvers<void>();
	const server = startWebhookServer({
		host: "127.0.0.1",
		port: 0,
		maxBodyBytes: 1024 * 1024,
		concurrency: 1,
		secrets: { github: "s3cret", gitlab: "glsecret" },
		onEvent: async (e) => {
			received.push(e);
			firstEvent.resolve();
		},
	});
	const url = `http://127.0.0.1:${server.port}`;
	const payload = JSON.stringify({
		action: "opened",
		repository: { full_name: "o/r" },
		pull_request: { number: 4, head: { sha: "h" }, base: { sha: "b" }, user: { login: "alice" } },
	});
	try {
		const bad = await fetch(`${url}/webhook/github`, {
			method: "POST",
			headers: { "x-github-event": "pull_request", "x-hub-signature-256": "sha256=deadbeef" },
			body: payload,
		});
		expect(bad.status).toBe(401);
		const missing = await fetch(`${url}/webhook/github`, { method: "POST", headers: { "x-github-event": "pull_request" }, body: payload });
		expect(missing.status).toBe(401);
		const good = await fetch(`${url}/webhook/github`, {
			method: "POST",
			headers: { "x-github-event": "pull_request", "x-hub-signature-256": signGithub(payload, "s3cret") },
			body: payload,
		});
		expect(good.status).toBe(202);
		const badGl = await fetch(`${url}/webhook/gitlab`, {
			method: "POST",
			headers: { "x-gitlab-token": "wrong", "x-gitlab-event": "note" },
			body: "{}",
		});
		expect(badGl.status).toBe(401);
		await firstEvent.promise;
		expect(received.length).toBe(1);
		expect((await fetch(`${url}/healthz`)).status).toBe(200);
	} finally {
		server.stop();
	}
});

test("webhook queues events for the same merge request one at a time", async () => {
	let active = 0;
	let maxActive = 0;
	const done: string[] = [];
	const allDone = Promise.withResolvers<void>();
	const server = startWebhookServer({
		host: "127.0.0.1",
		port: 0,
		maxBodyBytes: 1024 * 1024,
		concurrency: 2,
		secrets: { github: "s3cret" },
		onEvent: async () => {
			active++;
			maxActive = Math.max(maxActive, active);
			await new Promise((resolve) => setTimeout(resolve, 20));
			done.push("x");
			active--;
			if (done.length === 3) allDone.resolve();
		},
	});
	const url = `http://127.0.0.1:${server.port}`;
	const payload = JSON.stringify({
		action: "opened",
		repository: { full_name: "o/r" },
		pull_request: { number: 9, head: { sha: "h" }, base: { sha: "b" }, user: { login: "alice" } },
	});
	try {
		for (let i = 0; i < 3; i++) {
			await fetch(`${url}/webhook/github`, {
				method: "POST",
				headers: { "x-github-event": "pull_request", "x-hub-signature-256": signGithub(payload, "s3cret") },
				body: payload,
			});
		}
		await allDone.promise;
		expect(done.length).toBe(3);
		expect(maxActive).toBe(1);
	} finally {
		server.stop();
	}
});

test("a command from an author outside commands.callers writes nothing", async () => {
	const { forge, ev } = setup();
	await runReview(
		baseInput(
			forge,
			{ kind: "command", event: ev, commentId: "c1", thread: "t1", author: "mallory", text: "/pikawatch review" },
			{ config: testConfig({ "commands.callers": "push" }) },
		),
	);
	expect(forge.comments.length).toBe(0);
});

test("verify commands do not run on a fork or for an author without push", async () => {
	const { forge, ev } = setup();
	forge.mergeRequests.set("r/x#1", { author: "alice", isFork: true });
	const marker = join(mkdtempSync(join(tmpdir(), "pikawatch-verify-")), "ran");
	const config = testConfig({
		"verify.commands": [{ name: "touch", run: `touch ${marker}` }],
	});
	await runReview(baseInput(forge, { kind: "mr", event: ev, action: "opened", actor: "alice" }, { config }));
	expect(existsSync(marker)).toBe(false);
	forge.mergeRequests.set("r/x#1", { author: "alice", isFork: false });
	await runReview(baseInput(forge, { kind: "mr", event: ev, action: "opened", actor: "alice" }, { config }));
	expect(existsSync(marker)).toBe(false);
});

test("a red verdict without an evidence-backed finding does not fail the gate; a verdict never makes it green", async () => {
	const forge = new FakeForge(TOKEN);
	const baseCtx = { event: { repo: "r", mr: 1, head: "h", base: "b" }, diff: DIFF, rules: "", published: [], resources: {} };
	const plan = { post: [], resolve: [] };
	const withoutFindings = await gate.beforePublish?.(
		{ ...plan },
		{
			...baseCtx,
			resources: { verdict: { block: true, findings: [] }, verifyOk: false, ciOk: false },
		},
	);
	expect(withoutFindings?.status).toBeUndefined();
	const withFinding = await gate.beforePublish?.(
		{ ...plan },
		{
			...baseCtx,
			resources: { verdict: { block: true, findings: [0] }, verifyOk: true, ciOk: true },
		},
	);
	expect(withFinding?.status?.state).toBe("failure");
	const greenAttempt = await gate.beforePublish?.(
		{ ...plan },
		{
			...baseCtx,
			resources: { verdict: { block: false, findings: [] }, verifyOk: false, ciOk: false },
		},
	);
	expect(greenAttempt?.status).toBeUndefined();
	const green = await gate.beforePublish?.(
		{ ...plan },
		{
			...baseCtx,
			resources: { verdict: { block: false, findings: [] }, verifyOk: true, ciOk: true },
		},
	);
	expect(green?.status?.state).toBe("success");
	void forge;
});

test("a refutation with an invented quote cannot remove a finding", async () => {
	const finding = { path: "f.ts", range: { start: 1, end: 1 }, scope: "line" as const, body: "problem", evidence: "const a = 1000;" };
	const runner = async () => ({ refuted: [{ index: 0, reason: "wrong", evidence: "this quote is invented" }] });
	const outcome = await refuteFindings([finding], { diff: DIFF, headFile: async () => null, runner });
	expect(outcome.kept.length).toBe(1);
	const realRunner = async () => ({ refuted: [{ index: 0, reason: "wrong", evidence: "// TODO later" }] });
	const dropped = await refuteFindings([finding], { diff: DIFF, headFile: async () => null, runner: realRunner });
	expect(dropped.kept.length).toBe(0);
});

test("the Backlog credential never appears in the prompt or the log", async () => {
	const { forge, ev } = setup();
	const secret = "backlog-secret-key-123456";
	const prompts: string[] = [];
	const adapter = scriptedAdapter({ review: { findings: [] } });
	const originalRun = adapter.run.bind(adapter);
	adapter.run = async (task, spec) => {
		prompts.push(task.prompt);
		return originalRun(task, spec);
	};
	const logDir = mkdtempSync(join(tmpdir(), "pikawatch-log-"));
	await runReview(
		baseInput(
			forge,
			{ kind: "mr", event: ev, action: "opened", actor: "alice" },
			{
				engineAdapter: adapter,
				logDir,
				auth: { tickets: { backlog: { apiKey: secret, host: "x.backlog.com" } } },
				config: testConfig({ "tickets.sources": ["forge"], "features.tickets": true }),
				secrets: [secret],
			},
		),
	);
	const logText = readdirSync(join(logDir, "logs"))
		.map((f) => readFileSync(join(logDir, "logs", f), "utf8"))
		.join("\n");
	expect(prompts.join("\n")).not.toContain(secret);
	expect(logText).not.toContain(secret);
});

test("the description verb keeps text outside the marker region", async () => {
	const { forge, ev } = setup();
	forge.descriptions.set("r/x#1", "Author text\n\n<!-- pikawatch:description:start -->\nold\n<!-- pikawatch:description:end -->\nFooter");
	const adapter = scriptedAdapter({ describe: { description: "new body" } });
	await runReview(
		baseInput(
			forge,
			{ kind: "command", event: ev, commentId: "c9", thread: "t9", author: "alice", text: "/pikawatch describe" },
			{
				engineAdapter: adapter,
				config: testConfig({ "commands.callers": "anyone", "describe.target": "description" }),
				auth: {},
			},
		),
	);
	const written = forge.descriptions.get("r/x#1") as string;
	expect(written).toContain("Author text");
	expect(written).toContain("new body");
	expect(written).toContain("Footer");
	expect(written).not.toContain("old");
});

test("Steward never pushes and never runs on a fork", async () => {
	const { forge, ev } = setup();
	forge.mergeRequests.set("r/x#1", { author: "alice", isFork: true });
	forge.pushable.add("alice");
	const config = testConfig({ "features.steward": true, "steward.tasks": ["fix"], "steward.scope": "all" });
	await runReview(
		baseInput(
			forge,
			{ kind: "mr", event: ev, action: "opened", actor: "alice" },
			{
				config,
				engineAdapter: scriptedAdapter({
					review: { findings: [] },
					patch: { patch: "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,1 @@\n+const fixed = 1;\n" },
				}),
			},
		),
	);
	expect(forge.pushes.length).toBe(0);
	// On a fork, no patch comment is posted either.
	expect(forge.comments.length).toBe(0);
});
