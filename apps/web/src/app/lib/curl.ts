/** The JSON body of a test event sent from the dashboard or with the copied curl command. */
export const testEventBody = '{"type":"payloadbay.test","message":"Test event from Payload Bay"}';

/** A ready to run curl command that posts a small JSON test event to a receiving URL. */
export function testCurl(url: string) {
	return `curl -X POST '${url}' -H 'content-type: application/json' -d '${testEventBody}'`;
}

/** Posts the test event from the browser, the way a provider would. Resolves with the receiving URL's answer. */
export async function sendTestRequest(url: string) {
	const response = await fetch(url, {
		method: "POST",
		credentials: "omit",
		headers: { "content-type": "application/json" },
		redirect: "error",
		signal: AbortSignal.timeout(15000),
		body: testEventBody,
	});

	return { status: response.status, ok: response.ok };
}
