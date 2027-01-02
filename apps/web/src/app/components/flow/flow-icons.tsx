import { IconArrowBackUp, IconArrowsSplit2, IconBan, IconBrandDiscord, IconBrandSlack, IconBrandTeams, IconClockPause, IconCode, IconFileCode, IconForms, IconSend, IconShieldCheck, IconTrash, IconWebhook } from "@tabler/icons-react";
import type { FlowNode, FlowNodeType, MessageChannel } from "@contracts/flow";
import { cn } from "@lib/cn";
import { isChannel, type AddableKind } from "./flow-model";

type IconComponent = typeof IconWebhook;

const typeIcons: Record<Exclude<FlowNodeType, "message">, IconComponent> = {
	webhook: IconWebhook,
	verify: IconShieldCheck,
	condition: IconArrowsSplit2,
	set: IconForms,
	code: IconCode,
	respond: IconArrowBackUp,
	send: IconSend,
	drop: IconBan,
	delete: IconTrash,
	retry: IconClockPause,
	script: IconFileCode,
};

const channelIcons: Record<MessageChannel, IconComponent> = { discord: IconBrandDiscord, slack: IconBrandSlack, teams: IconBrandTeams };

/** The request path, the answer and delivery are blue; decisions violet; nodes that shape data teal; deleting is red. */
const tones: Record<Exclude<FlowNodeType, "message">, string> = {
	webhook: "text-accent-soft-foreground",
	respond: "text-accent-soft-foreground",
	send: "text-accent-soft-foreground",
	verify: "text-[color-mix(in_oklab,oklch(0.6_0.19_300)_80%,var(--foreground))]",
	condition: "text-[color-mix(in_oklab,oklch(0.6_0.19_300)_80%,var(--foreground))]",
	retry: "text-[color-mix(in_oklab,oklch(0.6_0.19_300)_80%,var(--foreground))]",
	drop: "text-[color-mix(in_oklab,oklch(0.6_0.19_300)_80%,var(--foreground))]",
	delete: "text-danger-soft-foreground",
	set: "text-[color-mix(in_oklab,oklch(0.62_0.11_205)_80%,var(--foreground))]",
	code: "text-[color-mix(in_oklab,oklch(0.62_0.11_205)_80%,var(--foreground))]",
	script: "text-muted",
};

/** Brand colors, only while the node is connected: an unconnected chat node stays grey. */
const brands: Record<MessageChannel, string> = {
	discord: "text-[#5865F2]",
	slack: "[&>path:nth-of-type(2)]:stroke-[#E01E5A] [&>path:nth-of-type(3)]:stroke-[#36C5F0] [&>path:nth-of-type(4)]:stroke-[#2EB67D] [&>path:nth-of-type(5)]:stroke-[#ECB22E]",
	teams: "text-[#7B83EB]",
};

type KindIconProps = {
	kind: AddableKind | "webhook" | "script";
	size?: number;
	/** Line weight; the large canvas tile draws a little heavier. */
	stroke?: number;
	muted?: boolean;
	className?: string;
};

/** The icon of a kind of node, as the picker and the canvas show it. */
export function KindIcon({ kind, size = 20, stroke = 1.5, muted = false, className }: KindIconProps) {
	if (isChannel(kind)) {
		const Icon = channelIcons[kind];

		return <Icon size={size} stroke={stroke} aria-hidden='true' className={cn("shrink-0", muted ? "text-muted" : brands[kind], className)} />;
	}

	const Icon = typeIcons[kind];

	return <Icon size={size} stroke={stroke} aria-hidden='true' className={cn("shrink-0", muted ? "text-muted" : tones[kind], className)} />;
}

type NodeIconProps = {
	node: FlowNode;
	size?: number;
	stroke?: number;
	connected?: boolean;
	className?: string;
};

/** A node's icon. A chat node is grey until it is connected. */
export function NodeIcon({ node, size, stroke, connected = true, className }: NodeIconProps) {
	return <KindIcon kind={node.type === "message" ? node.channel : node.type} size={size} stroke={stroke} muted={node.type === "message" && !connected} className={className} />;
}
