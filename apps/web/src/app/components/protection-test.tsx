"use client";

import { useEffect, useState } from "react";
import { Button, Chip, CloseButton, FieldError, Label, NumberField, TextField } from "@heroui/react";
import { IconChevronDown, IconFlask, IconPlus } from "@tabler/icons-react";
import { RuleSelect } from "@components/request-condition-builder";
import { ScopeName, scopeNouns, type SettingsScopeType } from "@components/scoped-settings";
import { PlainInput, plainFieldProps } from "@components/ui/plain-input";
import { api } from "@lib/api-client";
import { cn } from "@lib/cn";
import { formatNumber, pluralize } from "@lib/format";
import { protectionTestInput, type IngressPolicy, type IngressRateRule, type IngressRule, type ProtectionScope } from "@contracts/ingress-policy";
import { previewIngressRate } from "@contracts/ingress-rate";

type TestResult = {
	blocked: boolean;
	results: {
		scope: ProtectionScope;
		action: "block" | "skip" | "continue";
		rule: { id: string; name: string } | null;
		rateRules: { id: string; name: string }[];
	}[];
};

/** The scope whose policy is tested, and the levels above it. */
export type ProtectionLevels = {
	scope: ProtectionScope;
	name: string;
	inherited: { scope: ProtectionScope; name: string; rules: unknown[] }[];
};

type HeaderRow = { id: string; name: string; value: string };

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/**
 * Checks an example request against the whole chain, with `policy` as it would be stored in this scope. Runs again
 * whenever the request or the policy changes; nothing is sent or stored and no quota is used.
 */
