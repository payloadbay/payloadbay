import type { IngressPolicy } from "@contracts/ingress-policy";

type Item = { id: string };

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function revertList<T extends Item>(current: T[], before: T[], after: T[]): T[] {
	const beforeIds = new Set(before.map((item) => item.id));
	const afterIds = new Set(after.map((item) => item.id));
	let next = [...current];

	// Added by the change: remove it, unless someone changed it since.
	for (const item of after)
		if (
			!beforeIds.has(item.id) &&
			same(
				next.find((other) => other.id === item.id),
				item,
			)
		)
			next = next.filter((other) => other.id !== item.id);

	// Removed by the change: put it back where it was, unless it exists again.
	for (const item of before) {
		if (afterIds.has(item.id) || next.some((other) => other.id === item.id)) continue;
		const position = before.findIndex((other) => other.id === item.id);
		const anchor = before
			.slice(0, position)
			.reverse()
			.find((other) => next.some((candidate) => candidate.id === other.id));
		next.splice(anchor ? next.findIndex((candidate) => candidate.id === anchor.id) + 1 : 0, 0, item);
	}

	// Edited by the change: restore it, unless someone edited it again.
	for (const item of before) {
		const changedTo = after.find((other) => other.id === item.id);
		if (
			changedTo &&
			!same(changedTo, item) &&
			same(
				next.find((other) => other.id === item.id),
				changedTo,
			)
		)
			next = next.map((other) => (other.id === item.id ? item : other));
	}

	// Reordered by the change: restore the earlier order of the items both versions share.
	const shared = (list: T[]) => list.filter((item) => beforeIds.has(item.id) && afterIds.has(item.id)).map((item) => item.id);

	if (!same(shared(before), shared(after)) && same(shared(current), shared(after))) {
		const order = shared(before);
		const slots = next.map((item, index) => (order.includes(item.id) ? index : -1)).filter((index) => index >= 0);
		const byId = new Map(next.map((item) => [item.id, item]));
		order.forEach((id, index) => (next[slots[index]] = byId.get(id)!));
	}

	return next;
}

/** Puts back only what the change from `before` to `after` touched, keeping edits made since on top of `current`. */
export function revertPolicyChange(current: IngressPolicy, before: IngressPolicy, after: IngressPolicy): IngressPolicy {
	return {
		enabled: !same(before.enabled, after.enabled) && current.enabled === after.enabled ? before.enabled : current.enabled,
		defaultAction: !same(before.defaultAction, after.defaultAction) && current.defaultAction === after.defaultAction ? before.defaultAction : current.defaultAction,
		rules: revertList(current.rules, before.rules, after.rules),
		rateLimits: revertList(current.rateLimits, before.rateLimits, after.rateLimits),
	};
}
