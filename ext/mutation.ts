import { addedLines } from "../core/diff.ts";

export interface Mutant {
	path: string;
	line: number;
	original: string;
	mutated: string;
}

const OPERATORS: Array<[RegExp, string]> = [
	[/===/g, "!=="],
	[/!==/g, "==="],
	[/==/g, "!="],
	[/!=/g, "=="],
	[/<=/g, ">"],
	[/>=/g, "<"],
	[/</g, "<="],
	[/>/g, ">="],
	[/&&/g, "||"],
	[/\|\|/g, "&&"],
	[/\btrue\b/g, "false"],
	[/\bfalse\b/g, "true"],
];

/** Built-in mutants on added lines: flip comparisons, flip booleans, drop a call. */
export function builtinMutants(diff: string, perLine = 1, perMr = 10): Mutant[] {
	const out: Mutant[] = [];
	for (const line of addedLines(diff)) {
		const produced: Mutant[] = [];
		for (const [pattern, replacement] of OPERATORS) {
			const mutated = line.text.replace(pattern, replacement);
			if (mutated !== line.text) produced.push({ path: line.path, line: line.line, original: line.text, mutated });
		}
		const call = /(\w+)\([^)]*\);?/.exec(line.text);
		if (call) {
			const mutated = line.text.replace(call[0], "");
			if (mutated.trim() && mutated !== line.text) {
				produced.push({ path: line.path, line: line.line, original: line.text, mutated });
			}
		}
		out.push(...produced.slice(0, perLine));
		if (out.length >= perMr) break;
	}
	return out.slice(0, perMr);
}
