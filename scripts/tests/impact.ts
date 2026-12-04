import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Local test selection helpers. They narrow what a developer runs while iterating;
 * they never replace the complete CI gate. A changed file that cannot be mapped
 * selects a wider set instead of silently selecting nothing.
 */

const appRoot = "apps/web/src/app/";
const ignorable = [/\.(md|txt)$/, /^docs\//, /^specs\//, /^\.github\//, /^\.specify\//, /^\.agents\//, /^LICENSE/];

export type Impact = Record<string, string[]>;

export function isUiSource(path: string) {
	return path.startsWith(appRoot) && /\.(tsx?|css)$/.test(path);
}

export function isIgnorable(path: string) {
	return ignorable.some((pattern) => pattern.test(path));
}

/** Convert an app-router page or layout path into route segments, or undefined for other files. */
export function routeSegments(path: string) {
	const match = path.match(/^apps\/web\/src\/app\/(.*?)\/?(page|layout)\.tsx$/);
	if (!match) return undefined;

	return match[1].split("/").filter((segment) => segment && !/^\(.*\)$/.test(segment));
}

function matchesRoute(pattern: string[], url: string[]) {
	let index = 0;
	for (const segment of pattern) {
		if (/^\[\.\.\..*\]$/.test(segment)) return true;
		if (index >= url.length) return false;
		if (!/^\[.*\]$/.test(segment) && segment !== url[index]) return false;
		index++;
	}

	return index === url.length;
}

/** User-visible strings and routes that a spec exercises. */
export function specSignals(text: string) {
	const literals = new Set<string>();
	const routes = new Set<string>();
	for (const [, quote, value] of text.matchAll(/(["'`])((?:(?!\1)[^\\\n$]|\\.)+)\1/g)) {
		void quote;
		if (/^\/[a-z]/i.test(value) && !/\s/.test(value)) routes.add(value.split(/[?#]/)[0].replace(/\/+$/, ""));
		else if (value.length >= 8 && /[A-Za-z]{4}/.test(value) && !/^[\w./:@-]+$/.test(value.replace(/ /g, ""))) literals.add(value);
		else if (value.length >= 8 && value.includes(" ")) literals.add(value);
	}

	return { literals: [...literals], routes: [...routes] };
}

/**
 * Derive which browser specs exercise which application sources from what the
 * specs do: the routes they open and the distinctive interface text they look for.
 * Returns source path -> spec paths.
 */
export function deriveUiImpact(specs: Record<string, string>, sources: Record<string, string>, distinctiveLimit = 8): Impact {
	const impact: Impact = {};

	const link = (source: string, spec: string) => {
		const list = (impact[source] ??= []);
		if (!list.includes(spec)) list.push(spec);
	};

	const routed = Object.keys(sources).filter((path) => routeSegments(path));
	for (const [spec, text] of Object.entries(specs)) {
		const { literals, routes } = specSignals(text);
		for (const route of routes) {
			const url = route.split("/").filter(Boolean);
			for (const page of routed.filter((path) => path.endsWith("/page.tsx"))) {
				const pattern = routeSegments(page)!;
				if (!matchesRoute(pattern, url)) continue;
				link(page, spec);
				const directory = page.slice(0, page.lastIndexOf("/"));
				for (const layout of routed.filter((path) => path.endsWith("/layout.tsx") && (directory + "/").startsWith(path.slice(0, path.lastIndexOf("/") + 1)))) link(layout, spec);
			}
		}

		for (const literal of literals) {
			const owners = Object.keys(sources).filter((path) => sources[path].includes(literal));
			if (owners.length && owners.length <= distinctiveLimit) for (const owner of owners) link(owner, spec);
		}
	}

	return impact;
}

function walk(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(directory, entry.name)) : [join(directory, entry.name).replaceAll("\\", "/")]));
}

/** Read the current application sources and browser specs and derive their mapping. */
export function currentUiImpact(browserSpecs: string[]) {
	const sources: Record<string, string> = {};
	for (const path of walk(appRoot.slice(0, -1)).filter((file) => /\.(tsx?|css)$/.test(file))) sources[path] = readFileSync(path, "utf8");
	const specs: Record<string, string> = {};
	for (const path of browserSpecs) specs[path] = readFileSync(path, "utf8");

	return deriveUiImpact(specs, sources);
}

/**
 * Resolver for `selectAffected`: ignorable files select nothing, mapped interface
 * sources select their specs, and unmapped interface sources select every browser spec.
 */
export function createImpactResolver(impact: Impact, browserSpecs: string[]) {
	return (path: string): string[] | "none" | undefined => {
		if (isIgnorable(path)) return "none";
		if (!isUiSource(path)) return undefined;
		const mapped = impact[path];
		if (mapped?.length) return mapped;

		return browserSpecs;
	};
}
