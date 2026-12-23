import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewerEngine } from "../../adapters/engine/fake/reviewer.ts";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { FileStore } from "../../adapters/store/file-cache.ts";
import { reconcile } from "../../core/reconcile.ts";
import type { Deps, MrEvent } from "../../core/types.ts";
import { dedupe } from "../../ext/dedupe.ts";
import { verify } from "../../ext/verify.ts";

const TOKEN = "tok";
const diff = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,3 @@\n+const a = 1000;\n+pad: 12px;\n+console.log(x)\n";

async function run(cache: "ephemeral" | "persistent", marker = true) {
	const forge = new FakeForge(TOKEN);
	const persistent = new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-")));
	const deps = (): Deps => ({
		reader: forge.reader(),
		writer: forge.writer(TOKEN),
		store: cache === "persistent" ? persistent : new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-"))),
		engine: reviewerEngine(),
		hooks: [verify, dedupe],
		context: { commits: [] },
		headFile: async () => null,
		marker,
	});
	const ev = (head: string): MrEvent => ({ repo: "r", mr: 1, head, base: "b" });

	forge.diffs.set("h0", diff);
	forge.setHead(ev("h0"), "h0");
	await reconcile(ev("h0"), deps());
	const firstPost = forge.comments.length;
	forge.comments[0].open = false;
	forge.comments[0].resolvedBy = "alice";
	let reposted = 0;
	for (const head of ["h1", "h2", "h3"]) {
		forge.diffs.set(head, diff);
		forge.setHead(ev(head), head);
		const before = forge.comments.length;
		await reconcile(ev(head), deps());
		reposted += forge.comments.length - before;
	}
	return { cache, marker, firstPost, repostedAfterHumanResolve: reposted };
}

test("a human-resolved comment is not posted again, with or without cache and markers", async () => {
	const persistent = await run("persistent");
	const ephemeral = await run("ephemeral");
	const noMarker = await run("ephemeral", false);
	expect(persistent.firstPost).toBeGreaterThan(0);
	expect(persistent.repostedAfterHumanResolve).toBe(0);
	expect(ephemeral.repostedAfterHumanResolve).toBe(0);
	// Without markers an empty cache cannot see the closed comment; this is the documented cost.
	expect(noMarker.repostedAfterHumanResolve).toBeGreaterThan(0);
	console.log(JSON.stringify([persistent, ephemeral, noMarker]));
});
