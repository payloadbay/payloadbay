"use client";

import { Button, Modal } from "@heroui/react";
import { IconInfoCircle } from "@tabler/icons-react";
import type { ReactNode } from "react";

export const scriptingDocsUrl = "https://github.com/payloadbay/payloadbay/blob/master/docs/api.md#write-test-and-publish-a-script";

const ingressExample = `export async function POST(ctx: IngressContext): Promise<IngressDecision> {
	return ctx.accept({
		event: { body: ctx.request.body, contentType: ctx.request.contentType },
		response: { status: 202, body: "Accepted" },
	});
}`;

const processingExample = `return ctx.complete();`;

const helperExample = `import { describe } from "@shared/DemoHelpers";

const secret = ctx.secrets.SIGNING_SECRET;`;

function Code({ children }: { children: ReactNode }) {
	return <code className='bg-field-background rounded px-1 font-mono text-xs'>{children}</code>;
}

function Sample({ children }: { children: string }) {
	// Long lines scroll inside the sample with a visible bar instead of being cut at the edge.
	return (
		<pre className='bg-field-background mt-2 overflow-x-auto rounded-lg p-3 font-mono text-xs [scrollbar-width:thin]' tabIndex={0}>
			<code>{children}</code>
		</pre>
	);
}

/** A short reference next to the editor; the full lifecycle lives in the docs. */
export function ScriptingGuide() {
	return (
		<Modal>
			<Button size='sm' variant='ghost'>
				<IconInfoCircle size={18} aria-hidden='true' />
				Scripting guide
			</Button>
			<Modal.Backdrop>
				<Modal.Container size='lg'>
					<Modal.Dialog>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Scripting guide</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='flex flex-col gap-5'>
							<section>
								<h3 className='font-semibold'>Ingress script</h3>
								<p className='text-muted mt-1 text-sm'>
									Export a handler per HTTP method and answer with <Code>ctx.accept</Code>, <Code>ctx.respondOnly</Code> or <Code>ctx.reject</Code>.
								</p>
								<Sample>{ingressExample}</Sample>
							</section>
							<section>
								<h3 className='font-semibold'>Processing script</h3>
								<p className='text-muted mt-1 text-sm'>
									Runs for each accepted event. Return <Code>ctx.complete()</Code> to deliver it to the destination, or <Code>ctx.retry()</Code> or <Code>ctx.fail()</Code>. Call <Code>ctx.setTarget(&quot;name&quot;)</Code> first to pick the target.
								</p>
								<Sample>{processingExample}</Sample>
							</section>
							<section>
								<h3 className='font-semibold'>Helpers and secrets</h3>
								<p className='text-muted mt-1 text-sm'>
									Import helpers from Shared code and read values you add under Secrets as <Code>ctx.secrets.NAME</Code>.
								</p>
								<Sample>{helperExample}</Sample>
							</section>
							<section>
								<h3 className='font-semibold'>Save, test, publish</h3>
								<p className='text-muted mt-1 text-sm'>Save the draft, try it in Script test, then publish it as a new version under Versions.</p>
							</section>
						</Modal.Body>
						<Modal.Footer>
							<a href={scriptingDocsUrl} target='_blank' rel='noreferrer' className='button button--ghost'>
								Read the full guide
							</a>
							<Button slot='close'>Got it</Button>
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
