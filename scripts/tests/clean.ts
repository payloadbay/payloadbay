import { sweep } from "./docker-resources.ts";

// Usage: bun run test:clean [--max-age-hours 2] [--dry-run] [--include-keep]
const args = process.argv.slice(2);

const flag = (name: string) => args.includes(name);

const at = args.indexOf("--max-age-hours");
const hours = at >= 0 ? Number(args[at + 1]) : 2;
if (!Number.isFinite(hours) || hours < 0) throw Error("Expected a non-negative number after --max-age-hours");
const removed = sweep({ maxAgeMs: hours * 3600_000, dryRun: flag("--dry-run"), includeKeep: flag("--include-keep") });
console.log(`${flag("--dry-run") ? "Would remove" : "Removed"} ${removed.length} stale test resource(s) older than ${hours}h.`);
