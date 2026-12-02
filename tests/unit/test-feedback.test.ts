import { expect, test } from "bun:test";
import { createImpactResolver, deriveUiImpact, isIgnorable, routeSegments, specSignals } from "../../scripts/tests/impact.ts";
import { namePattern, parseFailures, rerunPlan } from "../../scripts/tests/failures.ts";
import { selectAffected } from "../../scripts/tests/policy.ts";

const files = ["tests/unit/a.test.ts", "tests/acceptance/one.spec.ts", "tests/acceptance/two.spec.ts"];
const specs = ["tests/acceptance/one.spec.ts", "tests/acceptance/two.spec.ts"];

test("route segments drop route groups and keep dynamic segments", () => {
	expect(routeSegments("apps/web/src/app/(dashboard)/projects/[projectId]/page.tsx")).toEqual(["projects", "[projectId]"]);
	expect(routeSegments("apps/web/src/app/layout.tsx")).toEqual([]);
	expect(routeSegments("apps/web/src/app/components/x.tsx")).toBeUndefined();
});

test("spec signals separate routes from distinctive interface text", () => {
	const { literals, routes } = specSignals('await page.goto("/admin/installation?tab=a"); getByRole("button", { name: "Revoke key" }); const id = "abc";');
	expect(routes).toEqual(["/admin/installation"]);
	expect(literals).toContain("Revoke key");
	expect(literals).not.toContain("abc");
});

test("interface impact follows routes, their layouts and distinctive text", () => {
	const sources = {
		"apps/web/src/app/(dashboard)/layout.tsx": "export default function Layout() {}",
		"apps/web/src/app/(dashboard)/admin/installation/page.tsx": "export default function Page() {}",
		"apps/web/src/app/(dashboard)/projects/[projectId]/page.tsx": "export default function Page() {}",
		"apps/web/src/app/components/api-key-manager.tsx": "<Button>Revoke key</Button>",
		"apps/web/src/app/components/unrelated.tsx": "<p>Nothing special here</p>",
	};
	const impact = deriveUiImpact(
		{
			[specs[0]]: 'await page.goto("/admin/installation"); await page.getByRole("button", { name: "Revoke key" }).click();',
			[specs[1]]: 'await page.goto("/projects/123");',
		},
		sources,
	);
	expect(impact["apps/web/src/app/(dashboard)/admin/installation/page.tsx"]).toEqual([specs[0]]);
	expect(impact["apps/web/src/app/(dashboard)/projects/[projectId]/page.tsx"]).toEqual([specs[1]]);
	expect(impact["apps/web/src/app/(dashboard)/layout.tsx"]?.sort()).toEqual(specs);
	expect(impact["apps/web/src/app/components/api-key-manager.tsx"]).toEqual([specs[0]]);
	expect(impact["apps/web/src/app/components/unrelated.tsx"]).toBeUndefined();
});

test("a text match shared by many sources is not distinctive", () => {
	const sources = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`apps/web/src/app/components/c${index}.tsx`, "Save changes"]));
	expect(deriveUiImpact({ [specs[0]]: 'click("Save changes")' }, sources)).toEqual({});
});

test("selection narrows to affected tests and never silently selects nothing for unknown impact", () => {
	const impact = { "apps/web/src/app/components/a.tsx": [specs[0]] };
	const resolve = createImpactResolver(impact, specs);
	const dependencies = { "tests/unit/a.test.ts": ["packages/domain/src/a.ts"] };
	expect(selectAffected(["packages/domain/src/a.ts"], files, dependencies, resolve)).toEqual(["tests/unit/a.test.ts"]);
	expect(selectAffected(["apps/web/src/app/components/a.tsx"], files, dependencies, resolve)).toEqual([specs[0]]);
	expect(selectAffected(["apps/web/src/app/components/new.tsx"], files, dependencies, resolve)).toEqual(specs);
	expect(selectAffected(["docs/readme.md"], files, dependencies, resolve)).toEqual([]);
	expect(selectAffected(["docs/readme.md", "packages/domain/src/a.ts"], files, dependencies, resolve)).toEqual(["tests/unit/a.test.ts"]);
	expect(selectAffected(["scripts/unknown.ts"], files, dependencies, resolve)).toEqual(files);
	expect(selectAffected([], files, dependencies, resolve)).toEqual(files);
	expect(isIgnorable("README.md")).toBe(true);
	expect(isIgnorable("packages/domain/src/a.ts")).toBe(false);
});

test("failures are parsed per lane and fall back to every selected file", () => {
	const browser = "  ✓  1 tests/acceptance/one.spec.ts:5:1 › passes (1.0s)\n  ✘  2 tests/acceptance/one.spec.ts:9:1 › group › fails (2.3s)\n";
	expect(parseFailures("browser", browser, specs)).toEqual([{ lane: "browser", file: "tests/acceptance/one.spec.ts", name: "group › fails" }]);
	const bun = "tests/unit/a.test.ts:\n(pass) fine [0.10ms]\n(fail) breaks (here) [1.20ms]\n";
	expect(parseFailures("unit", bun, ["tests/unit/a.test.ts"])).toEqual([{ lane: "unit", file: "tests/unit/a.test.ts", name: "breaks (here)" }]);
	const node = "ok 1 - /work/tests/integration/x.test.ts\nnot ok 2 - /work/tests/integration/y.test.ts\n";
	expect(parseFailures("node", node, ["tests/integration/x.test.ts", "tests/integration/y.test.ts"])).toEqual([{ lane: "node", file: "tests/integration/y.test.ts" }]);
	expect(parseFailures("node", "unreadable", ["tests/integration/x.test.ts"])).toEqual([{ lane: "node", file: "tests/integration/x.test.ts" }]);
});

test("reruns target named tests and whole files", () => {
	expect(namePattern(["a.b"])).toBe("a\\.b");
	expect(namePattern(["a", "b (c)"])).toBe("(a|b \\(c\\))");
	expect(
		rerunPlan([
			{ lane: "browser", file: "x", name: "one" },
			{ lane: "browser", file: "x", name: "two" },
			{ lane: "node", file: "y" },
		]),
	).toEqual([
		{ file: "x", pattern: "(one|two)" },
		{ file: "y", pattern: undefined },
	]);
});
