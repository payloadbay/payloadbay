"use client";

import { useContext, type ComponentProps, type ReactNode, type SelectHTMLAttributes } from "react";
import { Button as ColorTrigger, ColorPickerStateContext, NumberFieldStateContext, composeRenderProps, useLocale } from "react-aria-components";
import { Checkbox, CheckboxGroup, ColorArea, ColorField, ColorPicker, ColorSlider, ColorSwatch, Description, FieldError, Label, ListBox, NumberField, Radio, RadioGroup, Select, Slider, Switch } from "@heroui/react";
import { IconChevronDown, IconSelector } from "@tabler/icons-react";
import NumberFlow from "@number-flow/react";
import { cn } from "@lib/cn";

const indicator = "static m-0 inline-flex size-3 flex-[0_0_12px] translate-none items-center justify-center inset-auto self-center transform-none";
const fieldSurface = "bg-[var(--field-background,var(--default))]";
const choiceCard = "border-border bg-surface relative flex min-w-32.5 flex-col items-stretch gap-1 rounded-2xl border px-5 py-4 transition-[border-color] duration-150 data-selected:border-accent data-selected:outline-2 data-selected:outline-solid data-selected:-outline-offset-1 data-selected:outline-accent motion-reduce:transition-none";
const choiceControl = "absolute end-4 top-3";
const choiceLabel = "pe-6 text-sm font-medium";

export type SelectOption = { id: string; label: string; isDisabled?: boolean };

export type InlineSelectProps = Omit<ComponentProps<typeof Select>, "children"> & { label: string; options: SelectOption[] };

