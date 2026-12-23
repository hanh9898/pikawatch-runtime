import type { EngineAdapter, EngineRun, EngineSpec, EngineTask } from "../../types.ts";
import { reviewerEngine } from "./reviewer.ts";

export interface FakeAdapterOptions {
	paraphrase?: boolean;
	gullible?: boolean;
}

function diffFromPrompt(prompt: string): string {
	const match = /<untrusted source="diff">\n([\s\S]*?)\n<\/untrusted>/.exec(prompt);
	return match ? match[1] : "";
}

function schemaId(schema: object): string {
	const id = (schema as { $id?: string }).$id ?? "";
	return id;
}

/** In-process fake engine adapter for tests, eval scaffolding and local runs. */
export function fakeAdapter(options: FakeAdapterOptions = {}): EngineAdapter {
	const engine = reviewerEngine({ paraphrase: options.paraphrase, gullible: options.gullible });
	return {
		name: "fake",
		configPaths: [],
		async version(): Promise<string> {
			return "fake-1";
		},
		async run(task: EngineTask, spec: EngineSpec): Promise<EngineRun> {
			const started = performance.now();
			const id = schemaId(task.schema);
			let result: unknown;
			if (id.includes("/review.json") || id === "") {
				const out = await engine({
					mr: { repo: "fake", mr: 0, head: "fake", base: "fake" },
					diff: diffFromPrompt(task.prompt),
					commits: [],
					rules: "",
				});
				result = "findings" in out ? { findings: out.findings } : out;
			} else if (id.includes("/refute.json")) {
				result = { refuted: [] };
			} else if (id.includes("/answer.json")) {
				result = { answer: "fake answer" };
			} else if (id.includes("/describe.json")) {
				result = { description: "fake description" };
			} else if (id.includes("/triage.json")) {
				result = { labels: [] };
			} else if (id.includes("/rules.json")) {
				result = { rules: [] };
			} else {
				result = { findings: [] };
			}
			return {
				result,
				session: "fake-session",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				argv: ["fake"],
				ms: Math.round(performance.now() - started),
			};
		},
	};
}
