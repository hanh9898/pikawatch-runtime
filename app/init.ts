import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, loadOperatorConfig, stateDir } from "./config.ts";
import { initDefaults } from "./features.ts";

export interface InitOptions {
	dryRun?: boolean;
	ci?: boolean;
	env: Record<string, string | undefined>;
	log: (line: string) => void;
}

/** Writes the operator config with the micro defaults switched on, and reports the CI paths. */
export function runInit(options: InitOptions): number {
	const dir = configDir();
	const path = join(dir, "settings.json");
	const values = initDefaults();
	const body = `${JSON.stringify(values, null, 2)}\n`;
	if (options.dryRun) {
		options.log(`would write ${path}`);
		options.log(body);
	} else {
		mkdirSync(dir, { recursive: true });
		if (existsSync(path)) {
			options.log(`${path} already exists; leaving it unchanged`);
		} else {
			writeFileSync(path, body);
			options.log(`wrote ${path}`);
		}
		mkdirSync(stateDir(), { recursive: true });
	}
	if (options.ci) {
		options.log("GitHub Actions: copy dist/ci/github-action/action.yml into your workflow");
		options.log("GitLab CI: include dist/ci/gitlab-component/templates/review.yml");
	}
	loadOperatorConfig(options.env);
	return 0;
}
