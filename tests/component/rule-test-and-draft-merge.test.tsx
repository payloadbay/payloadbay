import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup } from "../helpers/component.ts";
import { policyWithRule, ruleVerdict, type TestedRule } from "@components/protection-test";
import { formatUntil } from "@lib/format";
import { mergeDraft, mergePins, type Draft } from "../../apps/web/src/app/(dashboard)/projects/[projectId]/routes/[endpointId]/_sections/route-types";
import { ingressPolicy, newCondition, type IngressRateRule, type IngressRule } from "@contracts/ingress-policy";

afterEach(cleanup);

const scope = { type: "project" as const, id: "00000000-0000-4000-8000-000000000001" };
const parent = { type: "workspace" as const, id: "00000000-0000-4000-8000-000000000002" };

const filterRule: IngressRule = {
	id: "00000000-0000-4000-8000-000000000003",
	name: " ",
	enabled: false,
	action: "block",
	condition: {
		...newCondition(),
		field: "path",
		operator: "equals",
		value: "/",
	} as IngressRule["condition"],
};

const rateRule: IngressRateRule = {
	id: "00000000-0000-4000-8000-000000000004",
	name: "Guard",
	enabled: true,
	condition: null,
	algorithm: "token_bucket",
	requests: 60,
	windowSeconds: 60,
	burst: 20,
	groupBy: "scope",
};

const filter: TestedRule = { kind: "filter", value: filterRule };
const rate: TestedRule = { kind: "rate", value: rateRule };

type Level = Parameters<typeof ruleVerdict>[0]["results"][number];

const level = (changes: Partial<Level> = {}): Level => ({
	scope,
	action: "continue",
	rule: null,
	rateRules: [],
	...changes,
});

test("a rule is tested as saving it would store it, even while it has no name or is off", () => {
	const empty = ingressPolicy.parse({});
	const first = policyWithRule(empty, filter);
	assert.equal(first.enabled, true, "the first filter turns filtering on, as saving does");
	assert.deepEqual([first.rules[0].name, first.rules[0].enabled], ["This filter", true]);
	assert.equal(empty.rules.length, 0);

	const edited = policyWithRule({ ...first, enabled: false }, { kind: "filter", value: { ...filterRule, name: "Renamed", action: "skip" } });
	assert.equal(edited.rules.length, 1, "an edited rule replaces its stored version");
	assert.deepEqual([edited.enabled, edited.rules[0].name, edited.rules[0].action], [false, "Renamed", "skip"]);
	const limited = policyWithRule(edited, rate);
	assert.equal(limited.rateLimits.length, 1);
	assert.equal(limited.rules.length, 1);
});

test("the verdict says what the edited rule does and what keeps it from running", () => {
	const policy = { ...ingressPolicy.parse({}), enabled: true };
	const other = { id: "other", name: "Trusted sender" };
	const self = { id: filterRule.id, name: "This filter" };

	const verdict = (results: Level[], rule: TestedRule = filter, changes = {}) => ruleVerdict({ blocked: results.some((item) => item.action === "block"), results }, rule, scope, { ...policy, ...changes });

	assert.match(verdict([level({ action: "block", rule: self })]), /matches and blocks/);
	assert.match(verdict([level({ action: "skip", rule: self })], { kind: "filter", value: { ...filterRule, action: "skip" } }), /skips the filters after it/);
	assert.match(verdict([level({ action: "skip", rule: other })]), /Trusted sender matches first/);
	assert.match(verdict([level()]), /doesn't match/);
	assert.match(verdict([level()], filter, { enabled: false }), /until you turn them on/);
	assert.match(verdict([level({ scope: parent, action: "block", rule: other })]), /Trusted sender blocks the request before/);
	assert.match(verdict([level({ scope: parent, action: "block" })]), /A level above blocks/);

	assert.equal(verdict([level({ rateRules: [{ id: rateRule.id, name: "Guard" }] })], rate), "This rate limit counts the request. If requests like it arrive all at once, the first 20 are accepted; the next gets a 429 and can retry after 1 second.");
	assert.match(verdict([level({ rateRules: [{ id: rateRule.id, name: "Guard" }] })], { kind: "rate", value: { ...rateRule, algorithm: "fixed", requests: 1 } }), /the first one is accepted; .* after 60 seconds/);
	assert.match(verdict([level({ action: "block", rule: other })], rate), /A filter blocks the request/);
	assert.match(verdict([level()], rate), /doesn't count/);
});

test("a rotation reaches the draft on screen without dropping edits that aren't saved yet", () => {
	assert.deepEqual(mergePins({ KEY: "v1", ADDED: "x" }, { KEY: "v1", REMOVED: "y" }, { KEY: "v2", REMOVED: "y", OTHER: "z" }), { KEY: "v2", ADDED: "x", OTHER: "z" });
	assert.deepEqual(mergePins({ KEY: "mine" }, { KEY: "v1" }, { KEY: "v2" }), { KEY: "mine" });

	const saved: Draft = {
		body: "saved",
		version: 1,
		shared_bindings: { helper: "h1" },
		secret_bindings: { KEY: "v1" },
	};
	const stored = { ...saved, version: 2, secret_bindings: { KEY: "v2" } };
	assert.deepEqual(mergeDraft(saved, saved, stored), stored);
	assert.deepEqual(mergeDraft({ ...saved, body: "typing", shared_bindings: {} }, saved, stored), { ...stored, body: "typing", shared_bindings: {} });
});

test("an end time shows the day only when it isn't today", () => {
	const now = new Date(2026, 11, 6, 14, 0);
	assert.equal(formatUntil(new Date(2026, 11, 6, 15, 40), now), "15:40");
	assert.equal(formatUntil(new Date(2026, 11, 7, 14, 0), now), "Dec 7, 14:00");
});
