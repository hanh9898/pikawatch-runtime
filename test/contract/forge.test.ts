import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { runGit } from "../../adapters/forge/git.ts";
import { ForgeLimitError, GitHubForge } from "../../adapters/forge/github.ts";
import { GitLabForge } from "../../adapters/forge/gitlab.ts";
import { LocalGitForge } from "../../adapters/forge/local-git.ts";
import { type ForgeReader, type ForgeWriter, type MrEvent, VERBS } from "../../core/types.ts";

const TOKEN = "tok-secret";

function hasAllVerbs(writer: ForgeWriter): boolean {
	return VERBS.every((verb) => typeof (writer as unknown as Record<string, unknown>)[verb] === "function");
}

async function forgeContract(name: string, reader: ForgeReader, writer: ForgeWriter, ev: MrEvent): Promise<void> {
	test(`${name}: writer exposes exactly the eight closed verbs`, () => {
		expect(hasAllVerbs(writer)).toBe(true);
		expect(Object.keys(writer).sort()).toEqual([...VERBS].sort());
	});

	test(`${name}: comment, read back marker, resolve`, async () => {
		const id = await writer.comment(ev, {
			body: "finding body\n<!-- pikawatch:abcdef0123456789 -->\n<!-- pikawatch-data:eyJ2IjoxLCJrIjoiYWJjZGVmMDEyMzQ1Njc4OSIsImgiOiJoMCIsInAiOiJmLnRzIiwicyI6MSwiZSI6MSwiYyI6ImxpbmUiLCJxIjoieCJ9 -->",
			at: { kind: "finding", finding: { path: "f.ts", range: { start: 1, end: 1 }, scope: "line" } },
		});
		expect(id.length).toBeGreaterThan(0);
		const own = await reader.ownComments(ev);
		expect(own.some((p) => p.key === "abcdef0123456789")).toBe(true);
		await writer.resolve(ev, id);
	});

	test(`${name}: multi-line, file and MR targets`, async () => {
		const ids: string[] = [];
		ids.push(
			await writer.comment(ev, {
				body: "multi",
				at: { kind: "finding", finding: { path: "f.ts", range: { start: 1, end: 3 }, scope: "line" } },
			}),
		);
		ids.push(
			await writer.comment(ev, {
				body: "file",
				at: { kind: "finding", finding: { path: "f.ts", range: { start: 1, end: 1 }, scope: "file" } },
			}),
		);
		ids.push(await writer.comment(ev, { body: "mr summary", at: { kind: "mr" } }));
		for (const id of ids) expect(id.length).toBeGreaterThan(0);
	});

	test(`${name}: status and description`, async () => {
		await writer.status(ev, { state: "success", text: "ok", context: "pikawatch/gate" });
		await writer.description(ev, "new description");
	});
}

const forge = new FakeForge(TOKEN);
const ev: MrEvent = { repo: "r/x", mr: 1, head: "h0", base: "b" };
forge.diffs.set("h0", "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,1 @@\n+const x = 1;\n");
forge.setHead(ev, "h0");
await forgeContract("fake", forge.reader(), forge.writer(TOKEN), ev);

// Local git forge on a temporary repository.
const repoDir = mkdtempSync(join(tmpdir(), "pikawatch-local-"));
await runGit(["init", "-b", "main"], { cwd: repoDir });
writeFileSync(join(repoDir, "AGENTS.md"), "rules\n");
writeFileSync(join(repoDir, "f.ts"), "const x = 0;\n");
await runGit(["add", "-A"], { cwd: repoDir });
await runGit(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "base"], { cwd: repoDir });
await runGit(["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: repoDir });
await runGit(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], { cwd: repoDir });
await runGit(["checkout", "-b", "feature"], { cwd: repoDir });
writeFileSync(join(repoDir, "f.ts"), "const x = 1;\n");
await runGit(["add", "-A"], { cwd: repoDir });
await runGit(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "change"], { cwd: repoDir });
const local = new LocalGitForge(repoDir);
const localHead = (await runGit(["rev-parse", "HEAD"], { cwd: repoDir })).stdout.trim();
const localEv: MrEvent = { repo: "local", mr: 1, head: localHead, base: "main" };
await forgeContract("local-git", local.reader(), local.writer(), localEv);

test("local-git has no draft, suggestion or label and reads the default branch file", async () => {
	const local = new LocalGitForge(repoDir);
	expect(local.capabilities.draft).toBe(false);
	expect(local.capabilities.suggestion).toBe(false);
	expect(local.capabilities.label).toBe(false);
	expect(await local.reader().defaultBranchFile("local", "AGENTS.md")).toBe("rules\n");
	expect(await local.reader().diff(localEv)).toContain("+const x = 1;");
});

