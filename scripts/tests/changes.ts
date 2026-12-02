import { execFileSync } from "node:child_process";

const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);

/**
 * Paths changed on this branch and in the working tree: committed work since the
 * merge base with the upstream branch (or `since`), uncommitted edits and new files.
 */
export function changedPaths(since?: string) {
	let base = since;
	if (!base) {
		try {
			base = git(["rev-parse", "--abbrev-ref", "@{upstream}"])[0];
		} catch {
			base = "origin/master";
		}
	}

	const mergeBase = git(["merge-base", base, "HEAD"])[0];

	return [...new Set([...git(["diff", "--name-only", "--no-renames", mergeBase]), ...git(["ls-files", "--others", "--exclude-standard"])])].sort();
}
