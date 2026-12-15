"use client";

import { useState } from "react";
import { Button, Tabs } from "@heroui/react";
import { flowLaneNames, flowLanes, nodeTitle, type FlowDefinition, type FlowLane } from "@contracts/flow";
import type { CompilationDiagnostic } from "@contracts/compilation";
import type { FlowCompilation } from "@sdk/flow/compiler";
import { CodeEditor } from "@components/code-editor";
import { nodeById } from "./flow-model";

type FlowCodeViewProps = {
	flow: FlowDefinition;
	compiled: FlowCompilation | null;
	diagnostics: CompilationDiagnostic[];
	projectId: string;
	bindings: Record<FlowLane, Record<string, string>>;
	onSelectStep: (id: string) => void;
};

/** The two stage scripts the flow compiles to, read-only, with the lines each step owns. */
export function FlowCodeView({ flow, compiled, diagnostics, projectId, bindings, onSelectStep }: FlowCodeViewProps) {
	const [lane, setLane] = useState<FlowLane>("ingress");

	if (!compiled)
		return (
			<div className='border-border text-muted rounded-2xl border border-dashed p-6 text-center text-sm' role='status'>
				The code is generated once the flow has no problems left.
			</div>
		);

	return (
		<Tabs className='min-w-0 w-full' variant='secondary' selectedKey={lane} onSelectionChange={(key) => setLane(key as FlowLane)}>
			<Tabs.ListContainer>
				<Tabs.List aria-label='Generated code'>
					{flowLanes.map((current) => (
						<Tabs.Tab key={current} id={current}>
							{flowLaneNames[current]}
							<Tabs.Indicator />
						</Tabs.Tab>
					))}
				</Tabs.List>
			</Tabs.ListContainer>
			{flowLanes.map((current) => {
				const compilation = compiled[current];
				const regions = compilation.regions.filter((region) => nodeById(flow, region.nodeId));

				return (
					<Tabs.Panel key={current} id={current} className='flex min-w-0 flex-col gap-3 pt-4'>
						{compilation.native ? (
							<p className='text-muted text-sm'>{current === "ingress" ? "Every request is accepted with 200 “ok” and stored as received. This is built in and needs no script." : "Every event is delivered as received. This is built in and needs no script."}</p>
						) : (
							<>
								<p className='text-muted text-sm'>Generated from the flow and saved as the route&apos;s {current} script. Change the flow, not this file.</p>
								<CodeEditor label={`Generated ${current} code`} value={compilation.body} onChange={() => undefined} readOnly diagnostics={diagnostics.filter((diagnostic) => diagnostic.sourceId === current)} helperScope={{ type: "project", id: projectId }} bindings={bindings[current]} heightClassName='h-[min(32rem,60dvh)]' status='Generated' />
								{regions.length > 0 && (
									<div className='flex min-w-0 flex-wrap items-center gap-1.5 text-xs'>
										<span className='text-muted'>Steps in this file:</span>
										{regions.map((region) => (
											<Button key={region.nodeId} size='sm' variant='tertiary' className='h-6 px-2 text-xs' onPress={() => onSelectStep(region.nodeId)}>
												{nodeTitle(nodeById(flow, region.nodeId)!)} · lines {region.start}–{region.end}
											</Button>
										))}
									</div>
								)}
							</>
						)}
					</Tabs.Panel>
				);
			})}
		</Tabs>
	);
}
