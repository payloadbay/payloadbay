export type DiffLine = {
	kind: "same" | "add" | "remove";
	text: string;
	/** Line number in the old text. */
	before?: number;
	/** Line number in the new text. */
	after?: number;
};

export type DiffRow = DiffLine | { kind: "skip"; count: number };

/** Largest comparison (old lines × new lines) worked out in the browser. */
const maxCells = 4_000_000;

/** Line diff of two texts (longest common subsequence). Returns null when the texts are too large to compare. */
export function diffLines(beforeText: string, afterText: string): DiffLine[] | null {
	const before = beforeText.split("\n");
	const after = afterText.split("\n");

	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;

	let endBefore = before.length;
	let endAfter = after.length;
	while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
		endBefore--;
		endAfter--;
	}

	const oldMiddle = before.slice(start, endBefore);
	const newMiddle = after.slice(start, endAfter);

	if (oldMiddle.length * newMiddle.length > maxCells) return null;

	const width = newMiddle.length + 1;
	const table = new Uint32Array((oldMiddle.length + 1) * width);

	for (let i = oldMiddle.length - 1; i >= 0; i--) for (let j = newMiddle.length - 1; j >= 0; j--) table[i * width + j] = oldMiddle[i] === newMiddle[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);

	const lines: DiffLine[] = before.slice(0, start).map((text, index) => ({
		kind: "same",
		text,
		before: index + 1,
		after: index + 1,
	}));

	let i = 0;
	let j = 0;

	while (i < oldMiddle.length || j < newMiddle.length) {
		if (i < oldMiddle.length && j < newMiddle.length && oldMiddle[i] === newMiddle[j]) {
			lines.push({
				kind: "same",
				text: oldMiddle[i],
				before: start + i + 1,
				after: start + j + 1,
			});
			i++;
			j++;
		} else if (j < newMiddle.length && (i >= oldMiddle.length || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
			lines.push({ kind: "add", text: newMiddle[j], after: start + j + 1 });
			j++;
		} else {
			lines.push({ kind: "remove", text: oldMiddle[i], before: start + i + 1 });
			i++;
		}
	}

	for (let k = 0; k < before.length - endBefore; k++)
		lines.push({
			kind: "same",
			text: before[endBefore + k],
			before: endBefore + k + 1,
			after: endAfter + k + 1,
		});

	return lines;
}

/** Keeps `context` unchanged lines around each change and folds the rest into "N unchanged lines" rows. */
export function foldUnchanged(lines: DiffLine[], context = 3): DiffRow[] {
	const near = lines.map((line, index) => line.kind !== "same" || lines.slice(Math.max(0, index - context), index + context + 1).some((other) => other.kind !== "same"));
	const rows: DiffRow[] = [];
	let skipped = 0;

	lines.forEach((line, index) => {
		if (near[index]) {
			if (skipped) rows.push({ kind: "skip", count: skipped });
			skipped = 0;
			rows.push(line);
		} else skipped++;
	});

	if (skipped) rows.push({ kind: "skip", count: skipped });

	return rows;
}
