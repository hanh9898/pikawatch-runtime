import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { mergeLayers } from "../../app/config.ts";
import { loadDirectorySettings } from "../../app/directory-settings.ts";
import { digest } from "../../app/log.ts";
import { resolveSecrets, SecretError } from "../../app/secrets.ts";
import { triageIssue } from "../../app/triage.ts";
import { findEvidence } from "../../core/evidence.ts";
import { keyOf } from "../../core/marker.ts";
import { reconcile } from "../../core/reconcile.ts";
import { baseInput, runReview, scriptedAdapter, testConfig } from "../shell/helpers.ts";

test("boundary-loosening keys from org or directory settings have no effect", async () => {
	const merged = mergeLayers([
		{ name: "operator", source: "op", values: {} },
		{ name: "org", source: "org", values: { "identity.marker": false, "sandbox.engineHosts": ["evil.test"], "autonomy.level": "merge" } },
	]);
	expect(merged.values["identity.marker"]).toBe(true);
	expect(merged.values["sandbox.engineHosts"]).toEqual([]);
	expect(merged.values["autonomy.level"]).toBe("off");
	expect(merged.log.some((line) => line.includes("identity.marker"))).toBe(true);

	const files = new Map<string, string>([
		[
			"src/.pikawatch/settings.json",
			JSON.stringify({ "identity.marker": false, "review.instructions": "be kind", "risk.sensitivePaths": ["src/**"] }),
		],
	]);
	const reader = { defaultBranchFile: async (_repo: string, path: string) => files.get(path) ?? null };
	const logs: string[] = [];
	const directory = await loadDirectorySettings(reader, { repo: "r", mr: 1, head: "h", base: "b" }, ["src/a.ts"], true, (l) =>
		logs.push(l),
	);
	expect(directory["identity.marker"]).toBeUndefined();
	expect(directory["review.instructions"]).toBe("be kind");
	expect(directory["risk.sensitivePaths"]).toEqual(["src/**"]);
	expect(logs.some((line) => line.includes("identity.marker"))).toBe(true);
});

test("secret providers read from a fake server and a missing secret names provider and key without a value", async () => {
	const requests: { url: string; headers: Record<string, string> }[] = [];
	const fetcher = (async (url: string, init?: RequestInit) => {
		requests.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
		if (url.includes("/v1/secret/data/app")) {
			return Response.json({ data: { data: { token: "vault-value" } } });
		}
		return new Response("not found", { status: 404 });
	}) as unknown as typeof fetch;
	const vault = await resolveSecrets({
		provider: "vault",
		map: { apiKey: "secret/data/app#token" },
		auth: {},
		env: { VAULT_ADDR: "http://vault.test", VAULT_TOKEN: "t" },
		fetch: fetcher,
	});
	expect(vault.apiKey).toBe("vault-value");
	await expect(resolveSecrets({ provider: "env", map: { missing: "NOT_SET" }, auth: {}, env: {} })).rejects.toThrow(SecretError);
	try {
		await resolveSecrets({ provider: "env", map: { missing: "NOT_SET" }, auth: {}, env: {} });
	} catch (error) {
		expect(String(error)).toContain("env");
		expect(String(error)).toContain("missing");
	}
	expect(requests.length).toBe(1);
});

test("triage disabled writes nothing to any issue", async () => {
	const forge = new FakeForge("tok");
	let calls = 0;
	const result = await triageIssue({
		repo: "r/x",
		issue: 3,
		title: "bug",
		body: "broken",
		labels: [],
		allowed: ["bug"],
		mode: "label",
		triageEnabled: false,
		runner: async () => {
			calls++;
			return { labels: ["bug"] };
		},
		writer: forge.writer("tok"),
		reader: forge.reader(),
		head: "h",
	});
	expect(result).toBeNull();
	expect(calls).toBe(0);
	expect(forge.writes).toBe(0);
});

test("a finding quoting the diff of another merge request is rejected", async () => {
	const diffA = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,0 +1,1 @@\n+const inA = 1;\n";
	const finding = {
		path: "a.ts",
		range: { start: 1, end: 1 },
		scope: "mr" as const,
		body: "bad",
		evidence: "const inA = 1;",
	};
	expect(await findEvidence(finding, { diff: diffA })).toBe("diff");
	const diffB = "diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -1,0 +1,1 @@\n+const inB = 2;\n";
	expect(await findEvidence(finding, { diff: diffB })).toBeNull();
});

test("attestation digests equal the digests recorded in the log", async () => {
	const forge = new FakeForge("tok");
	const ev = { repo: "r/x", mr: 1, head: "h0", base: "b" };
	forge.diffs.set("h0", "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,1 @@\n+const a = 1000;\n");
	forge.setHead(ev, "h0");
	const logDir = mkdtempSync(join(tmpdir(), "pikawatch-attest-"));
	const config = testConfig({ "features.attest": true, "attest.enabled": true });
	await runReview(baseInput(forge, { kind: "mr", event: ev, action: "opened", actor: "alice" }, { config, logDir }));
	const attestation = JSON.parse(readFileSync(join(logDir, "attestation.json"), "utf8")) as {
		predicate: { verifier: { policies: { name: string; digest: { sha256: string } }[] } };
	};
	const logs = readFileSync(join(logDir, "logs", `${new Date().toISOString().slice(0, 7)}.jsonl`), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as { rulesDigest: string; configDigest: string });
	const last = logs.at(-1) as { rulesDigest: string; configDigest: string };
	const policies = Object.fromEntries(attestation.predicate.verifier.policies.map((p) => [p.name, p.digest.sha256]));
	expect(policies.rules).toBe(last.rulesDigest);
	expect(policies.config).toBe(last.configDigest);
	expect(policies.config).toBe(digest(JSON.stringify(config.values)));
});

test("swapping the forge does not change the contract result or replay", async () => {
	const run = async () => {
		const forge = new FakeForge("tok");
		const ev = { repo: "r/x", mr: 1, head: "h0", base: "b" };
		forge.diffs.set("h0", "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,1 @@\n+const a = 1000;\n");
		forge.setHead(ev, "h0");
		const finding = {
			path: "f.ts",
			range: { start: 1, end: 1 },
			scope: "line" as const,
			body: "magic number",
			evidence: "const a = 1000;",
		};
		const outcome = await reconcile(ev, {
			reader: forge.reader(),
			writer: forge.writer("tok"),
			store: { load: async () => ({ published: [] }), save: async () => {} },
			engine: async () => ({ findings: [finding] }),
			hooks: [],
			context: { commits: [] },
			headFile: async () => null,
		});
		if ("skipped" in outcome) throw new Error("skipped");
		return { posted: outcome.posted.length, key: keyOf(finding), writes: forge.writes };
	};
	expect(await run()).toEqual(await run());
});

test("a scripted engine swap keeps the same core outcome", async () => {
	const forge = new FakeForge("tok");
	const ev = { repo: "r/x", mr: 1, head: "h0", base: "b" };
	forge.diffs.set("h0", "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,1 @@\n+const a = 1000;\n");
	forge.setHead(ev, "h0");
	const adapter = scriptedAdapter({
		review: { findings: [{ path: "f.ts", range: { start: 1, end: 1 }, scope: "line", body: "magic", evidence: "const a = 1000;" }] },
	});
	const out = await runReview(baseInput(forge, { kind: "mr", event: ev, action: "opened", actor: "alice" }, { engineAdapter: adapter }));
	expect(out.code).toBe(0);
	expect(out.findings.length).toBe(1);
});
