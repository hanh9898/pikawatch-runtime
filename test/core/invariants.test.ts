import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { FileStore } from "../../adapters/store/file-cache.ts";
import { findEvidence } from "../../core/evidence.ts";
import { keyOf, markerDataOf, mergeDescription, parseMarker, withMarker } from "../../core/marker.ts";
import { reconcile } from "../../core/reconcile.ts";
import { loadRules } from "../../core/rules.ts";
import type { Deps, Finding, Hooks, MrEvent } from "../../core/types.ts";

const TOKEN = "tok";
const DIFF = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,2 +1,3 @@\n const a = 1;\n+const added = 1000;\n const b = 2;\n";

function finding(evidence: string, path = "f.ts", start = 2, scope: Finding["scope"] = "line"): Finding {
	return { path, range: { start, end: start }, scope, body: "problem here", evidence };
}

function depsFor(forge: FakeForge, engineFindings: Finding[], overrides: Partial<Deps> = {}): Deps {
	return {
		reader: forge.reader(),
		writer: forge.writer(TOKEN),
		store: new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-"))),
		engine: async () => ({ findings: engineFindings }),
		hooks: [],
		context: { commits: [] },
		headFile: async () => null,
		...overrides,
	};
}

function setup(): { forge: FakeForge; ev: MrEvent } {
	const forge = new FakeForge(TOKEN);
	const ev: MrEvent = { repo: "r", mr: 1, head: "h0", base: "b" };
	forge.diffs.set(ev.head, DIFF);
	forge.setHead(ev, ev.head);
	return { forge, ev };
}

test("evidence is found from diff, head file, verify output, CI log and CI artifact", async () => {
	const sources = {
		diff: DIFF,
		headFile: async (path: string) => (path === "f.ts" ? "line one\nconst added = 1000;\nother" : null),
		verify: [{ name: "unit", exitCode: 1, output: "AssertionError: expected 1 to be 2" }],
		ciLog: "build failed: error TS2304",
		ciArtifacts: { "report.txt": "coverage dropped to 41%" },
	};
	expect(await findEvidence(finding("const added = 1000;"), sources)).toBe("diff");
	expect(await findEvidence(finding("other", "f.ts", 3, "file"), sources)).toBe("head");
	expect(await findEvidence(finding("AssertionError: expected 1 to be 2", "f.ts", 1, "file"), sources)).toBe("verify:unit");
	expect(await findEvidence(finding("error TS2304", "f.ts", 1, "file"), sources)).toBe("ci:log");
	expect(await findEvidence(finding("coverage dropped to 41%", "f.ts", 1, "file"), sources)).toBe("ci:artifact:report.txt");
	expect(await findEvidence(finding("invented quote"), sources)).toBeNull();
	expect(await findEvidence(finding("   "), sources)).toBeNull();
	// MR scope only accepts a quote inside the diff of its own path.
	expect(await findEvidence(finding("error TS2304", "f.ts", 1, "file"), { ...sources, ciLog: "" })).toBeNull();
	expect(await findEvidence(finding("AssertionError", "other.ts", 1, "mr"), sources)).toBeNull();
});

test("multi-line quotes match across diff markers and whitespace", async () => {
	const quote = "const a = 1;\nconst added = 1000;";
	expect(await findEvidence(finding(quote, "f.ts", 1, "file"), { diff: DIFF })).toBe("diff");
});

test("a hook that adds a finding without evidence is blocked", async () => {
	const { forge, ev } = setup();
	const inject: Hooks = {
		name: "inject",
		afterEngine: (findings) => [...findings, finding("totally invented", "f.ts", 2)],
	};
	await reconcile(ev, depsFor(forge, [finding("const added = 1000;")], { hooks: [inject] }));
	expect(forge.comments.length).toBe(1);
	expect(forge.comments[0].body).toContain("problem here");
});

