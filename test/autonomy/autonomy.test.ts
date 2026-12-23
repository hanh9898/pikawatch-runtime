import { expect, test } from "bun:test";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { autonomyActive, type GateInput, gatedWriter, gates, revertAfterMerge } from "../../app/autonomy.ts";
import type { MrEvent } from "../../core/types.ts";

const EV: MrEvent = { repo: "r/x", mr: 1, head: "h0", base: "b" };
const DIFF = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,1 @@\n+const a = 1;\n";

function input(overrides: Partial<GateInput> = {}): GateInput {
	return {
		ev: EV,
		diff: DIFF,
		level: "merge",
		config: {
			"autonomy.level": "merge",
			"autonomy.blockSeverity": "major",
			"autonomy.sensitivePaths": "block",
			"autonomy.secondEngine": true,
		},
		authorCanPush: true,
		isFork: false,
		checks: [{ name: "ci", required: true, state: "success" }],
		verifyOk: true,
		patchKeepsVerify: true,
		openFindings: [],
		secondEngineOk: true,
		sensitivePaths: ["infra/**"],
		operatorSensitivePaths: ["infra/**"],
		...overrides,
	};
}

function actionCounts(forge: FakeForge): number {
	return forge.pushes.length + forge.approvals + forge.merges;
}

test("each red gate alone allows zero push, approve or merge", async () => {
	const reds: Partial<GateInput>[] = [
		{ authorCanPush: false },
		{ isFork: true },
		{ checks: [{ name: "ci", required: true, state: "failure" }] },
		{ checks: [] },
		{ verifyOk: false },
		{ patchKeepsVerify: false },
		{
			openFindings: [
				{ path: "f.ts", range: { start: 1, end: 1 }, scope: "line", body: "bad", evidence: "const a = 1;", ext: { severity: "major" } },
			],
		},
		{ secondEngineOk: null },
		{ secondEngineOk: false },
		{ sensitivePaths: ["f.ts"] },
		{ operatorSensitivePaths: [] },
	];
	for (const red of reds) {
		const forge = new FakeForge("tok");
		const result = gates(input(red));
		expect(result.ok).toBe(false);
		const writer = gatedWriter(forge.writer("tok"), {
			ev: EV,
			head: EV.head,
			level: "merge",
			result,
			defaultBranch: "main",
			isProtected: async () => false,
		});
		await expect(writer.push(EV, { patch: "", branch: "feature", message: "x" })).rejects.toThrow();
		await expect(writer.approve(EV)).rejects.toThrow();
		await expect(writer.merge(EV)).rejects.toThrow();
		expect(actionCounts(forge)).toBe(0);
	}
});

test("all six gates green allows merge at merge level", async () => {
	const forge = new FakeForge("tok");
	const result = gates(input());
	expect(result.ok).toBe(true);
	const writer = gatedWriter(forge.writer("tok"), {
		ev: EV,
		head: EV.head,
		level: "merge",
		result,
		defaultBranch: "main",
		isProtected: async () => false,
	});
	await writer.merge(EV);
	expect(forge.merges).toBe(1);
});

test("autonomy is inactive for a personal account, an off level, or a non-isolated sandbox", () => {
	expect(autonomyActive({ "features.autonomy": true, "autonomy.level": "merge" }, "personal", "isolated")).toBe(false);
	expect(autonomyActive({ "features.autonomy": true, "autonomy.level": "off" }, "bot", "isolated")).toBe(false);
	expect(autonomyActive({ "features.autonomy": true, "autonomy.level": "merge" }, "bot", "shared-login")).toBe(false);
	expect(autonomyActive({ "features.autonomy": true, "autonomy.level": "merge" }, "bot", "isolated")).toBe(true);
});

test("push refuses the default branch and protected branches, and any action after the head changes", async () => {
	const forge = new FakeForge("tok");
	const result = gates(input());
	const protectedBranches = new Set(["main", "release"]);
	const writer = gatedWriter(forge.writer("tok"), {
		ev: EV,
		head: EV.head,
		level: "merge",
		result,
		defaultBranch: "main",
		isProtected: async (branch) => protectedBranches.has(branch),
	});
	await expect(writer.push(EV, { patch: "", branch: "main", message: "x" })).rejects.toThrow("default branch");
	await expect(writer.push(EV, { patch: "", branch: "release", message: "x" })).rejects.toThrow("protected");
	await writer.push(EV, { patch: "", branch: "pikawatch/fix", message: "x" });
	expect(forge.pushes.length).toBe(1);
	const moved = { ...EV, head: "h1" };
	await expect(writer.merge(moved)).rejects.toThrow("head changed");
});

test("gated rules mode needs autonomy.evalSet and a passing eval", () => {
	const missing = gates(input({ config: { "autonomy.level": "merge", "autonomy.rules": "gated" } }));
	expect(missing.ok).toBe(false);
	const failing = gates(
		input({ config: { "autonomy.level": "merge", "autonomy.rules": "gated", "autonomy.evalSet": "set" }, evalSetOk: false }),
	);
	expect(failing.ok).toBe(false);
	const passing = gates(
		input({ config: { "autonomy.level": "merge", "autonomy.rules": "gated", "autonomy.evalSet": "set" }, evalSetOk: true }),
	);
	expect(passing.ok).toBe(true);
});

test("a red default branch pipeline after an automatic merge pushes a revert commit with an open merge request", async () => {
	const forge = new FakeForge("tok");
	const result = gates(input());
	const writer = gatedWriter(forge.writer("tok"), {
		ev: EV,
		head: EV.head,
		level: "merge",
		result,
		defaultBranch: "main",
		isProtected: async (branch) => branch === "main",
	});
	await revertAfterMerge(writer, EV, "abc123", "main");
	expect(forge.pushes.length).toBe(1);
	expect(forge.pushes[0].openMr?.title).toContain("Revert");
	expect(forge.pushes[0].branch).not.toBe("main");
});
