// Reduces a Bun install to the packages the bundled worker and migrator load at runtime, and their dependencies.
// Everything else is already inside the bundles; without this the image would also ship build tools such as esbuild.
// Usage: bun keep-runtime-modules.mjs <install-root> <workspace> <package>...
import { existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";

const [root, workspace, ...packages] = process.argv.slice(2);
if (!root || !workspace || packages.length === 0) throw Error("Usage: keep-runtime-modules.mjs <install-root> <workspace> <package>...");

const store = realpathSync(join(root, "node_modules/.bun"));
const direct = join(root, workspace, "node_modules");

// Names of the packages in a node_modules directory, scoped ones as @scope/name.
const names = (directory) =>
	readdirSync(directory)
		.filter((entry) => !entry.startsWith("."))
		.flatMap((entry) => (entry.startsWith("@") ? readdirSync(join(directory, entry)).map((name) => `${entry}/${name}`) : [entry]));

// Bun keeps every package in its own store directory, next to links to its dependencies.
const storeEntry = (path) => {
	if (!existsSync(path)) throw Error(`Runtime package is not installed: ${path}`);
	const [entry] = relative(store, realpathSync(path)).split(sep);
	if (entry === "..") throw Error(`Runtime package is outside the package store: ${path}`);

	return entry;
};

// A set visits entries that are added while it is being iterated.
const keep = new Set(packages.map((name) => storeEntry(join(direct, name))));
for (const entry of keep) {
	const modules = join(store, entry, "node_modules");
	for (const name of names(modules)) keep.add(storeEntry(join(modules, name)));
}

const entries = readdirSync(store);
for (const entry of entries) if (!keep.has(entry)) rmSync(join(store, entry), { recursive: true, force: true });
for (const name of names(direct)) if (!packages.includes(name)) rmSync(join(direct, name), { recursive: true, force: true });
console.log(`Kept ${keep.size} of ${entries.length} package store entries.`);
