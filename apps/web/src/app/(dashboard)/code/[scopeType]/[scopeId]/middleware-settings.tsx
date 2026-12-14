"use client";

import { Button, Chip, Description, FieldError, Label, ListBox, NumberField, Select, Switch, TextField } from "@heroui/react";
import { PlainInput, plainFieldProps } from "@components/ui/plain-input";
import { IconArrowDown, IconArrowUp } from "@tabler/icons-react";
import { InspectorRow } from "@components/code-editor-panes";
import { StatusChip } from "@components/ui/status-chip";
import { failureLabel, ordinal, type Binding, type FailureChoice } from "./code-files";

export type MiddlewareDraft = {
	name: string;
	stage: Binding["stage"];
	position: string;
	failure: FailureChoice;
	override: Binding["overridePolicy"];
	enabled: boolean;
};

type MiddlewareSettingsProps = {
	draft: MiddlewareDraft;
	onChange: (next: Partial<MiddlewareDraft>) => void;
	/** The saved binding, when editing or viewing one. */
	binding: Binding | null;
	readOnly: boolean;
	/** Creating, including a fork: the stage can still change. */
	isNew: boolean;
	/** A fork keeps the stage of the middleware it replaces. */
	stageLocked?: boolean;
	nameError: string;
	/** Position among this scope's own middleware of the same stage. */
	localOrder: { index: number; count: number } | null;
	/** Run position in the whole stage, inherited entries included. */
	runOrder: { order: number; count: number } | null;
	scopeName: string;
	ownerName: string;
	busy: boolean;
	onMove: (offset: number) => void;
};

type SettingSelectProps = {
	label: string;
	value: string;
	options: [string, string][];
	onChange: (value: string) => void;
	isDisabled?: boolean;
};

function SettingSelect({ label, value, options, onChange, isDisabled }: SettingSelectProps) {
	return (
		<Select variant='secondary' fullWidth aria-label={label} value={value} onChange={(key) => onChange(String(key ?? ""))} isDisabled={isDisabled}>
			<Label>{label}</Label>
			<Select.Trigger>
				<Select.Value />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox>
					{options.map(([id, text]) => (
						<ListBox.Item key={id} id={id} textValue={text}>
							{text}
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

/** Middleware options in plain language; editable for this scope's files, read-only rows for inherited ones. */
export function MiddlewareSettings({ draft, onChange, binding, readOnly, isNew, stageLocked = false, nameError, localOrder, runOrder, scopeName, ownerName, busy, onMove }: MiddlewareSettingsProps) {
	const stageLabel = draft.stage === "ingress" ? "Ingress" : "Processing";

	if (readOnly && binding)
		return (
			<div className='flex flex-col gap-3'>
				<dl className='flex flex-col gap-2'>
					<InspectorRow label='Stage'>{stageLabel}</InspectorRow>
					{runOrder && <InspectorRow label='Runs'>{ordinal(runOrder.order) + " of " + runOrder.count + " in " + scopeName}</InspectorRow>}
					<InspectorRow label='If it fails'>{failureLabel(binding.stage, draft.failure)}</InspectorRow>
					<InspectorRow label='Child overrides'>
						<Chip size='sm' variant='soft' color={binding.overridePolicy === "forbidden" ? "warning" : "default"}>
							{binding.overridePolicy === "forbidden" ? "Locked" : "Allowed"}
						</Chip>
					</InspectorRow>
					<InspectorRow label='Status'>
						<StatusChip domain='toggle' status={binding.enabled ? "active" : "paused"} dot />
					</InspectorRow>
					<InspectorRow label='Version'>{"v" + binding.version}</InspectorRow>
				</dl>
				<p className='text-muted text-sm'>{binding.editable ? "You can view this middleware but not change it." : "Settings are managed in " + ownerName + "."}</p>
			</div>
		);

	const failureOptions: [string, string][] =
		draft.stage === "ingress"
			? [
					["required-retry", failureLabel("ingress", "required-retry")],
					["optional", failureLabel("ingress", "optional")],
				]
			: [
					["required-retry", failureLabel("processing", "required-retry")],
					["required-fail", failureLabel("processing", "required-fail")],
					["optional", failureLabel("processing", "optional")],
				];

	return (
		<div className='flex flex-col gap-4'>
			<TextField value={draft.name} onChange={(name) => onChange({ name })} maxLength={100} isInvalid={Boolean(nameError)} isDisabled={busy}>
				<Label>Middleware name</Label>
				<PlainInput variant='secondary' className='font-mono' />
				<FieldError>{nameError}</FieldError>
			</TextField>
			<SettingSelect
				label='Stage'
				value={draft.stage}
				isDisabled={busy || !isNew || stageLocked}
				options={[
					["ingress", "Ingress · before the response"],
					["processing", "Processing · before delivery"],
				]}
				onChange={(stage) => onChange({ stage: stage as Binding["stage"], failure: stage === "ingress" && draft.failure === "required-fail" ? "required-retry" : draft.failure })}
			/>
			{isNew ? (
				<NumberField variant='secondary' value={Number(draft.position)} onChange={(value) => onChange({ position: String(Number.isFinite(value) ? value : 0) })} minValue={0} maxValue={10000} isDisabled={busy}>
					<Label>Position</Label>
					<NumberField.Group>
						<NumberField.DecrementButton />
						<NumberField.Input {...plainFieldProps} aria-label='Middleware position' />
						<NumberField.IncrementButton />
					</NumberField.Group>
					<Description>0 runs first in {scopeName}.</Description>
				</NumberField>
			) : (
				localOrder && (
					<div className='flex items-center justify-between gap-3 text-sm'>
						<div className='flex min-w-0 flex-col'>
							<span className='text-muted'>Runs</span>
							<span className='truncate'>{runOrder ? ordinal(runOrder.order) + " of " + runOrder.count + " " + stageLabel.toLowerCase() : ordinal(localOrder.index + 1)}</span>
						</div>
						<div className='flex shrink-0 gap-1'>
							<Button size='sm' variant='secondary' isIconOnly aria-label={"Move " + draft.name + " up"} isDisabled={busy || localOrder.index === 0} onPress={() => onMove(-1)}>
								<IconArrowUp size={16} aria-hidden='true' />
							</Button>
							<Button size='sm' variant='secondary' isIconOnly aria-label={"Move " + draft.name + " down"} isDisabled={busy || localOrder.index >= localOrder.count - 1} onPress={() => onMove(1)}>
								<IconArrowDown size={16} aria-hidden='true' />
							</Button>
						</div>
					</div>
				)
			)}
			<SettingSelect label='If it fails' value={draft.failure} isDisabled={busy} options={failureOptions} onChange={(failure) => onChange({ failure: failure as FailureChoice })} />
			<SettingSelect
				label='Child overrides'
				value={draft.override}
				isDisabled={busy}
				options={[
					["allowed", "Allowed"],
					["forbidden", "Locked"],
				]}
				onChange={(override) => onChange({ override: override as Binding["overridePolicy"] })}
			/>
			{!isNew && (
				<Switch isSelected={draft.enabled} onChange={(enabled) => onChange({ enabled })} isDisabled={busy} className='w-full'>
					<Switch.Content className='w-full justify-between gap-4'>
						<Label>Active</Label>
						<Switch.Control>
							<Switch.Thumb />
						</Switch.Control>
					</Switch.Content>
				</Switch>
			)}
		</div>
	);
}
