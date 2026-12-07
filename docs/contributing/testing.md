# Testing

Every test file is registered in `tests/config/inventory.json` with one owning lane. `bun run test:inventory` fails for an unregistered file.

| Lane          | Command                    | What it runs                                             |
| ------------- | -------------------------- | -------------------------------------------------------- |
| `unit`        | `bun run test:unit`        | Pure logic and tooling with `bun test`                   |
| `component`   | `bun run test:component`   | React components rendered in happy-dom, in a few seconds |
| `node`        | `bun run test:integration` | Domain, API and worker behaviour against real fixtures   |
| `executor`    | `bun run test:executor`    | The script executor and its isolation                    |
| `browser`     | `bun run test:browser`     | End-to-end flows in Chromium against the built app       |
| `deployment`  | `bun run test:deployment`  | Images, installation and the Runner transport            |
| `performance` | `bun run test:performance` | Delivery latency, without coverage instrumentation       |

Pass `--collect-coverage` to collect source-mapped coverage. CI merges the coverage of all lanes and requires at least 80% of lines and functions in every source file.

## Put a test in the cheapest lane that can prove it

- A component's rendering, states, callbacks and keyboard handling belong in a **component** test. It needs no database, server or browser.
- A real flow across pages, the server and the database belongs in a **browser** test. Keep these for flows a user completes, not for coverage of a single component.

## Component tests

Component tests live in `tests/component/*.test.tsx` and use `node:test`. The helper in `tests/helpers/component.ts` registers happy-dom and renders into a container:

```tsx
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { SetupSteps } from "@components/ui/setup-steps";

afterEach(cleanup);

test("a step is current", async () => {
	const { container } = await render(<SetupSteps currentStep={1} items={["A", "B"]} />);
	assert.equal(container.querySelectorAll("li")[1].getAttribute("aria-current"), "step");
});
```

Wrap interactions in `await act(async () => ...)`. A component that imports `next/navigation` or another Next module needs that module replaced in the test before the component is imported.

## Browser shards

CI builds the instrumented web app once and shares it with four browser jobs. Each job runs one quarter of the tests (`PAB_TEST_SHARD=2/4`) against its own database and server. A spec file can be split across shards only when each of its tests starts from a reset database, which a file declares with `test.describe.configure({ mode: "parallel" })`. The coverage merge requires every shard to report exactly once.

To run one shard locally: `PAB_TEST_SHARD=2/4 bun run test:browser`.
