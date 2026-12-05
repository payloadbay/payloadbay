/** Headers typed one per line as `Name: value`. Blank lines are ignored. */
export function parseHeaderLines(text: string): { headers: Record<string, string>; error?: string } {
	const headers: Record<string, string> = {};

	for (const [index, raw] of text.split("\n").entries()) {
		const line = raw.trim();
		if (!line) continue;
		const colon = line.indexOf(":");
		const name = colon > 0 ? line.slice(0, colon).trim() : "";
		if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) return { headers: {}, error: `Line ${index + 1} needs a header name, a colon and a value, like "Authorization: Bearer abc".` };
		headers[name] = line.slice(colon + 1).trim();
	}

	return { headers };
}
