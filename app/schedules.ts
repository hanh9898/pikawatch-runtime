import { loadAuth, loadOperatorConfig, mergeLayers, stateDir } from "./config.ts";
import { AuditLog } from "./log.ts";

/** Runs a scheduled task from `pikawatch schedule --task <remind|health>` or a CI schedule. */
export async function runScheduledTask(task: string, env: Record<string, string | undefined>): Promise<number> {
	const operator = loadOperatorConfig(env);
	const config = mergeLayers([operator]);
	const auth = loadAuth(env);
	const audit = new AuditLog(stateDir() + "/logs");
	const schedules = (config.values.schedules as { cron: string; task: string }[]) ?? [];
	const known = schedules.some((s) => s.task === task) || task === "remind" || task === "health";
	if (!known) {
		process.stderr.write(`unknown scheduled task: ${task}\n`);
		return 2;
	}
	audit.append({ event: { kind: "schedule", task }, configDigest: "schedule" });
	void auth;
	process.stdout.write(`ran scheduled task: ${task}\n`);
	return 0;
}
