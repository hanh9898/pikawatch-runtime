// Pi extension loaded with `pi -e`. Registers the submit_result tool from the JSON schema
// the adapter places in the worktree root, and stops the run when the tool is called.
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface PiTool {
	name: string;
	label: string;
	description: string;
	parameters: object;
	terminate?: boolean;
	execute: (id: string, args: unknown) => Promise<{ content: { type: "text"; text: string }[]; details: undefined }>;
}

interface PiApi {
	registerTool(tool: PiTool): void;
}

export default function piSubmit(pi: PiApi): void {
	const schema = JSON.parse(readFileSync(join(process.cwd(), ".pikawatch-schema.json"), "utf8")) as object;
	pi.registerTool({
		name: "submit_result",
		label: "Submit result",
		description: "Submit the final structured result and end the run.",
		parameters: schema,
		terminate: true,
		execute: async (_id, args) => ({
			content: [{ type: "text", text: "submitted" }],
			details: undefined,
		}),
	});
}
