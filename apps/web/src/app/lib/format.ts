/**
 * The app's one locale. Every user-facing date, number and size is formatted
 * here, never with the browser locale. When translations arrive, this is the
 * only place that changes.
 */
export const APP_LOCALE = "en-US";

type DateInput = Date | string | number;

const toDate = (value: DateInput) => (value instanceof Date ? value : new Date(value));

const numberFormat = new Intl.NumberFormat(APP_LOCALE);

const compactFormat = new Intl.NumberFormat(APP_LOCALE, { notation: "compact", maximumFractionDigits: 1 });

const percentFormat = new Intl.NumberFormat(APP_LOCALE, { style: "percent", maximumFractionDigits: 0 });

const dateFormat = new Intl.DateTimeFormat(APP_LOCALE, { day: "numeric", month: "short", year: "numeric" });

const timeFormat = new Intl.DateTimeFormat(APP_LOCALE, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const timeWithSecondsFormat = new Intl.DateTimeFormat(APP_LOCALE, {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});

const weekdayFormat = new Intl.DateTimeFormat(APP_LOCALE, { weekday: "short" });

const shortDateFormat = new Intl.DateTimeFormat(APP_LOCALE, { day: "numeric", month: "short" });

/** "1,301" */
export function formatNumber(value: number | bigint) {
	return numberFormat.format(value);
}

/** "1.3K" */
export function formatCompact(value: number) {
	return compactFormat.format(value);
}

/** "99%". Takes a ratio between 0 and 1. */
export function formatPercent(ratio: number) {
	return percentFormat.format(ratio);
}

/** "1,301 bytes", "12.4 KB", "3.1 MB" */
export function formatBytes(bytes: number) {
	if (bytes < 1024) return `${formatNumber(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;

	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes / 1024;
	let unit = 0;

	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}

	return `${new Intl.NumberFormat(APP_LOCALE, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}

/** "6 Dec 2026" */
export function formatDate(value: DateInput) {
	return dateFormat.format(toDate(value));
}

/** "14:02" */
export function formatTime(value: DateInput, options: { seconds?: boolean } = {}) {
	return (options.seconds ? timeWithSecondsFormat : timeFormat).format(toDate(value));
}

/** "6 Dec 2026, 14:02" */
export function formatDateTime(value: DateInput, options: { seconds?: boolean } = {}) {
	return `${formatDate(value)}, ${formatTime(value, options)}`;
}

/** When something ends: "15:40" today, otherwise "Dec 7, 15:40". */
export function formatUntil(value: DateInput, now: Date = new Date()) {
	const date = toDate(value);

	return date.toDateString() === now.toDateString() ? formatTime(date) : `${shortDateFormat.format(date)}, ${formatTime(date)}`;
}

const rangeFormat = new Intl.DateTimeFormat(APP_LOCALE, {
	day: "numeric",
	month: "short",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

const rangeWithYearFormat = new Intl.DateTimeFormat(APP_LOCALE, {
	day: "numeric",
	month: "short",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

/** "Dec 5, 23:10 – Dec 6, 23:10"; the year shows only when the range leaves the current year. */
export function formatDateTimeRange(from: DateInput, to: DateInput, now: DateInput = new Date()) {
	const start = toDate(from);
	const end = toDate(to);
	const year = toDate(now).getFullYear();
	const format = start.getFullYear() === year && end.getFullYear() === year ? rangeFormat : rangeWithYearFormat;

	return format.formatRange(start, end);
}

/** Memory held over time, from mebibyte-milliseconds: GB-seconds while small, GB-hours from one hour on. */
export function formatMemoryTime(memoryMibMs: number) {
	const seconds = memoryMibMs / 1024 / 1000;
	const [value, unit] = seconds < 3600 ? [seconds, "GB-s"] : [seconds / 3600, "GB-h"];

	return `${new Intl.NumberFormat(APP_LOCALE, value > 0 && value < 1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 }).format(value)} ${unit}`;
}

/** "41 ms", "1.2 s", "4 min 12 s", "4 hr 48 min" */
export function formatElapsed(milliseconds: number) {
	if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;

	const seconds = milliseconds / 1000;

	if (seconds < 60) return `${new Intl.NumberFormat(APP_LOCALE, { maximumFractionDigits: 1 }).format(seconds)} s`;

	const minutes = Math.floor(seconds / 60);

	if (minutes < 60) return `${minutes} min ${Math.round(seconds % 60)} s`;

	const hours = Math.floor(minutes / 60);

	if (hours < 48) return `${hours} hr ${minutes % 60} min`;

	return `${Math.floor(hours / 24)} days ${hours % 24} hr`;
}

/**
 * Relative time for lists: "Just now", "5 min ago", "5 hr ago", then
 * "Yesterday 22:15", then "Fri 21:09", then "6 Dec 2026". Future times read
 * "in 5 min".
 */
export function formatRelative(value: DateInput, now: Date = new Date()) {
	const date = toDate(value);
	const diff = now.getTime() - date.getTime();
	const future = diff < 0;
	const abs = Math.abs(diff);
	const minute = 60_000;
	const hour = 60 * minute;

	const phrase = (text: string) => (future ? `in ${text}` : `${text} ago`);

	if (abs < 45_000) return future ? "In a moment" : "Just now";
	if (abs < hour) return phrase(`${Math.max(1, Math.round(abs / minute))} min`);
	if (abs < 12 * hour) return phrase(`${Math.round(abs / hour)} hr`);

	const startOfToday = new Date(now);
	startOfToday.setHours(0, 0, 0, 0);
	const dayDiff = Math.round((startOfToday.getTime() - new Date(date).setHours(0, 0, 0, 0)) / (24 * hour));

	if (dayDiff === 0) return `Today ${formatTime(date)}`;
	if (dayDiff === 1) return `Yesterday ${formatTime(date)}`;
	if (dayDiff === -1) return `Tomorrow ${formatTime(date)}`;
	if (dayDiff > 1 && dayDiff < 7) return `${weekdayFormat.format(date)} ${formatTime(date)}`;
	if (date.getFullYear() === now.getFullYear()) return shortDateFormat.format(date);

	return formatDate(date);
}

/** Count with a singular or plural noun: "1 attempt", "107 attempts". */
export function pluralize(count: number, singular: string, plural = `${singular}s`) {
	return `${formatNumber(count)} ${count === 1 ? singular : plural}`;
}

/** A whole time span in the largest even unit: "30 seconds", "5 minutes", "1 hour", "1 day". */
export function formatSpan(seconds: number) {
	if (seconds > 0 && seconds % 86400 === 0) return pluralize(seconds / 86400, "day");
	if (seconds > 0 && seconds % 3600 === 0) return pluralize(seconds / 3600, "hour");
	if (seconds > 0 && seconds % 60 === 0) return pluralize(seconds / 60, "minute");

	return pluralize(seconds, "second");
}

/** A failure rule as one sentence, the same on every page and in screen reader labels: "3 operations fail within 15 minutes". */
export function ruleSentence(rule: { count: number; windowSeconds: number }) {
	return `${formatNumber(rule.count)} ${rule.count === 1 ? "operation fails" : "operations fail"} within ${formatSpan(rule.windowSeconds)}`;
}
