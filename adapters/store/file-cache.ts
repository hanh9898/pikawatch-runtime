import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MrEvent, Published, StateStore } from "../../core/types.ts";

export interface MrState {
	lastHead?: string;
	published: Published[];
}

/** File-backed state cache. Writes go to a temp file and are renamed into place. */
export class FileStore implements StateStore {
	constructor(
		private dir: string,
		private log: (line: string) => void = () => {},
	) {
		mkdirSync(dir, { recursive: true });
	}

	private file(ev: MrEvent): string {
		return join(this.dir, `${ev.repo.replaceAll("/", "__")}#${ev.mr}.json`);
	}

	async load(ev: MrEvent): Promise<MrState> {
		try {
			const parsed = JSON.parse(readFileSync(this.file(ev), "utf8")) as MrState;
			if (!parsed || !Array.isArray(parsed.published)) throw new Error("bad shape");
			return parsed;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log(`state cache unreadable, starting empty: ${String(error)}`);
			return { published: [] };
		}
	}

	async save(ev: MrEvent, state: MrState): Promise<void> {
		const file = this.file(ev);
		const tmp = `${file}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify(state, null, 1));
		renameSync(tmp, file);
	}
}
