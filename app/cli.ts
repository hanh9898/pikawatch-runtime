#!/usr/bin/env bun
// Command line entry point. Subcommands are added by the shell milestones.
export const HELP = `pikawatch — merge request review runtime

Usage:
  pikawatch <command> [options]
`;
if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.length === 0) {
		process.stdout.write(HELP);
	}
}
