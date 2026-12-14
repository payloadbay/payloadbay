"use client";

import { useState } from "react";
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

/** A duration entered as a number and a unit (for example 15 seconds or 2 hours); the value stays in seconds. */
export function DurationField({ label, value, onChange, units, min, max, description, showError = false }: DurationFieldProps) {
	const [unit, setUnit] = useState(() => splitDuration(value, units).unit);
	const [touched, setTouched] = useState(false);

	const shown = value / unit.seconds;
	const error = touched || showError ? durationError(value, min, max) : null;

	return (
		<div className='flex flex-col gap-1'>
			<div className='flex items-start gap-2'>
				<NumberField variant='secondary' validationBehavior='aria' className='min-w-0 flex-1' value={shown} minValue={min / unit.seconds} maxValue={max / unit.seconds} formatOptions={{ maximumFractionDigits: 2 }} isInvalid={Boolean(error)} onBlur={() => setTouched(true)} onChange={(next) => onChange(Number.isNaN(next) ? Number.NaN : Math.round(next * unit.seconds))}>
					<Label>{label}</Label>
					<NumberField.Group>
						<NumberField.DecrementButton />
						<NumberField.Input {...plainFieldProps} />
						<NumberField.IncrementButton />
					</NumberField.Group>
					<FieldError>{error}</FieldError>
				</NumberField>
				<Select
					variant='secondary'
					aria-label={label + " unit"}
					className='mt-6 w-32 shrink-0'
					value={unit.id}
					onChange={(key) => {
						const next = units.find((candidate) => candidate.id === key);
						if (next) setUnit(next);
					}}
				>
					<Select.Trigger>
						<Select.Value />
						<Select.Indicator />
					</Select.Trigger>
					<Select.Popover>
						<ListBox>
							{units.map((item) => (
								<ListBox.Item key={item.id} id={item.id} textValue={item.label}>
									{item.label}
									<ListBox.ItemIndicator />
								</ListBox.Item>
							))}
						</ListBox>
					</Select.Popover>
				</Select>
			</div>
			{description && <Description>{description}</Description>}
		</div>
	);
}