export function InlineSelect({ label, options, ...props }: InlineSelectProps) {
	return (
		<Select variant='primary' {...props} aria-label={label} className={composeRenderProps(props.className, (className) => cn("w-full max-w-none min-w-0", className))}>
			<Select.Trigger className='text-muted hover:text-foreground flex h-6 min-h-0 w-full min-w-0 items-center gap-2 rounded-[calc(var(--radius)*0.75)] border-0 bg-transparent px-1 py-0.5 text-sm shadow-none hover:bg-transparent'>
				<Select.Value className='min-w-0 flex-1 p-0' />
				<Select.Indicator className={indicator}>
					<IconSelector size={12} />
				</Select.Indicator>
			</Select.Trigger>
			<Select.Popover className='min-w-[max(192px,var(--trigger-width))]'>
				<ListBox>
					{options.map((option) => (
						<ListBox.Item id={option.id} key={option.id} textValue={option.label} isDisabled={option.isDisabled}>
							{option.label}
						</ListBox.Item>
					))}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

export function CellSelect({ label, options, ...props }: InlineSelectProps) {
	return (
		<Select {...props} variant='secondary' aria-label={label} className={composeRenderProps(props.className, (className) => cn("w-full max-w-none min-w-0", className))}>
			<Select.Trigger className='text-field-foreground flex h-9 min-h-0 w-full min-w-0 items-center gap-3 border-0 bg-transparent px-3 text-sm shadow-none hover:bg-transparent'>
				<span className='text-sm font-medium'>{label}</span>
				<Select.Value className='text-muted ml-auto min-w-0 flex-1 p-0 text-end text-sm' />
				<Select.Indicator className={indicator}>
					<IconSelector size={12} />
				</Select.Indicator>
			</Select.Trigger>
			<Select.Popover placement='bottom end' className='min-w-(--trigger-width)'>
				<ListBox>
					{options.map((option) => (
						<ListBox.Item id={option.id} key={option.id} textValue={option.label} isDisabled={option.isDisabled}>
							{option.label}
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

export function NativeSelect({ label, children, fullWidth = false, className, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; fullWidth?: boolean }) {
	return (
		<label className={cn("relative inline-flex items-center", fullWidth ? "w-full" : "w-fit")}>
			<span className='sr-only'>{label}</span>
			<select {...props} className={cn(fieldSurface, "text-foreground focus-visible:outline-focus min-h-8 appearance-none rounded-lg border border-transparent py-1 pr-7 pl-2 font-[inherit] text-sm focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50", fullWidth ? "w-full" : "w-auto", className)}>
				{children}
			</select>
			<IconChevronDown aria-hidden='true' className='text-muted pointer-events-none absolute end-2 size-3' />
		</label>
	);
}

export function CellSlider({ label, ...props }: Omit<ComponentProps<typeof Slider>, "children"> & { label: string }) {
	return (
		<Slider {...props} aria-label={label} orientation='horizontal' className={composeRenderProps(props.className, (className) => cn("group/cell block w-full min-w-35 gap-2 p-0 text-[13px]", className))}>
			<Slider.Track className={cn(fieldSurface, "h-9 w-full overflow-hidden rounded-(--field-radius,12px) border-x-0")}>
				<Slider.Fill className='bg-default rounded-none' />
				<Slider.Thumb className='top-1/2 h-full rounded-none border-0 bg-transparent shadow-none before:hidden after:h-4 after:w-0.5 after:bg-foreground after:opacity-0 after:shadow-none after:transition-[opacity,transform] after:duration-150 group-hover/cell:after:scale-y-120 group-hover/cell:after:opacity-70 data-dragging:after:scale-y-120 data-dragging:after:opacity-70 data-focus-visible:after:scale-y-120 data-focus-visible:after:opacity-70' />
				<span className='pointer-events-none absolute start-3 top-1/2 z-1 max-w-[60%] -translate-y-1/2 text-sm font-medium'>{label}</span>
				<Slider.Output className='text-muted pointer-events-none absolute end-3 top-1/2 z-1 -translate-y-1/2 text-sm' />
			</Slider.Track>
		</Slider>
	);
}

export function CellSwitch({ label, ...props }: Omit<ComponentProps<typeof Switch>, "children"> & { label: string }) {
	return (
		<Switch {...props} className={composeRenderProps(props.className, (className) => cn("flex w-full flex-row items-center justify-between gap-4 text-[13px]", className))}>
			<Switch.Content className={cn(fieldSurface, "flex min-h-9 w-full items-center justify-between rounded-(--field-radius,12px) px-3 text-sm")}>
				<Label>{label}</Label>
				<Switch.Control>
					<Switch.Thumb />
				</Switch.Control>
			</Switch.Content>
		</Switch>
	);
}

function ColorValue() {
	const state = useContext(ColorPickerStateContext);

	return <span className='text-muted text-sm'>{state?.color.toString("hex").toUpperCase()}</span>;
}

function HexField() {
	const state = useContext(ColorPickerStateContext);

	return (
		<ColorField
			aria-label='Hex color'
			value={state?.color}
			onChange={(color) => {
				if (color) state?.setColor(color);
			}}
		>
			<Label>Hex color</Label>
			<ColorField.Group variant='secondary'>
				<ColorField.Input />
			</ColorField.Group>
		</ColorField>
	);
}

export function CellColorPicker({ label, isDisabled, ...props }: Omit<ComponentProps<typeof ColorPicker>, "children"> & { label: string; isDisabled?: boolean }) {
	return (
		<ColorPicker {...props} className={cn("flex w-full", props.className)}>
			<ColorTrigger
				className={cn(fieldSurface, "text-[var(--field-foreground,var(--foreground))] data-hovered:bg-[var(--field-hover,var(--default-hover))] data-focus-visible:outline-focus flex min-h-9 w-full items-center gap-3 rounded-(--field-radius,12px) border-[var(--field-border,transparent)] border-[length:var(--border-width-field,0px)] px-3 py-1.5 text-sm transition-colors duration-150 data-disabled:opacity-50 data-focus-visible:outline-2 data-focus-visible:outline-offset-2")}
				aria-label={label}
				isDisabled={isDisabled}
			>
				<span className='min-w-0 flex-1 text-start font-medium'>{label}</span>
				<ColorValue />
				<ColorSwatch className='size-5 shrink-0 rounded-full' />
			</ColorTrigger>
			<ColorPicker.Popover placement='bottom end' className='flex w-[min(260px,calc(100vw-32px))] flex-col gap-3 p-2'>
				<ColorArea className='h-47.5 w-full max-w-none' aria-label='Color saturation and brightness' colorSpace='hsb' xChannel='saturation' yChannel='brightness'>
					<ColorArea.Thumb />
				</ColorArea>
				<ColorSlider className='w-full' aria-label='Hue' channel='hue' colorSpace='hsb'>
					<ColorSlider.Track>
						<ColorSlider.Thumb />
					</ColorSlider.Track>
				</ColorSlider>
				<HexField />
			</ColorPicker.Popover>
		</ColorPicker>
	);
}

function StepperValue({ formatOptions }: { formatOptions?: Intl.NumberFormatOptions }) {
	const state = useContext(NumberFieldStateContext);

	const { locale } = useLocale();

	const { notation, ...format } = formatOptions ?? {};

	return (
		<span className='flex h-8 min-w-6 items-center justify-center px-1.5 py-0 text-sm leading-none font-semibold' aria-hidden='true'>
			{notation && notation !== "standard" && notation !== "compact" ? state?.inputValue : <NumberFlow value={Number.isFinite(state?.numberValue) ? state!.numberValue : 0} locales={locale} format={{ ...format, notation }} />}
		</span>
	);
}

export function NumberStepper({ label, ...props }: Omit<ComponentProps<typeof NumberField>, "children"> & { label: string }) {
	return (
		<NumberField variant='secondary' {...props} aria-label={label}>
			<NumberField.Group className='bg-default inline-flex w-max items-center gap-0 rounded-full border-0 p-0.5'>
				<NumberField.DecrementButton aria-label={`Decrease ${label}`} className='bg-surface text-muted hover:text-foreground size-8 min-h-8 min-w-8 rounded-full border-0 [&_svg]:size-4' />
				<StepperValue formatOptions={props.formatOptions} />
				<NumberField.Input className='pointer-events-none absolute size-px p-0 opacity-0' tabIndex={-1} />
				<NumberField.IncrementButton aria-label={`Increase ${label}`} className='bg-surface text-muted hover:text-foreground size-8 min-h-8 min-w-8 rounded-full border-0 [&_svg]:size-4' />
			</NumberField.Group>
			<FieldError />
		</NumberField>
	);
}

export type Choice = {
	value: string;
	label: string;
	description?: string;
	icon?: ReactNode;
	isDisabled?: boolean;
};

export function CheckboxButtonGroup({ label, options, ...props }: Omit<ComponentProps<typeof CheckboxGroup>, "children"> & { label: string; options: Choice[] }) {
	return (
		<CheckboxGroup variant='secondary' {...props}>
			<Label>{label}</Label>
			<div className='flex flex-col flex-wrap gap-3'>
				{options.map((item) => (
					<Checkbox variant='secondary' value={item.value} key={item.value} isDisabled={item.isDisabled} className='contents'>
						<Checkbox.Content className={choiceCard}>
							<Checkbox.Control className={choiceControl}>
								<Checkbox.Indicator />
							</Checkbox.Control>
							{item.icon}
							<span className={choiceLabel}>{item.label}</span>
							{item.description && <Description>{item.description}</Description>}
						</Checkbox.Content>
					</Checkbox>
				))}
			</div>
			<FieldError />
		</CheckboxGroup>
	);
}

export function RadioButtonGroup({ label, options, ...props }: Omit<ComponentProps<typeof RadioGroup>, "children"> & { label: string; options: Choice[] }) {
	return (
		<RadioGroup variant='secondary' {...props}>
			<Label>{label}</Label>
			<div className='flex flex-col flex-wrap gap-3'>
				{options.map((item) => (
					<Radio value={item.value} key={item.value} isDisabled={item.isDisabled} className='contents'>
						<Radio.Content className={choiceCard}>
							<Radio.Control className={choiceControl}>
								<Radio.Indicator />
							</Radio.Control>
							{item.icon}
							<span className={choiceLabel}>{item.label}</span>
							{item.description && <Description>{item.description}</Description>}
						</Radio.Content>
					</Radio>
				))}
			</div>
			<FieldError />
		</RadioGroup>
	);
}
