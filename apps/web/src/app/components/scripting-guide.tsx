"use client";

import { Button, Modal } from "@heroui/react";
import { IconInfoCircle } from "@tabler/icons-react";
import type { ReactNode } from "react";

export const scriptingDocsUrl = "https://github.com/payloadbay/payloadbay/blob/master/docs/api.md#write-test-and-publish-a-flow";

const middlewareExample = `return ctx.continue({
	request: { headers: { ...ctx.request.headers, "x-source": "shop" } },
});`;

const helperExample = `import { describe } from "@shared/DemoHelpers";

return { summary: describe(body) };`;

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
				Code guide
			</Button>
			<Modal.Backdrop>
				<Modal.Container size='lg'>
					<Modal.Dialog>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Code guide</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='flex flex-col gap-5'>
							<section>
								<h3 className='font-semibold'>Middleware</h3>
								<p className='text-muted mt-1 text-sm'>
									Runs before the flow of every route it applies to. Return <Code>ctx.continue()</Code> to go on, with changes to the request if you need them, or <Code>ctx.reject()</Code> to stop it there.
								</p>
								<Sample>{middlewareExample}</Sample>
							</section>
							<section>
								<h3 className='font-semibold'>Helpers</h3>
								<p className='text-muted mt-1 text-sm'>Functions you write once and import in middleware or in the Code nodes of a flow.</p>
								<Sample>{helperExample}</Sample>
							</section>
							<section>
								<h3 className='font-semibold'>Secrets</h3>
								<p className='text-muted mt-1 text-sm'>
									Middleware reads them as <Code>ctx.secrets.NAME</Code>, a Code node as <Code>secrets.NAME</Code>.
								</p>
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
