import type { Plugin } from 'obsidian';


export interface UsageEntry {
	count: number,
	// Time of last run (ms since epoch)
	last: number,
}


const DAY_MS = 24 * 60 * 60 * 1000;
// Maximum each part adds to a fuzzy score. Small, so match quality stays the main factor.
const FREQUENCY_BOOST = 0.5;
const RECENCY_BOOST = 0.5;
const RECENCY_HALF_LIFE_DAYS = 7;


/**
 * Run counts of commands executed through the plugin, kept in usage.json in the plugin folder.
 */
export class CommandUsage {
	private data: Record<string, UsageEntry> = {};
	// False if an existing file couldn't be read, so it is never overwritten
	private canSave = true;

	constructor(private plugin: Plugin) {}

	private get path(): string {
		return `${this.plugin.manifest.dir}/usage.json`;
	}

	async load(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		try {
			if (await adapter.exists(this.path))
				this.data = JSON.parse(await adapter.read(this.path)) ?? {};
		} catch (e) {
			this.canSave = false;
			console.error('Spacidian: could not read ' + this.path, e);
		}
	}

	record(id: string): void {
		const entry = this.data[id] ??= {count: 0, last: 0};
		entry.count++;
		entry.last = Date.now();

		if (this.canSave)
			this.plugin.app.vault.adapter.write(this.path, JSON.stringify(this.data, null, '\t'))
				.catch(e => console.error('Spacidian: could not save ' + this.path, e));
	}

	/** Time of last run, 0 if never. */
	last(id: string): number {
		return this.data[id]?.last ?? 0;
	}

	/** Amount to add to a fuzzy search score. */
	boost(id: string): number {
		const entry = this.data[id];
		if (!entry)
			return 0;

		const frequency = Math.min(FREQUENCY_BOOST, 0.1 * Math.log2(1 + entry.count));
		const age = (Date.now() - entry.last) / DAY_MS;
		return frequency + RECENCY_BOOST * Math.pow(0.5, age / RECENCY_HALF_LIFE_DAYS);
	}
}
