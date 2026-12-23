import { globMatch, parseDiff } from "../core/diff.ts";

const LOCKFILES = [
	"package-lock.json",
	"bun.lock",
	"bun.lockb",
	"yarn.lock",
	"pnpm-lock.yaml",
	"Cargo.lock",
	"poetry.lock",
	"go.sum",
	"Gemfile.lock",
];
const CI_FILES = /^(\.github\/workflows\/|\.gitlab-ci\.yml$|\.gitlab\/|Jenkinsfile$|\.circleci\/)/;
const MIGRATION = /(^|\/)(migrations?|db\/migrate|alembic)\//;

/** Pure risk flags: sensitive paths, CI files, lockfiles, migrations and deleted tests. */
export function riskFlags(diff: string, sensitivePaths: string[]): string[] {
	const flags: string[] = [];
	for (const file of parseDiff(diff)) {
		if (sensitivePaths.some((glob) => globMatch(glob, file.path))) flags.push(`sensitive path: ${file.path}`);
		if (CI_FILES.test(file.path)) flags.push(`CI file: ${file.path}`);
		if (LOCKFILES.some((name) => file.path.endsWith(`/${name}`) || file.path === name)) flags.push(`lockfile: ${file.path}`);
		if (MIGRATION.test(file.path)) flags.push(`migration: ${file.path}`);
		if (file.deleted && /(^|\/)(tests?|__tests__|spec)\//.test(file.path)) flags.push(`deleted test: ${file.path}`);
	}
	return flags;
}
