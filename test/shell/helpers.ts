import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FakeForge } from "../../adapters/forge/fake.ts";
import type { EngineAdapter, EngineSpec, ForgeAdapter, TriggerEvent } from "../../adapters/types.ts";
import type { AuthFile, LoadedConfig } from "../../app/config.ts";
import { mergeLayers } from "../../app/config.ts";
import { type RunInput, runReview } from "../../app/run.ts";

export function testConfig(values: Record<string, unknown> = {}): LoadedConfig {
	return mergeLayers([{ name: "operator", source: "test", values }]);
}

export function testForge(forge: FakeForge, capabilities?: Partial<ForgeAdapter["capabilities"]>): ForgeAdapter {
	return {
		name: "fake",
		reader: forge.reader(),
		writer: forge.writer(forge.token),
		capabilities: {
			draft: true,
			suggestion: true,
			status: true,
			description: true,
			label: true,
			threadSummary: false,
			issue: true,
			push: true,
			approve: true,
			autoMerge: true,
			...capabilities,
		},
		login: async () => "forge-bot",
	};
}

export function scriptedAdapter(results: Record<string, unknown>): EngineAdapter {
	return {
		name: "fake",
		configPaths: [],
		async version() {
			return "fake-1";
		},
		async run(task) {
			const id = (task.schema as { $id?: string }).$id ?? "review";
			const key = Object.keys(results).find((k) => id.includes(k)) ?? "review";
			return {
				result: results[key] ?? { findings: [] },
				session: "sess-1",
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
				argv: ["fake"],
				ms: 1,
			};
		},
	};
}

export const TEST_SPEC: EngineSpec = {
	bin: "fake",
	wrap: [],
	env: { PATH: "/usr/bin:/bin" },
	runDir: tmpdir(),
	timeoutMs: 5_000,
	args: [],
};

export function baseInput(forge: FakeForge, trigger: TriggerEvent, overrides: Partial<RunInput> = {}): RunInput {
	return {
		mode: "local",
		trigger,
		config: testConfig(),
		auth: {} as AuthFile,
		forge: testForge(forge),
		engineAdapter: scriptedAdapter({ review: { findings: [] } }),
		engineSpec: TEST_SPEC,
		engineBin: "fake",
		workdir: mkdtempSync(join(tmpdir(), "pikawatch-shell-")),
		logDir: mkdtempSync(join(tmpdir(), "pikawatch-log-")),
		log: () => {},
		...overrides,
	};
}

export { runReview };
