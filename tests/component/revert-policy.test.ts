import { test } from "node:test";
import assert from "node:assert/strict";
import { revertPolicyChange } from "@lib/revert-policy";
import type { IngressPolicy, IngressRule } from "@contracts/ingress-policy";

const rule = (id: string, enabled = true) =>
	({
		id,
		name: id,
		enabled,
		action: "block",
		condition: null,
	}) as unknown as IngressRule;

const policy = (rules: IngressRule[], enabled = true): IngressPolicy => ({
	enabled,
	defaultAction: "allow",
	rules,
	rateLimits: [],
});

test("undo of a toggle keeps a later edit", () => {
	const before = policy([rule("a"), rule("b")]);
	const afterA = policy([rule("a", false), rule("b")]);
	const latest = policy([rule("a", false), rule("b", false)]);
	const undone = revertPolicyChange(latest, before, afterA);
	assert.deepEqual(
		undone.rules.map((item) => [item.id, item.enabled]),
		[
			["a", true],
			["b", false],
		],
	);
});

test("undo of an add removes only that rule and undo of a delete restores it in place", () => {
	const before = policy([rule("a"), rule("b")]);
	const added = policy([rule("a"), rule("b"), rule("c")]);
	assert.deepEqual(
		revertPolicyChange(policy([rule("a"), rule("b"), rule("c"), rule("d")]), before, added).rules.map((item) => item.id),
		["a", "b", "d"],
	);
	const deleted = policy([rule("b")]);
	assert.deepEqual(
		revertPolicyChange(policy([rule("b"), rule("x")]), before, deleted).rules.map((item) => item.id),
		["a", "b", "x"],
	);
});

test("undo of a reorder restores the earlier order and a changed switch only when untouched", () => {
	const before = policy([rule("a"), rule("b"), rule("c")]);
	const after = policy([rule("c"), rule("a"), rule("b")]);
	assert.deepEqual(
		revertPolicyChange(after, before, after).rules.map((item) => item.id),
		["a", "b", "c"],
	);
	assert.equal(revertPolicyChange(policy([], true), policy([], false), policy([], true)).enabled, false);
	assert.equal(revertPolicyChange(policy([], false), policy([], false), policy([], true)).enabled, false);
});
