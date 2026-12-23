import { expect, test } from "bun:test";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { labelsToAdd, labelsToRemove } from "../../ext/labels.ts";
import { previewRules } from "../../ext/rules-preview.ts";
import { verifyV01 } from "../fixtures/extensions/verify-0.1.ts";
import { baseInput, runReview, scriptedAdapter, testConfig } from "../shell/helpers.ts";

const DIFF = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,2 @@\n+const a = 1000;\n+// TODO later\n";

test("labels outside labels.allowed are never added, and only bot-added labels are removed", () => {
	expect(labelsToAdd(["security", "bug", "security", "enhancement"], ["security", "enhancement"])).toEqual(["security", "enhancement"]);
	expect(labelsToAdd(["bug"], [])).toEqual([]);
	expect(labelsToRemove(["security", "bug", "triaged"], ["security", "triaged"])).toEqual(["security", "triaged"]);
});

test("reproduce and mutation do not run on a fork", async () => {
	const forge = new FakeForge("tok");
	const ev = { repo: "r/x", mr: 1, head: "h0", base: "b" };
	forge.diffs.set("h0", DIFF);
	forge.setHead(ev, "h0");
	forge.mergeRequests.set("r/x#1", { author: "alice", isFork: true });
	forge.pushable.add("alice");
	let engineCalls = 0;
	const adapter = scriptedAdapter({ review: { findings: [] } });
	const original = adapter.run.bind(adapter);
	adapter.run = async (task, spec) => {
		engineCalls++;
		return original(task, spec);
	};
	await runReview(
		baseInput(
			forge,
			{ kind: "mr", event: ev, action: "opened", actor: "alice" },
			{
				config: testConfig({ "features.reproduce": true, "features.mutation": true, "verify.commands": [{ name: "t", run: "exit 1" }] }),
				engineAdapter: adapter,
			},
		),
	);
	expect(engineCalls).toBe(1);
});

test("rules preview writes to no old merge request", async () => {
	const mrs = [
		{ ev: { repo: "r", mr: 1, head: "a", base: "b" }, diff: DIFF, commits: [] },
		{ ev: { repo: "r", mr: 2, head: "c", base: "b" }, diff: DIFF, commits: [] },
	];
	let calls = 0;
	const engine = async () => {
		calls++;
		return { findings: [] };
	};
	const result = await previewRules(mrs, "old rules", "new rules", engine);
	expect(result.mrs).toBe(2);
	expect(calls).toBe(4);
	expect(result.delta).toContain("base=0");
});

test("an extension written for 0.1 loads and runs without changes", async () => {
	const finding = { path: "f.ts", range: { start: 1, end: 1 }, scope: "line" as const, body: "b", evidence: "const a = 1000;" };
	const kept = await verifyV01.afterEngine?.([finding, { ...finding, evidence: "invented" }], {
		event: { repo: "r", mr: 1, head: "h", base: "b" },
		diff: DIFF,
		rules: "",
		published: [],
		resources: {},
	});
	expect(kept).toHaveLength(1);
});
