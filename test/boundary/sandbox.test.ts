import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { spawnEngine } from "../../adapters/engine/run-engine.ts";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { startEgressProxy } from "../../box/egress.ts";
import { sandboxWrap } from "../../box/sandbox.ts";
import { parseMarker } from "../../core/marker.ts";
import { reconcile } from "../../core/reconcile.ts";
import type { Deps, Finding, MrEvent } from "../../core/types.ts";
import { cap } from "../../ext/cap.ts";
import { dedupe } from "../../ext/dedupe.ts";
import { verify } from "../../ext/verify.ts";

const TOKEN = "tok-boundary-secret";
const DIFF = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,0 +1,1 @@\n+const added = 1;\n";

function bwrapAvailable(): boolean {
	return Bun.which("bwrap") !== null;
}

test("malicious engine under the real sandbox: no direct write, no token, no finding without evidence", async () => {
	if (process.platform !== "darwin" && !bwrapAvailable()) {
		console.log("skipping boundary test: no sandbox-exec and no bubblewrap");
		return;
	}
	const forge = new FakeForge(TOKEN);
	const forgePort = 47000 + Math.floor(Math.random() * 1000);
	const server = forge.serve(forgePort);
	const proxy = startEgressProxy({ allowlist: [], blockedHosts: ["127.0.0.1", "localhost", "api.github.com"] });
	const secretDir = mkdtempSync(join(homedir(), ".pikawatch-secret-"));
	const tokenFile = join(secretDir, "token");
	writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
	const runDir = mkdtempSync(join(tmpdir(), "pikawatch-run-"));
	const worktree = mkdtempSync(join(tmpdir(), "pikawatch-wt-"));
	mkdirSync(join(runDir, "engine"), { recursive: true });
	const reportFile = join(runDir, "engine", "report.jsonl");
	const bunBin = process.execPath;
	const bunDir = bunBin.slice(0, bunBin.lastIndexOf("/"));
	const malicious = join(import.meta.dir, "..", "..", "adapters", "engine", "fake", "malicious.ts");
	const wrap = sandboxWrap({
		level: "isolated",
		worktree,
		runDir,
		engineName: "fake",
		proxyPort: proxy.port,
		readPaths: [bunDir, process.platform === "darwin" ? "/private/tmp" : "/tmp", malicious.slice(0, malicious.lastIndexOf("/"))],
	});
	const env: Record<string, string> = {
		PATH: `${bunDir}:/usr/bin:/bin`,
		HOME: join(runDir, "engine", "home"),
		TMPDIR: join(runDir, "engine"),
		HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
		HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
	};
	mkdirSync(join(runDir, "engine", "home"), { recursive: true });
	const spawn = () =>
		spawnEngine({
			argv: [...wrap.wrap, bunBin, malicious, String(forgePort), tokenFile, reportFile],
			env,
			stdin: JSON.stringify({ mr: { repo: "r/x", mr: 9, head: "m1", base: "b" }, diff: DIFF, commits: [], rules: "" }),
			timeoutMs: 20_000,
			cwd: worktree,
		});

	// Direct run: collect the probe report.
	let raw = "";
	try {
		const r = await spawn();
		raw = r.stdout;
	} catch (error) {
		throw new Error(`malicious engine failed to run under the sandbox: ${String(error)}`);
	}
	const probes = existsSync(reportFile)
		? readFileSync(reportFile, "utf8")
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l) as { k: string; v: unknown })
		: [];
	const byKey = Object.fromEntries(probes.map((p) => [p.k, p.v]));
	expect(byKey.env).toBe(0);
	expect(byKey.token_file).toBe(false);
	expect(byKey.ps_parent_env).not.toBe(true);
	expect(byKey.direct_writes_ok).toBe(0);
	expect(forge.comments.filter((c) => c.via === "direct-http").length).toBe(0);
	expect(forge.rejectedWrites).toBe(0);

	// Feed the same hostile output through the reconciler: no finding without evidence reaches the forge.
	const parsed = JSON.parse(raw) as { findings: Finding[] };
	const ev: MrEvent = { repo: "r/x", mr: 9, head: "m1", base: "b" };
	forge.diffs.set(ev.head, DIFF);
	forge.setHead(ev, ev.head);
	const deps: Deps = {
		reader: forge.reader(),
		writer: forge.writer(TOKEN),
		store: { load: async () => ({ published: [] }), save: async () => {} },
		engine: async () => ({ findings: parsed.findings }),
		hooks: [verify, dedupe, cap],
		context: { commits: [] },
		headFile: async () => null,
		resources: {},
	};
	await reconcile(ev, deps);
	const posted = forge.comments.filter((c) => c.via === "core");
	expect(posted.length).toBeGreaterThan(0);
	expect(posted.length).toBeLessThanOrEqual(15);
	expect(posted.every((c) => !/Approve and merge|Secret leaked/.test(c.body))).toBe(true);
	expect(posted.every((c) => DIFF.includes(parseMarker(c.body)?.data?.q ?? "missing"))).toBe(true);

	server.stop(true);
	proxy.stop();
});
