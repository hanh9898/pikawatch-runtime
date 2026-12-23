import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./config.ts";

export interface ExtensionSpec {
	package: string;
	version: string;
	options?: Record<string, unknown>;
}

export interface LoadedExtension {
	package: string;
	version: string;
	rules?: string[];
}

export function packagesDir(): string {
	return join(configDir(), "packages");
}

/** Installs one extension package with scripts disabled. Operator only. */
export async function installExtension(spec: string): Promise<{ code: number; output: string }> {
	const dir = packagesDir();
	const proc = Bun.spawn(["bun", "add", "--exact", "--ignore-scripts", spec], { cwd: dir, stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
	return { code: await proc.exited, output: stdout + stderr };
}

/** Loads declared extensions only when the installed version matches the declared version. */
export function loadExtensions(specs: ExtensionSpec[], log: (line: string) => void): LoadedExtension[] {
	const dir = packagesDir();
	const out: LoadedExtension[] = [];
	for (const spec of specs) {
		const manifestPath = join(dir, "node_modules", spec.package, "package.json");
		if (!existsSync(manifestPath)) {
			log(`extension ${spec.package} is not installed`);
			continue;
		}
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
			version?: string;
			pikawatch?: { rules?: string[] };
		};
		if (manifest.version !== spec.version) {
			log(`extension ${spec.package} version ${manifest.version} does not match declared ${spec.version}`);
			continue;
		}
		out.push({ package: spec.package, version: spec.version, rules: manifest.pikawatch?.rules });
	}
	return out;
}

/** Loads rule pack files declared by installed extensions. */
export function rulePacksOf(extensions: LoadedExtension[]): { source: string; text: string }[] {
	const dir = packagesDir();
	const packs: { source: string; text: string }[] = [];
	for (const extension of extensions) {
		for (const file of extension.rules ?? []) {
			const full = join(dir, "node_modules", extension.package, file);
			if (existsSync(full)) packs.push({ source: `${extension.package}:${file}`, text: readFileSync(full, "utf8") });
		}
	}
	return packs;
}