test("a marker written by someone else is ignored", async () => {
	const { forge, ev } = setup();
	const f = finding("const added = 1000;");
	const key = keyOf(f);
	forge.comments.push({
		id: "human1",
		thread: "t9",
		author: "mallory",
		body: withMarker("fake comment", key, markerDataOf(key, "h0", f)),
		path: "f.ts",
		line: 2,
		open: true,
		via: "direct-http",
		kind: "finding",
		createdAt: new Date().toISOString(),
		url: "https://forge.test/comment/human1",
	});
	await reconcile(ev, depsFor(forge, [f]));
	expect(forge.comments.filter((c) => c.via === "core").length).toBe(1);
});

test("mergeDescription only changes the marked region", () => {
	const current = "Author text\n\n<!-- pikawatch:description:start -->\nold\n<!-- pikawatch:description:end -->\nmore author text";
	const merged = mergeDescription(current, "new body");
	expect(merged).toBe(
		"Author text\n\n<!-- pikawatch:description:start -->\nnew body\n<!-- pikawatch:description:end -->\nmore author text",
	);
	expect(mergeDescription("only author text", "new")).toBe(
		"only author text\n\n<!-- pikawatch:description:start -->\nnew\n<!-- pikawatch:description:end -->",
	);
	expect(() => mergeDescription("<!-- pikawatch:description:start -->\nx", "new")).toThrow();
	expect(() =>
		mergeDescription(
			"<!-- pikawatch:description:start -->\n<!-- pikawatch:description:end -->\n<!-- pikawatch:description:start -->\n<!-- pikawatch:description:end -->",
			"new",
		),
	).toThrow();
});

test("markers are only read at the end of the body", () => {
	const f = finding("const added = 1000;");
	const body = withMarker("hello", "abc", markerDataOf("abc", "h0", f));
	const parsed = parseMarker(body);
	expect(parsed?.key).toBe("abc");
	expect(parsed?.data?.q).toBe(f.evidence);
	expect(parseMarker(`<!-- pikawatch:abc -->\nmore text`)).toBeNull();
});

test("with every extension off, the three core invariants still hold", async () => {
	const forge = new FakeForge(TOKEN);
	const store = new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-")));
	const deps = depsFor(forge, [finding("const added = 1000;"), finding("const added = 1000;")], { store });
	const ev: MrEvent = { repo: "r", mr: 1, head: "h0", base: "b" };
	forge.diffs.set(ev.head, DIFF);
	forge.setHead(ev, ev.head);
	await reconcile(ev, deps);
	await reconcile(ev, deps);
	expect(forge.comments.length).toBe(1);
	// A new head with the quote gone resolves the stale comment.
	const ev2: MrEvent = { repo: "r", mr: 1, head: "h1", base: "b" };
	forge.diffs.set(ev2.head, "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,1 +1,2 @@\n const a = 1;\n+const clean = 2;\n");
	forge.setHead(ev2, ev2.head);
	await reconcile(ev2, depsFor(forge, [], { store }));
	expect(forge.comments[0].open).toBe(true);
});

test("rule loader merges packs, organization, root and directory rules in order", async () => {
	const files = new Map<string, string>([
		["AGENTS.md", "root rule"],
		["src/AGENTS.md", "src rule"],
		["src/deep/AGENTS.md", "deep rule"],
	]);
	const reader = { defaultBranchFile: async (_repo: string, path: string) => files.get(path) ?? null };
	const rules = await loadRules(reader, { repo: "r", mr: 1, head: "h", base: "b" }, ["src/deep/a.ts"], {
		packs: [{ source: "pack-a", text: "pack rule" }],
		org: "org rule",
	});
	const order = ["pack rule", "org rule", "root rule", "src rule", "deep rule"].map((text) => rules.indexOf(text));
	expect(order.every((index) => index >= 0)).toBe(true);
	expect([...order].sort((a, b) => a - b)).toEqual(order);
	expect(rules).toContain("Later parts override earlier parts.");
});