export function useProtectionTest(address: string, policy: IngressPolicy, active: boolean) {
	const [method, setMethod] = useState("POST");
	const [path, setPath] = useState("/");
	const [headers, setHeaders] = useState<HeaderRow[]>([{ id: "first", name: "content-type", value: "application/json" }]);
	const [bodySize, setBodySize] = useState(0);
	const [result, setResult] = useState<{ key: string; value: TestResult } | null>(null);
	const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

	const headerRecord = Object.fromEntries(headers.filter((header) => header.name.trim()).map((header) => [header.name.trim().toLowerCase(), header.value]));
	const input = protectionTestInput.safeParse({
		policy,
		request: {
			method,
			path,
			headers: headerRecord,
			bodySize,
		},
	});
	const requestKey = JSON.stringify(input.success ? input.data : null);

	useEffect(() => {
		if (!active || !input.success) return;
		let current = true;
		const timer = window.setTimeout(() => {
			api<TestResult>(address + "/test", { method: "POST", json: input.data }).then(
				(value) => {
					if (current) setResult({ key: requestKey, value });
				},
				(cause) => {
					if (current) setFailure({ key: requestKey, message: cause instanceof Error ? cause.message : "The check failed." });
				},
			);
		}, 350);

		return () => {
			current = false;
			window.clearTimeout(timer);
		};
		// The key captures every input the check depends on.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [active, requestKey, address]);

	return {
		request: {
			method,
			setMethod,
			path,
			setPath,
			headers,
			setHeaders,
			bodySize,
			setBodySize,
		},
		valid: input.success,
		current: result?.key === requestKey ? result.value : null,
		failed: failure?.key === requestKey ? failure.message : "",
	};
}

type ProtectionTest = ReturnType<typeof useProtectionTest>;

/** The example request: method, path, headers and body size. */
export function TestRequestFields({ request }: { request: ProtectionTest["request"] }) {
	const { method, setMethod, path, setPath, headers, setHeaders, bodySize, setBodySize } = request;

	const pathError = !path.startsWith("/") ? "Start the path with /." : /[?#]/.test(path) ? "Leave out the query string." : "";

	return (
		<>
			<div className='grid min-w-0 grid-cols-[7.5rem_minmax(0,1fr)] gap-3'>
				<RuleSelect label='Method' value={method} items={methods.map((key) => ({ key, label: key }))} onChange={setMethod} />
				<TextField value={path} onChange={setPath} isInvalid={Boolean(pathError)}>
					<Label>Path</Label>
					<PlainInput variant='secondary' className='font-mono text-sm' />
					<FieldError>{pathError}</FieldError>
				</TextField>
			</div>

			<fieldset className='flex min-w-0 flex-col gap-2'>
				<legend className='mb-1 text-sm font-medium'>Headers</legend>
				{headers.map((header, index) => (
					<div key={header.id} className='grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2'>
						<TextField aria-label={`Header ${index + 1} name`} value={header.name} onChange={(name) => setHeaders((rows) => rows.map((row) => (row.id === header.id ? { ...row, name } : row)))}>
							{index === 0 && <Label>Name</Label>}
							<PlainInput variant='secondary' placeholder='Name' className='font-mono text-sm' />
						</TextField>
						<TextField aria-label={`Header ${index + 1} value`} value={header.value} onChange={(value) => setHeaders((rows) => rows.map((row) => (row.id === header.id ? { ...row, value } : row)))}>
							{index === 0 && <Label>Value</Label>}
							<PlainInput variant='secondary' placeholder='Value' className='font-mono text-sm' />
						</TextField>
						<CloseButton aria-label={`Remove header ${header.name || index + 1}`} onPress={() => setHeaders((rows) => rows.filter((row) => row.id !== header.id))} />
					</div>
				))}
				<Button variant='ghost' size='sm' className='self-start' isDisabled={headers.length >= 100} onPress={() => setHeaders((rows) => [...rows, { id: crypto.randomUUID(), name: "", value: "" }])}>
					<IconPlus size={16} aria-hidden='true' />
					Add header
				</Button>
			</fieldset>

			<NumberField variant='secondary' value={bodySize} minValue={0} maxValue={1000000000} onChange={(value) => setBodySize(Number.isFinite(value) ? value : 0)}>
				<Label>Body size (bytes)</Label>
				<NumberField.Group>
					<NumberField.Input {...plainFieldProps} />
				</NumberField.Group>
			</NumberField>
		</>
	);
}

/** One level of the test trace: "Require signature matched → Block", "No filter matched", "No rules". */
function traceLabel(item: TestResult["results"][number], rules: number) {
	if (item.action === "block") return item.rule ? `${item.rule.name} matched → Block` : "No filter matched → Block";
	if (item.action === "skip") return `${item.rule?.name ?? "A filter"} matched → Skip the rest`;

	return rules === 0 ? "No rules" : "No filter matched";
}

type TestRequestResultProps = {
	test: ProtectionTest;
	policy: IngressPolicy;
	levels: ProtectionLevels;
	/** What the rule being edited does with the request, shown above the overall outcome. */
	verdict?: string;
};

/** The outcome and, level by level, what decided it. */
export function TestRequestResult({ test, policy, levels, verdict }: TestRequestResultProps) {
	const { current, failed, valid } = test;

	const names = new Map<string, string>([...levels.inherited.map((parent) => [parent.scope.type + parent.scope.id, parent.name] as const), [levels.scope.type + levels.scope.id, levels.name]]);
	const deciding = current?.results.findIndex((item) => item.action === "block") ?? -1;
	const limits = current?.results.flatMap((item) => item.rateRules) ?? [];
	const chain = [...levels.inherited.map((parent) => ({ scope: parent.scope, name: parent.name })), { scope: levels.scope, name: levels.name }];
	const decidingScope = current && deciding >= 0 ? current.results[deciding].scope : null;
	const decidingAt = decidingScope ? chain.findIndex((level) => level.scope.type === decidingScope.type && level.scope.id === decidingScope.id) : -1;
	const unreached = decidingAt >= 0 ? chain.slice(decidingAt + 1) : [];

	const ruleCount = (level: ProtectionScope) => (level.type === levels.scope.type && level.id === levels.scope.id ? policy.rules.length : (levels.inherited.find((parent) => parent.scope.type === level.type && parent.scope.id === level.id)?.rules.length ?? 0));

	return (
		<section aria-label='Test result' aria-live='polite' className='border-border flex min-w-0 flex-col gap-3 rounded-2xl border p-3'>
			{failed ? (
				<p className='text-danger text-sm'>{failed}</p>
			) : !valid ? (
				<p className='text-muted text-sm'>Fix the request above to see the result.</p>
			) : !current ? (
				<p className='text-muted text-sm'>Checking…</p>
			) : (
				<>
					{verdict && <p className='text-sm font-medium break-words'>{verdict}</p>}
					<div className='flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1'>
						<Chip variant='soft' color={current.blocked ? "danger" : "success"} className='shrink-0'>
							<Chip.Label>{current.blocked ? "Blocked · 403" : "Allowed"}</Chip.Label>
						</Chip>
						{current.blocked && deciding >= 0 && <span className='min-w-0 text-sm font-medium break-words'>{current.results[deciding].rule?.name ?? `Default action in ${names.get(current.results[deciding].scope.type + current.results[deciding].scope.id) ?? scopeNouns[current.results[deciding].scope.type]}`}</span>}
						<span className='text-muted basis-full text-xs'>Checked without sending or using quota</span>
					</div>
					<ol className='flex min-w-0 flex-col gap-1'>
						{current.results.map((item, index) => {
							const name = names.get(item.scope.type + item.scope.id) ?? scopeNouns[item.scope.type];

							return (
								<li key={item.scope.type + item.scope.id} className={cn("flex min-w-0 flex-col gap-0.5 rounded-xl px-3 py-2", index === deciding && "bg-danger-soft")}>
									<ScopeName type={item.scope.type as SettingsScopeType} name={name} className='text-sm font-medium' />
									<span className='text-muted truncate text-xs'>{traceLabel(item, ruleCount(item.scope))}</span>
								</li>
							);
						})}
						{unreached.map((level) => (
							<li key={level.scope.type + level.scope.id} className='flex min-w-0 flex-col gap-0.5 rounded-xl px-3 py-2 opacity-60'>
								<ScopeName type={level.scope.type as SettingsScopeType} name={level.name} className='text-sm font-medium' />
								<span className='text-muted text-xs'>Not reached</span>
							</li>
						))}
					</ol>
					{limits.length > 0 && (
						<p className='text-muted text-xs'>
							{limits.length === 1 ? "Rate limit" : "Rate limits"} {limits.map((limit) => limit.name).join(", ")} would count this request.
						</p>
					)}
				</>
			)}
		</section>
	);
}

export type TestedRule = { kind: "filter"; value: IngressRule } | { kind: "rate"; value: IngressRateRule };

/** The policy as saving the rule would store it. A rule that is off is tested as if it were on. */
export function policyWithRule(policy: IngressPolicy, rule: TestedRule): IngressPolicy {
	const value = { ...rule.value, name: rule.value.name.trim() || (rule.kind === "filter" ? "This filter" : "This rate limit"), enabled: true };

	const put = <T extends { id: string }>(items: T[], item: T) => (items.some((other) => other.id === item.id) ? items.map((other) => (other.id === item.id ? item : other)) : [...items, item]);

	if (rule.kind === "filter") return { ...policy, enabled: policy.rules.length === 0 ? true : policy.enabled, rules: put(policy.rules, value as IngressRule) };

	return { ...policy, rateLimits: put(policy.rateLimits, value as IngressRateRule) };
}

/** What the edited rule itself does with the example request, in one sentence. */
export function ruleVerdict(result: TestResult, rule: TestedRule, scope: ProtectionScope, policy: IngressPolicy) {
	const own = result.results.find((item) => item.scope.type === scope.type && item.scope.id === scope.id);
	const blocking = result.results.find((item) => item.action === "block");

	if (rule.kind === "rate") {
		if (own?.rateRules.some((limit) => limit.id === rule.value.id)) {
			const { accepted, retryAfter } = previewIngressRate(rule.value);

			return `This rate limit counts the request. If requests like it arrive all at once, the first ${accepted === 1 ? "one is" : `${formatNumber(accepted)} are`} accepted; the next gets a 429 and can retry after ${pluralize(retryAfter, "second")}.`;
		}

		return blocking ? "A filter blocks the request, so this rate limit doesn't count it." : "This rate limit doesn't count the request.";
	}

	if (!own) return `${blocking?.rule?.name ?? "A level above"} blocks the request before this filter runs.`;
	if (!policy.enabled) return "Filters are off here, so requests skip this filter until you turn them on.";
	if (own.rule?.id === rule.value.id) return rule.value.action === "block" ? "This filter matches and blocks the request." : "This filter matches and skips the filters after it.";
	if (own.rule) return `${own.rule.name} matches first, so this filter isn't reached.`;

	return "This filter doesn't match the request.";
}

type RuleTestProps = {
	rule: TestedRule;
	/** Whether the rule is complete enough to check. */
	isComplete: boolean;
	address: string;
	policy: IngressPolicy;
	levels: ProtectionLevels;
};

/** Tries the rule being edited on an example request, before it is saved. */
export function RuleTest({ rule, isComplete, address, policy, levels }: RuleTestProps) {
	const [open, setOpen] = useState(false);

	const next = policyWithRule(policy, rule);

	const test = useProtectionTest(address, next, open && isComplete);

	return (
		<section aria-label={rule.kind === "filter" ? "Test this filter" : "Test this rate limit"} className='border-separator mt-5 flex min-w-0 flex-col gap-4 border-t pt-4'>
			<Button variant='ghost' size='sm' className='self-start' aria-expanded={open} onPress={() => setOpen((shown) => !shown)}>
				<IconFlask size={16} aria-hidden='true' />
				{rule.kind === "filter" ? "Test this filter" : "Test this rate limit"}
				<IconChevronDown size={16} aria-hidden='true' className={cn("transition-transform motion-reduce:transition-none", open && "rotate-180")} />
			</Button>
			{open && (
				<>
					<p className='text-muted text-xs'>Checks an example request against all rules here and above, including this one as entered. Nothing is saved or sent.</p>
					<TestRequestFields request={test.request} />
					{isComplete ? (
						<TestRequestResult test={test} policy={next} levels={levels} verdict={test.current ? ruleVerdict(test.current, rule, levels.scope, next) : undefined} />
					) : (
						<p role='status' className='text-muted text-sm'>
							Complete the rule above to test it.
						</p>
					)}
				</>
			)}
		</section>
	);
}
