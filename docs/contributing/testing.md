# Testing

Every test file is registered in `tests/config/inventory.json` with one owning lane. `bun run test:inventory` fails for an unregistered file.

| Lane          | Command                    | What it runs                                             |
| ------------- | -------------------------- | -------------------------------------------------------- |
| `unit`        | `bun run test:unit`        | Pure logic and tooling with `bun test`                   |
| `component`   | `bun run test:component`   | React components rendered in happy-dom, in a few seconds |
| `node`        | `bun run test:integration` | Domain, API and worker behaviour against real fixtures   |
| `executor`    | `bun run test:executor`    | The script executor and its isolation                    |
| `browser`     | `bun run test:browser`     | End-to-end flows in Chromium against the built app       |
| `deployment`  | `bun run test:deployment`  | Images, installation and the Crane transport             |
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

## A stuck run fails fast

`bun run test:*` never waits silently for the CI job limit. Node-test lanes print `[test] start <file> :: <test>` and `[test] pass/FAIL <file> :: <test>` lines, so a quiet run shows which file and test it is in. The runner stops a lane that prints nothing for 3 minutes (10 for the browser, executor and deployment lanes) or runs longer than 25 minutes (40 for those lanes), and names the tests that had started but not finished; "No test had started" means the stall is in setup. Override with `PAB_TEST_IDLE_TIMEOUT_MS` and `PAB_TEST_LANE_TIMEOUT_MS` on a slow machine. A single test is also cut off after 150 seconds in the node lane.

Fixture steps carry their own limits and fail naming the step: starting the Postgres, mail and HTTP fixtures (150 s), building the executor image (8 min), and other Docker calls (60 s).

Test servers that a polling client talks to must be closed with `closeServer` from `tests/helpers/http-server.ts`. A plain `server.close()` waits for keep-alive connections, and a client that polls every few milliseconds keeps one busy forever.

## Shards

CI runs the `browser` lane as six parallel jobs and the `node` lane as three. Each job builds or starts what it needs, with its own database and server, and runs one slice (`PAB_TEST_SHARD=2/6`). Slices are balanced by the seconds recorded in `tests/config/durations.json`: browser tests are placed one by one, node files whole, and the node files that build the web app stay together so one slice pays for the build. Anything without a recorded duration counts as the average, so an empty file splits evenly by count.

A browser spec file can be split across slices only when each of its tests starts from a reset database, which a file declares with `test.describe.configure({ mode: "parallel" })`. The coverage merge requires every shard to report exactly once and every test or file to run exactly once.

To run one slice locally: `PAB_TEST_SHARD=2/6 bun run test:browser`.

### Refresh the durations

After tests are added or get much slower, record fresh timings from a green CI run:

```sh
gh run download <run-id> -p 'ci-browser-*' -p 'ci-node-*' -D /tmp/durations
bun scripts/tests/update-durations.ts /tmp/durations
bun x prettier --write tests/config/durations.json
```

Browser shards report per-test seconds (`junit.xml`), node shards per-file seconds (`durations.json`).
