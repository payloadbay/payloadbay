import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { EmptyState, ErrorState, ListSkeleton, LoadingState, NoAccessState, TableSkeleton } from "@components/ui/page-state";

afterEach(cleanup);

test("loading and skeleton states announce one labelled status and hide the placeholders", async () => {
	const { container } = await render(
		<>
			<LoadingState label='Loading events' size='page' />
			<TableSkeleton label='Loading table' rows={2} columns={3} />
			<ListSkeleton label='Loading list' rows={3} />
		</>,
	);
	const labelled = [...container.querySelectorAll("[role='status']")].map((status) => status.textContent?.trim()).filter(Boolean);
	assert.deepEqual(labelled, ["Loading events", "Loading table", "Loading list"]);
	assert.equal(container.querySelectorAll("[aria-hidden='true']").length >= 2, true);
});

test("error state explains the failure once and retries through the button", async () => {
	let retries = 0;
	const { container } = await render(<ErrorState title='Could not load events' onRetry={() => retries++} retryLabel='Try again' />);
	const alert = container.querySelector("[role='alert']");
	assert.match(alert?.textContent ?? "", /Could not load events/);
	assert.match(alert?.textContent ?? "", /Check your connection and try again/);
	const button = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === "Try again");
	assert.ok(button);
	await act(async () => button.click());
	assert.equal(retries, 1);
});

test("error state without a retry handler shows no button, and empty and no-access states show their copy", async () => {
	const { container } = await render(
		<>
			<ErrorState title='Gone' />
			<EmptyState title='No endpoints yet' description='Create one to receive webhooks.' bare />
			<NoAccessState title='No access' description='Ask an owner for permission.' />
		</>,
	);
	assert.equal(container.querySelectorAll("button").length, 0);
	assert.match(container.textContent ?? "", /No endpoints yet/);
	assert.match(container.textContent ?? "", /Create one to receive webhooks/);
	assert.match(container.textContent ?? "", /Ask an owner for permission/);
});
