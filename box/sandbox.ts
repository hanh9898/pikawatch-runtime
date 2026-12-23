import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type IsolationLevel = "isolated" | "user" | "shared-login" | "none";

export interface SandboxOptions {
	level: IsolationLevel;
	worktree: string;
	runDir: string;
	mirror?: string;
	engineName: "pi" | "claude-code" | "fake" | string;
	proxyPort?: number;
	proxySocket?: string;
	writeWorktree?: string;
	readPaths?: string[];
	configDir?: string;
	stateDir?: string;
	/** When true, the real HOME is kept (Claude Code shared login). */
	sharedLogin?: boolean;
	log?: (line: string) => void;
}

export interface SandboxWrap {
	wrap: string[];
	env: Record<string, string>;
	draftOnly: boolean;
}

export function real(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

function engineReadPaths(engineName: string): string[] {
	const home = homedir();
	if (engineName === "pi") {
		return [join(home, ".pi", "agent", "bin"), join(home, ".pi", "agent", "install"), join(home, ".local", "share", "pi-node")].filter(
			(p) => existsSync(p),
		);
	}
	if (engineName === "claude-code") {
		const candidates = [join(home, ".local", "bin", "claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude"];
		for (const c of candidates) {
			if (existsSync(c)) {
				const realBin = real(c);
				return [realBin.slice(0, realBin.lastIndexOf("/"))];
			}
		}
	}
	return [];
}

/** macOS sandbox-exec profile: only the proxy port leaves the box; HOME is unreadable. */
export function macProfile(options: SandboxOptions): string {
	const home = real(homedir());
	const allowRead = [
		real(options.worktree),
		real(options.runDir),
		...(options.mirror ? [real(options.mirror)] : []),
		...engineReadPaths(options.engineName).map(real),
		...(options.readPaths ?? []).map(real),
	];
	const configDir = real(options.configDir ?? join(home, ".config", "pikawatch"));
	const stateDir = real(options.stateDir ?? join(home, ".local", "state", "pikawatch"));
	const writes = [`(subpath "${real(join(options.runDir, "engine"))}")`, `(literal "/dev/null")`];
	if (options.writeWorktree) writes.push(`(subpath "${real(options.writeWorktree)}")`);
	const lines = [
		"(version 1)",
		"(allow default)",
		`(deny network*)(allow network-outbound (remote ip "localhost:${options.proxyPort ?? 0}"))`,
		`(deny file-read-data (subpath "${home}"))`,
		`(allow file-read-data ${allowRead.map((p) => `(subpath "${p}")`).join(" ")})`,
		`(deny file-read-data (subpath "${configDir}") (subpath "${stateDir}"))`,
		'(deny process-info*)(allow process-info* (target self))(deny process-exec (literal "/bin/ps"))',
		`(deny file-write*)${writes.length ? `(allow file-write* ${writes.join(" ")})` : ""}`,
	];
	return lines.join("\n");
}

/** Linux bubblewrap wrapper. Uses the proxy unix socket bound into the box. */
export function bwrapWrap(options: SandboxOptions): string[] {
	const args = [
		"bwrap",
		"--unshare-net",
		"--unshare-ipc",
		"--unshare-uts",
		"--unshare-user",
		"--die-with-parent",
		"--new-session",
		"--ro-bind",
		"/proc",
		"/proc",
		"--dev",
		"/dev",
		"--ro-bind",
		"/usr",
		"/usr",
		"--ro-bind",
		"/bin",
		"/bin",
		"--ro-bind",
		"/lib",
		"/lib",
	];
	for (const lib of ["/lib64", "/lib32"]) if (existsSync(lib)) args.push("--ro-bind", lib, lib);
	if (existsSync("/etc")) args.push("--ro-bind", "/etc", "/etc");
	for (const path of [...engineReadPaths(options.engineName), ...(options.readPaths ?? [])].map(real)) {
		if (existsSync(path)) args.push("--ro-bind", path, path);
	}
	const worktree = real(options.worktree);
	args.push("--ro-bind", worktree, worktree);
	if (options.mirror && existsSync(options.mirror)) {
		const mirror = real(options.mirror);
		args.push("--ro-bind", mirror, mirror);
	}
	args.push("--bind", real(options.runDir), real(options.runDir));
	if (options.writeWorktree) {
		const writable = real(options.writeWorktree);
		args.push("--bind", writable, writable);
	}
	if (options.proxySocket) args.push("--bind", options.proxySocket, options.proxySocket);
	args.push("--chdir", worktree, "--setenv", "HOME", join(options.runDir, "engine", "home"));
	return args;
}

export function setprivWrap(): string[] {
	return ["setpriv", "--reuid", "10001", "--regid", "10001", "--clear-groups", "--no-new-privs"];
}

/**
 * Chooses the wrapper for the isolation level. shared-login and none force draft mode
 * and log one line; user level cannot read the token but does not block the network.
 */
export function sandboxWrap(options: SandboxOptions): SandboxWrap {
	const log = options.log ?? (() => {});
	if (options.level === "shared-login" || options.level === "none") {
		log(`sandbox level ${options.level} is not isolation; publishing stays in draft mode`);
		return { wrap: [], env: {}, draftOnly: true };
	}
	if (options.level === "user") {
		log("sandbox level user: the engine cannot read the token but is not network-isolated");
		return { wrap: setprivWrap(), env: {}, draftOnly: false };
	}
	if (process.platform === "darwin") {
		const profileFile = join(options.runDir, "engine.sb");
		writeFileSync(profileFile, macProfile(options));
		return { wrap: ["sandbox-exec", "-p", macProfile(options)], env: {}, draftOnly: false };
	}
	return { wrap: bwrapWrap(options), env: {}, draftOnly: false };
}

export function proxyUrlFor(port: number): string {
	return `http://127.0.0.1:${port}`;
}
