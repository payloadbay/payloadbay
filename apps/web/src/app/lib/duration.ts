export type DurationUnit = { id: "seconds" | "minutes" | "hours" | "days"; label: string; seconds: number };

export const durationUnits: Record<DurationUnit["id"], DurationUnit> = {
	seconds: { id: "seconds", label: "seconds", seconds: 1 },
	minutes: { id: "minutes", label: "minutes", seconds: 60 },
	hours: { id: "hours", label: "hours", seconds: 3600 },
	days: { id: "days", label: "days", seconds: 86400 },
};

/** The largest of the offered units that divides the duration evenly, so 3600 seconds reads as 1 hour. */
export function splitDuration(totalSeconds: number, units: DurationUnit[]) {
	const sorted = [...units].sort((a, b) => b.seconds - a.seconds);
	const unit = sorted.find((candidate) => totalSeconds >= candidate.seconds && totalSeconds % candidate.seconds === 0) ?? sorted[sorted.length - 1]!;

	return { unit, value: totalSeconds / unit.seconds };
}

/** Plain-language duration such as "15 seconds", "1 hour" or "90 minutes". */
export function formatDuration(totalSeconds: number) {
	const { unit, value } = splitDuration(totalSeconds, Object.values(durationUnits));
	const label = value === 1 ? unit.label.slice(0, -1) : unit.label;

	return `${Number(value.toFixed(2))} ${label}`;
}
