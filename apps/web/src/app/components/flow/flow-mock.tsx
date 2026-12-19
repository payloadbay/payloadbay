"use client";

import { Chip } from "@heroui/react";
import type { FlowNodeOf } from "@contracts/flow";
import { api } from "@lib/api-client";
import { cn } from "@lib/cn";
import { formatTime } from "@lib/format";
import { NodeIcon } from "./flow-icons";
import { renderTemplate, type NodeRun, type RequestPayload } from "./flow-run";
import type { Connection, Destination } from "./flow-setup";

export type SendNode = FlowNodeOf<"send"> | FlowNodeOf<"message">;

/** What a send would have gone out with in a test: nothing leaves, so this is the request as it would be made. */
export type MockedRequest = {
	/** Where it goes: the destination, or the chat connection. */
	to: string;
	/** `POST https://...` for a destination; null for a chat service, which only shows the message. */
	line: string | null;
	contentType: string;
	body: string;
	chat: boolean;
};

/** The outcome of sending for real, kept until the node changes. */
export type SentResult = { of: string; ok: boolean; text: string };

type Context = {
	connections: Connection[];
	destination: Destination | null;
	payload: RequestPayload | null;
};

/** The request a Send or chat node would make for this run. */
export function mockedRequest(node: SendNode, run: NodeRun, context: Context): MockedRequest {
	if (node.type === "message") {
		const connection = context.connections.find((item) => item.id === node.connection);

		return {
			to: connection?.name ?? "Not connected",
			line: null,
			contentType: "application/json",
			body: renderTemplate(run.scope, node.text),
			chat: true,
		};
	}

	const urls = context.destination?.targets.map((target) => target.deliveryUrl ?? target.name) ?? [];
	const body = node.body === "template" ? renderTemplate(run.scope, node.template ?? "") : (context.payload?.text ?? (typeof run.scope.body === "string" ? run.scope.body : JSON.stringify(run.scope.body, null, 2)));
	const contentType = node.body === "template" ? node.contentType || "application/json" : context.payload?.contentType || run.scope.contentType || "application/octet-stream";

	return {
		to: context.destination?.name ?? "No destination",
		line: urls.length ? `POST ${urls.join(", ")}` : null,
		contentType,
		body,
		chat: false,
	};
}

/** Whether a node can be sent for real right now: a chat node needs its connection, a Send node a destination. */
export const canSendForReal = (node: SendNode, context: Context) => (node.type === "message" ? Boolean(node.connection) : Boolean(context.destination?.targets[0]));

/** Sends what the node would send, once, so its author sees it arrive. Only the first of a destination's apps gets it. */
export async function sendForReal(node: SendNode, run: NodeRun, context: Context & { endpointId: string }): Promise<SentResult> {
	const of = JSON.stringify(node);
	const request = mockedRequest(node, run, context);
	if (node.type === "message") {
		const result = await api<{ sent: boolean; status: number | null; message: string | null }>(`/endpoints/${context.endpointId}/flow/message-test`, { method: "POST", json: { connection: node.connection, text: request.body || node.text } });

		return { of, ok: result.sent, text: result.sent ? `Sent at ${formatTime(new Date())}. Check the channel.` : (result.message ?? `The service answered ${result.status ?? "nothing"}.`) };
	}

	const target = context.destination!.targets[0];
	const result = await api<{ delivered: boolean; status: number | null }>(`/targets/${target.id}/test`, { method: "POST", json: { body: request.body, contentType: request.contentType } });

	return { of, ok: result.delivered, text: result.status === null ? `${target.name} didn't answer.` : `Sent for real. ${target.name} answered ${result.status}.` };
}

/** The request a send would make, shown as it would arrive: an HTTP request, or a chat message. */
type MockedCardProps = {
	node: SendNode;
	request: MockedRequest;
	sent?: Pick<SentResult, "ok" | "text">;
	className?: string;
};

export function MockedCard({ node, request, sent, className }: MockedCardProps) {
	return (
		<div className={cn("border-border bg-surface min-w-0 rounded-xl border", className)}>
			<div className='border-border flex min-w-0 items-center gap-2 border-b px-3 py-2'>
				<NodeIcon node={node} size={18} />
				<span className='min-w-0 flex-1 truncate text-sm font-medium'>{request.to}</span>
				{sent ? (
					<Chip size='sm' variant='soft' color={sent.ok ? "success" : "danger"}>
						{sent.ok ? "Sent" : "Failed"}
					</Chip>
				) : (
					<Chip size='sm' variant='soft'>
						Mocked
					</Chip>
				)}
			</div>
			<div className='flex min-w-0 flex-col gap-2 p-3'>
				{request.line && <p className='text-muted truncate font-mono text-xs'>{request.line}</p>}
				{!request.chat && <p className='text-muted font-mono text-xs'>content-type: {request.contentType}</p>}
				{request.chat ? <p className='bg-surface-secondary rounded-2xl rounded-tl-md px-3 py-2 text-sm wrap-anywhere whitespace-pre-wrap'>{request.body || <span className='text-muted'>Write the message to see it here.</span>}</p> : <pre className='max-h-60 overflow-auto font-mono text-[13px] wrap-anywhere whitespace-pre-wrap'>{request.body || <span className='text-muted'>No body</span>}</pre>}
				{sent && <p className={cn("text-xs", sent.ok ? "text-success" : "text-danger")}>{sent.text}</p>}
			</div>
		</div>
	);
}
