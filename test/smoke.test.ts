import { expect, test } from "bun:test";
import { VERBS } from "../core/types.ts";

test("the forge writer has exactly the closed verb list", () => {
	expect([...VERBS].sort()).toEqual(["approve", "comment", "description", "label", "merge", "push", "resolve", "status"]);
});
