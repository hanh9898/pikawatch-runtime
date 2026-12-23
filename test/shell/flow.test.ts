import { expect, test } from "bun:test";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { choosePublishMode } from "../../app/run.ts";
import { nits } from "../../ext/nits.ts";
import { baseInput, runReview, scriptedAdapter, testConfig, testForge } from "./helpers.ts";

const TOKEN = "tok-secret";
const CLEAN_DIFF = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,1 @@\n+const clean = 1;\n";
const BUG_DIFF = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,2 @@\n+const a = 1000;\n+// TODO later\n";

function setup(diff = BUG_DIFF) {
	const forge = new FakeForge(TOKEN);
	const ev = { repo: "r/x", mr: 1, head: "h0", base: "b" };
	forge.diffs.set("h0", diff);
	forge.setHead(ev, "h0");
	return { forge, ev };
}

test("a clean diff posts no comment", async () => {
	const { forge, ev } = setup(CLEAN_DIFF);
	await runReview(
		baseInput(
			forge,
			{ kind: "mr", event: ev, action: "opened", actor: "alice" },
			{
				config: testConfig({ "features.summary": true }),
			},
		),
	);
	expect(forge.comments.length).toBe(0);
	expect(forge.statuses.filter((s) => s.state !== "pending").length).toBeLessThanOrEqual(1);
});

test("a personal account defaults to draft mode, a bot account to direct, and a forced draft wins", () => {
	const forge = new FakeForge(TOKEN);
	const adapter = testForge(forge);
	expect(choosePublishMode({ "identity.account": "personal" }, adapter, false)).toBe("draft");
	expect(choosePublishMode({}, adapter, false)).toBe("draft");
	expect(choosePublishMode({ "identity.account": "bot" }, adapter, false)).toBe("direct");
	expect(choosePublishMode({ "identity.account": "bot" }, adapter, true)).toBe("draft");
	expect(choosePublishMode({ "identity.publish": "direct" }, adapter, true)).toBe("direct");
});

test("nits drops info and minor findings only when posting directly", async () => {
	const plan = {
		post: [
			{ path: "f.ts", range: { start: 1, end: 1 }, scope: "line" as const, body: "nit", evidence: "x", ext: { severity: "minor" } },
			{ path: "f.ts", range: { start: 2, end: 2 }, scope: "line" as const, body: "real", evidence: "y", ext: { severity: "major" } },
		],
		resolve: [],
	};
	const ctx = {
		event: { repo: "r", mr: 1, head: "h", base: "b" },
		diff: BUG_DIFF,
		rules: "",
		published: [],
		resources: { publishMode: "direct" },
	};
	const direct = await nits.beforePublish?.(plan, ctx);
	expect(direct?.post.length).toBe(1);
	const draft = await nits.beforePublish?.(plan, { ...ctx, resources: { publishMode: "draft" } });
	expect(draft?.post.length).toBe(2);
});

test("a merge request over maxDiffLines lists the unreviewed files in the summary", async () => {
	const { forge, ev } = setup();
	const big = [
		"diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,0 +1,40 @@",
		...Array.from({ length: 40 }, (_, i) => `+const a${i} = ${i};`),
		"diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -1,0 +1,40 @@",
		...Array.from({ length: 40 }, (_, i) => `+const b${i} = ${i};`),
	].join("\n");
	forge.diffs.set("h0", big);
	const config = testConfig({ "features.summary": true, maxDiffLines: 50, "identity.account": "bot" });
	const output = await runReview(baseInput(forge, { kind: "mr", event: ev, action: "opened", actor: "alice" }, { config }));
	expect(output.summary ?? "").toContain("Not reviewed yet");
	const summaryComment = forge.comments.find((c) => c.body.includes("pikawatch summary"));
	expect(summaryComment?.body).toContain("Not reviewed yet");
});

test("two events on one merge request never post the same finding twice", async () => {
	const { forge, ev } = setup();
	const adapter = scriptedAdapter({
		review: {
			findings: [
				{
					path: "f.ts",
					range: { start: 1, end: 1 },
					scope: "line",
					body: "magic number",
					evidence: "const a = 1000;",
					ext: { severity: "major", kind: "defect" },
				},
			],
		},
	});
	const config = testConfig({ "identity.account": "bot" });
	const first = await runReview(
		baseInput(forge, { kind: "mr", event: ev, action: "opened", actor: "alice" }, { engineAdapter: adapter, config }),
	);
	const second = await runReview(
		baseInput(forge, { kind: "mr", event: ev, action: "opened", actor: "alice" }, { engineAdapter: adapter, config }),
	);
	expect(first.code).toBe(0);
	expect(second.code).toBe(0);
	const findings = forge.comments.filter((c) => c.body.includes("magic number"));
	expect(findings.length).toBe(1);
});

test("a run with no forge writer call in diff mode keeps the evidence rule", async () => {
	const { forge, ev } = setup();
	const diff = BUG_DIFF;
	const output = await runReview(
		baseInput(
			forge,
			{ kind: "mr", event: ev, action: "push", actor: "local" },
			{
				diffOverride: diff,
				engineAdapter: scriptedAdapter({
					review: {
						findings: [
							{ path: "f.ts", range: { start: 1, end: 1 }, scope: "line", body: "invented", evidence: "not in the diff" },
							{ path: "f.ts", range: { start: 1, end: 1 }, scope: "line", body: "real", evidence: "const a = 1000;" },
						],
					},
				}),
			},
		),
	);
	expect(output.findings.length).toBe(1);
	expect(output.findings[0].body).toBe("real");
	expect(forge.writes).toBe(0);
});