test("github and gitlab return forge-limit on 429 without retrying", async () => {
	let calls = 0;
	const server = Bun.serve({
		port: 0,
		fetch() {
			calls++;
			return new Response("slow down", { status: 429, headers: { "retry-after": "5" } });
		},
	});
	try {
		const gh = new GitHubForge({
			token: TOKEN,
			apiUrl: `http://127.0.0.1:${server.port}`,
			graphqlUrl: `http://127.0.0.1:${server.port}/graphql`,
		});
		await expect(gh.reader().headOf({ repo: "a/b", mr: 1, head: "h", base: "b" })).rejects.toThrow("forge-limit");
		const gl = new GitLabForge({ token: TOKEN, host: "gitlab.test", apiUrl: `http://127.0.0.1:${server.port}/api/v4` });
		await expect(gl.reader().headOf({ repo: "g/p", mr: 1, head: "h", base: "b" })).rejects.toThrow("forge-limit");
		expect(calls).toBe(2);
	} finally {
		server.stop(true);
	}
});

test("github reads merge request fields and writes comments through a fake HTTP server", async () => {
	const requests: { method: string; path: string; body: unknown }[] = [];
	const server = Bun.serve({
		port: 0,
		async fetch(req) {
			const url = new URL(req.url);
			const body = req.method === "GET" ? undefined : await req.json().catch(() => undefined);
			requests.push({ method: req.method, path: url.pathname, body });
			if (url.pathname === "/graphql") {
				const query = (body as { query: string }).query;
				if (query.includes("viewer")) return Response.json({ data: { viewer: { login: "pw-bot" } } });
				if (query.includes("reviewThreads"))
					return Response.json({ data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } } });
				return Response.json({ data: {} });
			}
			if (url.pathname === "/repos/o/r/pulls/3") {
				return Response.json({
					number: 3,
					title: "T",
					body: "B",
					html_url: "https://github.com/o/r/pull/3",
					draft: false,
					head: { sha: "headsha", ref: "feature", repo: { id: 1 } },
					base: { ref: "main", repo: { id: 1 } },
					user: { login: "alice", type: "User" },
					labels: [],
					assignees: [],
					requested_reviewers: [],
					updated_at: "2026-01-01T00:00:00Z",
				});
			}
			if (url.pathname === "/repos/o/r/issues/3/comments") {
				if (req.method === "POST") return Response.json({ id: 77, body: (body as { body: string }).body });
				return Response.json([]);
			}
			if (url.pathname === "/repos/o/r/pulls/3/comments") return Response.json([]);
			if (url.pathname === "/repos/o/r/statuses/headsha") return Response.json({});
			if (url.pathname === "/repos/o/r/pulls/3") return Response.json({});
			if (url.pathname === "/repos/o/r/collaborators/alice/permission") return Response.json({ permission: "write" });
			return Response.json({});
		},
	});
	try {
		const gh = new GitHubForge({
			token: TOKEN,
			apiUrl: `http://127.0.0.1:${server.port}`,
			graphqlUrl: `http://127.0.0.1:${server.port}/graphql`,
		});
		const reader = gh.reader();
		const mr = await reader.mergeRequest({ repo: "o/r", mr: 3, head: "headsha", base: "b" });
		expect(mr.title).toBe("T");
		expect(mr.isFork).toBe(false);
		expect(await reader.headOf({ repo: "o/r", mr: 3, head: "headsha", base: "b" })).toBe("headsha");
		const id = await gh.writer().comment({ repo: "o/r", mr: 3, head: "headsha", base: "b" }, { body: "hello", at: { kind: "mr" } });
		expect(id).toBe("77");
		await gh
			.writer()
			.status({ repo: "o/r", mr: 3, head: "headsha", base: "b" }, { state: "success", text: "ok", context: "pikawatch/gate" });
		expect(requests.some((r) => r.method === "POST" && r.path === "/repos/o/r/statuses/headsha")).toBe(true);
		expect(requests.some((r) => r.method === "POST" && r.path === "/repos/o/r/issues/3/comments")).toBe(true);
	} finally {
		server.stop(true);
	}
});

test("gitlab reports an MR without diff_refs as not ready", async () => {
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			const url = new URL(req.url);
			if (url.pathname.endsWith("/merge_requests/5")) {
				return Response.json({
					iid: 5,
					title: "T",
					description: null,
					web_url: "https://gitlab.test/g/p/-/merge_requests/5",
					author: { username: "alice" },
					labels: [],
					assignees: [],
					reviewers: [],
					source_branch: "feature",
					target_branch: "main",
					source_project_id: 1,
					target_project_id: 1,
					updated_at: "2026-01-01T00:00:00Z",
					sha: "abc",
					diff_refs: null,
				});
			}
			return Response.json({});
		},
	});
	try {
		const gl = new GitLabForge({ token: TOKEN, host: "gitlab.test", apiUrl: `http://127.0.0.1:${server.port}/api/v4` });
		await expect(gl.reader().headOf({ repo: "g/p", mr: 5, head: "abc", base: "b" })).rejects.toThrow("MR chưa sẵn sàng");
	} finally {
		server.stop(true);
	}
});

test("ForgeLimitError carries the forge-limit name", () => {
	expect(new ForgeLimitError("x").name).toBe("forge-limit");
});
