// Circuit breaker as an outer process around any engine.
// argv: <stateFile> <maxConsecutiveFailures> <cooldownMinutes> -- <engine argv...>
import { readFileSync, writeFileSync } from "node:fs";

interface BreakerState {
	failures: number;
	openedAt?: number;
}

const [stateFile, maxRaw, cooldownRaw, sep, ...inner] = process.argv.slice(2);
if (sep !== "--" || inner.length === 0) {
	process.stderr.write("usage: breaker <state> <max> <cooldownMinutes> -- <engine...>\n");
	process.exit(2);
}
const max = Number(maxRaw);
const cooldownMs = Number(cooldownRaw) * 60_000;

let state: BreakerState = { failures: 0 };
try {
	const parsed = JSON.parse(readFileSync(stateFile, "utf8")) as BreakerState;
	if (typeof parsed.failures === "number") state = parsed;
} catch {
	// no state yet
}

const now = Date.now();
if (state.failures >= max && state.openedAt && now - state.openedAt < cooldownMs) {
	process.stderr.write("pikawatch circuit breaker open; skipping the engine\n");
	process.exit(75);
}
if (state.failures >= max) {
	state = { failures: 0 };
}

const input = await new Response(Bun.stdin.stream()).text();
const proc = Bun.spawn(inner, { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
const out = await new Response(proc.stdout).text();
const err = await new Response(proc.stderr).text();
const code = await proc.exited;

let ok = code === 0;
if (ok) {
	try {
		JSON.parse(out);
	} catch {
		ok = false;
	}
}

if (ok) {
	writeFileSync(stateFile, JSON.stringify({ failures: 0 }));
} else {
	const failures = state.failures + 1;
	writeFileSync(stateFile, JSON.stringify({ failures, openedAt: failures >= max ? Date.now() : state.openedAt }));
}
process.stdout.write(out);
process.stderr.write(err);
process.exit(code);
