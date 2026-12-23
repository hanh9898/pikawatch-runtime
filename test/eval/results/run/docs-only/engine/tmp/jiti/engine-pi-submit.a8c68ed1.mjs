Object.defineProperty(exports, "__esModule", { value: true });
exports.default = piSubmit;

var _nodeFs = await jitiImport("node:fs");
var _nodePath = await jitiImport("node:path"); // Pi extension loaded with `pi -e`. Registers the submit_result tool from the JSON schema
// the adapter places in the worktree root, and stops the run when the tool is called.

function piSubmit(pi) {
	const schema = JSON.parse((0, _nodeFs.readFileSync)((0, _nodePath.join)(process.cwd(), ".pikawatch-schema.json"), "utf8"));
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
} /* v9-059a43cb32cb28ac */
