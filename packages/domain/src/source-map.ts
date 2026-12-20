const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeSegment(segment: string) {
	const values: number[] = [];
	let shift = 0;
	let value = 0;
	for (const char of segment) {
		const digit = digits.indexOf(char);
		value += (digit & 31) << shift;
		if (digit & 32) shift += 5;
		else {
			values.push(value & 1 ? -(value >> 1) : value >> 1);
			shift = 0;
			value = 0;
		}
	}

	return values;
}

/** The source line (1-based) and file a position of a bundle comes from. */
function originalPosition(map: { mappings: string }, line: number, column: number) {
	let source = 0;
	let original = 0;
	let best: { source: number; line: number } | undefined;
	const lines = map.mappings.split(";");
	for (let index = 0; index < Math.min(line, lines.length); index += 1) {
		let generated = 0;
		for (const segment of lines[index].split(",").filter(Boolean)) {
			const [columnDelta, sourceDelta, lineDelta] = decodeSegment(segment);
			generated += columnDelta;
			if (sourceDelta === undefined) continue;
			source += sourceDelta;
			original += lineDelta;
			if (index === line - 1 && (generated <= column || !best)) best = { source, line: original + 1 };
		}
	}

	return best;
}

/**
 * The line of a stage body an error was thrown at, from its stack and the bundle's source map; undefined when no frame
 * of the stack lies in that body.
 */
export function generatedLine(stack: string, sourceMap: Record<string, unknown>, body: string) {
	const map = sourceMap as { mappings?: unknown; sourcesContent?: unknown };
	if (typeof map.mappings !== "string" || !Array.isArray(map.sourcesContent)) return undefined;
	for (const frame of stack.matchAll(/bundle\.js:(\d+):(\d+)/g)) {
		const position = originalPosition({ mappings: map.mappings }, Number(frame[1]), Number(frame[2]) - 1);
		const content: unknown = position && map.sourcesContent[position.source];
		if (!position || typeof content !== "string") continue;
		const start = content.indexOf(body);
		if (start < 0) continue;
		const line = position.line - (content.slice(0, start).split("\n").length - 1);
		if (line >= 1) return line;
	}

	return undefined;
}
