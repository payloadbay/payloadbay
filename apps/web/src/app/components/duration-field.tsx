"use client";

import { useId, useState } from "react";
import { Description, FieldError, Label, ListBox, NumberField, Select } from "@heroui/react";
import { plainFieldProps } from "@components/ui/plain-input";
import { formatDuration, splitDuration, type DurationUnit } from "@lib/duration";

export type DurationFieldProps = {
	label: string;
	/** The value in seconds. */
	value: number;
	onChange: (seconds: number) => void;
	units: DurationUnit[];
	/** Bounds in seconds. */
	min: number;
	max: number;
	description?: string;
	/** Show the range error even before the field was touched (for example after a submit attempt). */
	showError?: boolean;
};

/** The one-line error for a duration outside its bounds, or `null` when it's valid. Forms call it before submitting. */
export function durationError(value: number, min: number, max: number) {
	if (Number.isNaN(value) || value < min || value > max) return `Enter a value from ${formatDuration(min)} to ${formatDuration(max)}.`;

	return null;
}

/** The unit's label for a value: "day" for 1, "days" otherwise. */
function unitLabel(unit: DurationUnit, value: number) {
	return value === 1 ? unit.label.slice(0, -1) : unit.label;
}

/**
 * A duration entered as a number and a unit (for example 15 seconds or 2 hours); the value stays in seconds. The label
 * sits above one row, so the number and the unit always line up. With a single unit, the unit is a suffix, not a select.
 */
export function DurationField({ label, value, onChange, units, min, max, description, showError = false }: DurationFieldProps) {
	const [unit, setUnit] = useState(() => splitDuration(value, units).unit);
	const [touched, setTouched] = useState(false);

	const labelId = useId();
	const unitId = useId();

	const shown = value / unit.seconds;
	const error = touched || showError ? durationError(value, min, max) : null;
	const single = units.length === 1;

	return (
		<div className='flex flex-col gap-1'>
			<Label id={labelId}>{label}</Label>
			<div className='flex items-start gap-2'>
				<NumberField variant='secondary' validationBehavior='aria' aria-labelledby={labelId} className='min-w-0 flex-1' value={shown} minValue={min / unit.seconds} maxValue={max / unit.seconds} formatOptions={{ maximumFractionDigits: 2 }} isInvalid={Boolean(error)} onBlur={() => setTouched(true)} onChange={(next) => onChange(Number.isNaN(next) ? Number.NaN : Math.round(next * unit.seconds))}>
					<NumberField.Group>
						<NumberField.DecrementButton />
						<NumberField.Input {...plainFieldProps} />
						{single && (
							<span aria-hidden='true' className='text-muted shrink-0 px-1 text-sm'>
								{unitLabel(unit, shown)}
							</span>
						)}
						<NumberField.IncrementButton />
					</NumberField.Group>
					{error ? <FieldError>{error}</FieldError> : description ? <Description>{description}</Description> : null}
				</NumberField>
				{!single && (
					<Select
						variant='secondary'
						aria-labelledby={`${labelId} ${unitId}`}
						className='w-32 shrink-0'
						value={unit.id}
						onChange={(key) => {
							const next = units.find((candidate) => candidate.id === key);
							if (next) setUnit(next);
						}}
					>
						<span id={unitId} className='sr-only'>
							unit
						</span>
						<Select.Trigger>
							<Select.Value>{unitLabel(unit, shown)}</Select.Value>
							<Select.Indicator />
						</Select.Trigger>
						<Select.Popover>
							<ListBox>
								{units.map((item) => (
									<ListBox.Item key={item.id} id={item.id} textValue={item.label}>
										{unitLabel(item, shown)}
										<ListBox.ItemIndicator />
									</ListBox.Item>
								))}
							</ListBox>
						</Select.Popover>
					</Select>
				)}
			</div>
		</div>
	);
}
