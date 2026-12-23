import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { MrEvent } from "../../core/types.ts";
import type { GitSource } from "../types.ts";

export interface RunDirs {
	id: string;
	root: string;
	wt: string;
	wtVerify: string;
	wtWrite: string;
}

export interface GitOptions {
	remoteUrl: string;
	token?: string;
	refPrefix: "pull" | "merge-requests";
	cacheDir?: string;
	runsDir?: string;
}

export const ENGINE_CONFIG_PATHS: Record<string, string[]> = {
	pi: ["AGENTS.md", "AGENTS.override.md", "CLAUDE.md", ".pi", ".agents"],
	"claude-code": [
		".claude",
		".mcp.json",
		".claude.json",
		".gitmodules",
		".ripgreprc",
		"CLAUDE.md",
		"CLAUDE.local.md",
		"AGENTS.md",
		".husky",
	],
};

/** Builds the environment that passes the token to git without putting it in argv or config files. */
export function gitEnv(token?: string, base: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {
		PATH: base.PATH ?? "/usr/bin:/bin",
		HOME: base.HOME ?? homedir(),
		GIT_TERMINAL_PROMPT: "0",
		...(base.GIT_SSL_CAINFO ? { GIT_SSL_CAINFO: base.GIT_SSL_CAINFO } : {}),
	};
	if (token) {
		const auth = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
		env.GIT_CONFIG_COUNT = "1";
		env.GIT_CONFIG_KEY_0 = "http.extraHeader";
		env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${auth}`;
	}
	return env;
}

export async function runGit(
	args: string[],
	options: { cwd?: string; token?: string; env?: Record<string, string> } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
	const proc = Bun.spawn(["git", ...args], {
		cwd: options.cwd,
		env: gitEnv(options.token, options.env),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
	const code = await proc.exited;
	return { stdout, stderr, code };
}

function sha1(text: string): string {
	return createHash("sha1").update(text).digest("hex");
}

/** Bare mirror plus per-run worktrees. The only source of diff, commits and files for every forge. */
export class GitWorkspace implements GitSource {
	readonly mirror: string;
	readonly runsDir: string;
	private readonly remoteUrl: string;
	private readonly token?: string;
	private readonly refPrefix: "pull" | "merge-requests";
	private defaultSha?: string;
	private headShas = new Map<string, string>();

	constructor(options: GitOptions) {
		this.remoteUrl = options.remoteUrl;
		this.token = options.token;
		this.refPrefix = options.refPrefix;
		const cacheDir = options.cacheDir ?? join(homedir(), ".cache", "pikawatch", "mirrors");
		this.runsDir = options.runsDir ?? join(homedir(), ".cache", "pikawatch", "runs");
		mkdirSync(cacheDir, { recursive: true });
		mkdirSync(this.runsDir, { recursive: true });
		this.mirror = join(cacheDir, `${sha1(options.remoteUrl)}.git`);
	}

	async ensureMirror(): Promise<void> {
		if (!existsSync(this.mirror)) {
			const r = await runGit(["clone", "--bare", "--filter=blob:none", this.remoteUrl, this.mirror], { token: this.token });
			if (r.code !== 0) throw new Error(`git clone failed: ${r.stderr.trim()}`);
		} else {
			const r = await runGit(["fetch", "--prune", "origin", "+refs/heads/*:refs/heads/*"], { cwd: this.mirror, token: this.token });
			if (r.code !== 0) throw new Error(`git fetch failed: ${r.stderr.trim()}`);
		}
	}

	async syncDefaultBranch(branch = "main"): Promise<string> {
		await this.ensureMirror();
		await runGit(["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { cwd: this.mirror, token: this.token });
		const r = await runGit(["rev-parse", `refs/remotes/origin/${branch}`], { cwd: this.mirror });
		if (r.code !== 0) throw new Error(`default branch ${branch} not found`);
		this.defaultSha = r.stdout.trim();
		return this.defaultSha;
	}

	async fetchMr(ev: MrEvent): Promise<string> {
		await this.ensureMirror();
		const ref = `refs/${this.refPrefix}/${ev.mr}/head`;
		const local = `refs/pikawatch/mr/${ev.mr}`;
		const r = await runGit(["fetch", "origin", `+${ref}:${local}`], { cwd: this.mirror, token: this.token });
		if (r.code !== 0) throw new Error(`git fetch ${ref} failed: ${r.stderr.trim()}`);
		const sha = (await runGit(["rev-parse", local], { cwd: this.mirror })).stdout.trim();
		this.headShas.set(`${ev.repo}#${ev.mr}`, sha);
		await runGit(["fetch", "origin", `+${ev.base}:refs/pikawatch/base/${ev.mr}`], { cwd: this.mirror, token: this.token });
		return sha;
	}

	private async mergeBase(ev: MrEvent): Promise<string> {
		await this.fetchMr(ev);
		const baseRef = `refs/pikawatch/base/${ev.mr}`;
		const headRef = `refs/pikawatch/mr/${ev.mr}`;
		const r = await runGit(["merge-base", baseRef, headRef], { cwd: this.mirror });
		if (r.code !== 0) throw new Error(`merge-base failed: ${r.stderr.trim()}`);
		return r.stdout.trim();
	}

	async diff(ev: MrEvent): Promise<string> {
		const base = await this.mergeBase(ev);
		const head = this.headShas.get(`${ev.repo}#${ev.mr}`) ?? "HEAD";
		const r = await runGit(
			["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "-U3", base, head],
			{ cwd: this.mirror },
		);
		if (r.code !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
		return r.stdout;
	}

	async commits(ev: MrEvent, limit: number): Promise<{ sha: string; message: string }[]> {
		const base = await this.mergeBase(ev);
		const head = this.headShas.get(`${ev.repo}#${ev.mr}`) ?? "HEAD";
		const r = await runGit(["log", `-n${limit}`, "--format=%H%x00%B%x1e", `${base}..${head}`], { cwd: this.mirror });
		if (r.code !== 0) return [];
		return r.stdout
			.split("\x1e")
			.map((chunk) => chunk.trim())
			.filter(Boolean)
			.map((chunk) => {
				const [sha, ...rest] = chunk.split("\x00");
				return { sha, message: rest.join("\x00").trim() };
			});
	}

	async headFile(ev: MrEvent, path: string): Promise<string | null> {
		const head = this.headShas.get(`${ev.repo}#${ev.mr}`);
		if (!head) return null;
		const r = await runGit(["show", `${head}:${path}`], { cwd: this.mirror });
		return r.code === 0 ? r.stdout : null;
	}

	async defaultBranchFile(path: string): Promise<string | null> {
		if (!this.defaultSha) await this.syncDefaultBranch();
		const r = await runGit(["show", `${this.defaultSha}:${path}`], { cwd: this.mirror });
		return r.code === 0 ? r.stdout : null;
	}

	async isAncestor(older: string, newer: string): Promise<boolean> {
		const r = await runGit(["merge-base", "--is-ancestor", older, newer], { cwd: this.mirror });
		return r.code === 0;
	}

	async diffBetween(older: string, newer: string): Promise<string> {
		const r = await runGit(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "-U3", older, newer], { cwd: this.mirror });
		return r.code === 0 ? r.stdout : "";
	}

	/** Creates the three worktrees a run uses: engine read-only, verify, and Steward write. */
	async createWorktrees(ev: MrEvent, id: string): Promise<RunDirs> {
		await this.fetchMr(ev);
		const root = join(this.runsDir, id);
		rmSync(root, { recursive: true, force: true });
		mkdirSync(root, { recursive: true });
		const dirs: RunDirs = { id, root, wt: join(root, "wt"), wtVerify: join(root, "wt-verify"), wtWrite: join(root, "wt-write") };
		const head = this.headShas.get(`${ev.repo}#${ev.mr}`) ?? "HEAD";
		for (const dir of [dirs.wt, dirs.wtVerify, dirs.wtWrite]) {
			const r = await runGit(["worktree", "add", "--detach", "--force", dir, head], { cwd: this.mirror });
			if (r.code !== 0) throw new Error(`worktree add failed: ${r.stderr.trim()}`);
		}
		return dirs;
	}

	async removeWorktrees(dirs: RunDirs): Promise<void> {
		for (const dir of [dirs.wt, dirs.wtVerify, dirs.wtWrite]) {
			await runGit(["worktree", "remove", "--force", dir], { cwd: this.mirror });
		}
		rmSync(dirs.root, { recursive: true, force: true });
		await runGit(["worktree", "prune"], { cwd: this.mirror });
	}

	/** Replaces every engine config path with the default branch version, or deletes it when missing there. */
	async restoreEngineConfig(worktree: string, paths: string[]): Promise<void> {
		for (const path of paths) {
			const full = join(worktree, path);
			const content = await this.defaultBranchFile(path);
			if (content === null) {
				rmSync(full, { recursive: true, force: true });
				continue;
			}
			mkdirSync(dirname(full), { recursive: true });
			writeFileSync(full, content);
		}
	}

	/** Applies a patch inside an explicit worktree without letting repository hooks run. */
	async applyPatch(worktree: string, patch: string): Promise<{ ok: boolean; output: string }> {
		const patchFile = join(dirname(worktree), `patch-${Date.now()}.diff`);
		writeFileSync(patchFile, patch);
		const r = await runGit([
			"--git-dir",
			this.mirror,
			"--work-tree",
			worktree,
			"-c",
			"core.fsmonitor=false",
			"-c",
			"core.hooksPath=/dev/null",
			"apply",
			"--check",
			patchFile,
		]);
		if (r.code !== 0) return { ok: false, output: r.stderr };
		const applied = await runGit([
			"--git-dir",
			this.mirror,
			"--work-tree",
			worktree,
			"-c",
			"core.fsmonitor=false",
			"-c",
			"core.hooksPath=/dev/null",
			"apply",
			patchFile,
		]);
		return { ok: applied.code === 0, output: applied.stderr };
	}

	/** Computes the diff of a writable worktree after an engine wrote into it. */
	async worktreeDiff(worktree: string): Promise<string> {
		const r = await runGit([
			"--git-dir",
			this.mirror,
			"--work-tree",
			worktree,
			"-c",
			"core.fsmonitor=false",
			"-c",
			"core.hooksPath=/dev/null",
			"diff",
			"--no-color",
		]);
		return r.code === 0 ? r.stdout : "";
	}

	async commitWorktree(worktree: string, message: string, trailers: string[], author?: string): Promise<string> {
		const body = [message, "", ...trailers].join("\n");
		const args = ["--git-dir", this.mirror, "--work-tree", worktree, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
		if (author) args.push("-c", `user.name=${author}`, "-c", `user.email=${author}@users.noreply.github.com`);
		await runGit([...args, "add", "-A"]);
		const r = await runGit([...args, "commit", "-m", body]);
		if (r.code !== 0) throw new Error(`git commit failed: ${r.stderr.trim()}`);
		return (await runGit([...args, "rev-parse", "HEAD"])).stdout.trim();
	}

	/** Pushes a branch without force. Never called on a protected branch by callers. */
	async pushBranch(worktree: string, branch: string): Promise<void> {
		const r = await runGit(["--git-dir", this.mirror, "--work-tree", worktree, "push", "origin", `HEAD:refs/heads/${branch}`], {
			token: this.token,
		});
		if (r.code !== 0) throw new Error(`git push failed: ${r.stderr.trim()}`);
	}

	readFile(worktree: string, path: string): string | null {
		const full = join(worktree, path);
		if (!existsSync(full)) return null;
		return readFileSync(full, "utf8");
	}
}
