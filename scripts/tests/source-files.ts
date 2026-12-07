import { execFileSync } from "node:child_process";

/** Tracked and new, not ignored, files below the given directories. Needs only git, which every checkout has. */
export function sourceFiles(...directories: string[]) {
	return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...directories], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
		.split("\n")
		.filter(Boolean);
}
