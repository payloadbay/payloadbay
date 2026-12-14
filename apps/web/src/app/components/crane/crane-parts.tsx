"use client";

import { createContext, useEffect, useState, type ReactNode } from "react";
import { Alert, Modal, Spinner, Tabs } from "@heroui/react";
import { IconCircleCheck, IconPlugConnected } from "@tabler/icons-react";
import { CodeBlock } from "@components/ui/content";
import { RelativeTime } from "@components/ui/relative-time";
import { ResourceTable } from "@components/ui/resource-table";
import { SecretRevealDialog } from "@components/ui/secret-reveal-dialog";
import { StatusChip } from "@components/ui/status-chip";
import { api } from "@lib/api-client";
import { craneCommands, craneDisplayName, craneGuideUrl, craneInstallUrl, cranePlatforms, craneServerUrl, craneTroubleshootingUrl, isLoopbackUrl, type CraneCredential, type CranePlatform } from "@lib/crane";
import { pluralize } from "@lib/format";

/** Crane names by credential ID, so a target row can say which Crane serves it. */
export const CraneNames = createContext<Map<string, string>>(new Map());

/** The Payload Bay address as the Crane must be given it, known once the page runs in the browser. */
function useCraneServer() {
	const [server, setServer] = useState("https://payloadbay.example");

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect -- the address is only known in the browser
		setServer(craneServerUrl(window.location.origin));
	}, []);

	return server;
}

function initialPlatform(): CranePlatform {
	if (typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent)) return "windows";

	return "unix";
}

type CraneStartStepsProps = {
	/** A token that was just created. It is written into the commands, so one copy works. */
	token?: string;
	/** A local URL for a target without one, as the Crane's own fallback. */
	fallbackTarget?: string;
	/** The local URLs the Crane will call, to warn when a container would reach itself instead. */
	localUrls?: string[];
};

/** Install and start a Crane, per platform, with commands that work as pasted. */
export function CraneStartSteps({ token, fallbackTarget, localUrls = [] }: CraneStartStepsProps) {
	const server = useCraneServer();

	const [platform, setPlatform] = useState<CranePlatform>(initialPlatform);

	const commands = craneCommands(platform, { server, token, fallbackTarget });
	const container = platform === "docker" || platform === "compose";
	const plainHttp = server.startsWith("http:");
	const loopbackTargets = container && localUrls.some(isLoopbackUrl);

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<Tabs selectedKey={platform} onSelectionChange={(key) => setPlatform(String(key) as CranePlatform)} variant='secondary'>
				<Tabs.ListContainer>
					<Tabs.List aria-label='Where the Crane runs'>
						{cranePlatforms.map((item) => (
							<Tabs.Tab key={item.id} id={item.id}>
								{item.label}
								<Tabs.Indicator />
							</Tabs.Tab>
						))}
					</Tabs.List>
				</Tabs.ListContainer>
			</Tabs>
			{commands.install && (
				<div className='min-w-0'>
					<p className='text-sm font-medium'>1. Install Crane</p>
					<CodeBlock code={commands.install.code} language={commands.install.language} title={platform === "windows" ? "PowerShell" : undefined} />
				</div>
			)}
			<div className='min-w-0'>
				<p className='text-sm font-medium'>{commands.install ? "2. Start it" : platform === "compose" ? "Add it to compose.yaml" : "Start it"}</p>
				<CodeBlock code={commands.run.code} language={commands.run.language} title={platform === "windows" ? "PowerShell" : undefined} />
				{commands.extra && <CodeBlock code={commands.extra.code} language={commands.extra.language} title={commands.extra.title} />}
			</div>
			{container && plainHttp && <p className='text-muted text-sm'>A Crane in a container needs an HTTPS address for Payload Bay. For this local instance, start it on the machine itself.</p>}
			{loopbackTargets && <p className='text-muted text-sm'>In a container, localhost is the container itself. Use host.docker.internal or the app&apos;s service name in the local URLs.</p>}
			<p className='text-muted flex flex-wrap gap-x-4 gap-y-1 text-sm'>
				<a className='text-accent underline' href={craneInstallUrl} target='_blank' rel='noreferrer'>
					Other ways to install
				</a>
				<a className='text-accent underline' href={craneGuideUrl} target='_blank' rel='noreferrer'>
					Crane guide
				</a>
			</p>
		</div>
	);
}

/** Polls a Crane until it connects. */
export function useCraneConnection(credentialId: string | null, initial?: CraneCredential | null) {
	const [credential, setCredential] = useState<CraneCredential | null>(initial ?? null);

	const connected = credential?.state === "connected";

	useEffect(() => {
		if (!credentialId) return;

		let active = true;

		async function poll() {
			try {
				const next = await api<CraneCredential>("/crane-credentials/" + credentialId);
				if (active) setCredential(next);
			} catch {
				// Keep the last answer; the next poll tries again.
			}
		}

		void poll();
		const timer = window.setInterval(() => void poll(), connected ? 15000 : 3000);

		return () => {
			active = false;
			window.clearInterval(timer);
		};
	}, [credentialId, connected]);

	return credential;
}

type CraneConnectionProps = {
	credentialId: string;
	/** The Crane as it was last loaded, so the row starts in the right state. */
	initial?: CraneCredential | null;
};

/** One live row: waiting for the Crane, then connected and what it serves. */
export function CraneConnection({ credentialId, initial }: CraneConnectionProps) {
	const credential = useCraneConnection(credentialId, initial);

	const connected = credential?.state === "connected";

	const [waitedLong, setWaitedLong] = useState(false);

	useEffect(() => {
		if (connected) return;
		const timer = window.setTimeout(() => setWaitedLong(true), 30000);

		return () => window.clearTimeout(timer);
	}, [connected]);

	const serving = credential?.targets.map((target) => target.name).join(", ");

	return (
		<Alert status={connected ? "success" : "accent"} role='status'>
			<Alert.Indicator>{connected ? <IconCircleCheck size={18} aria-hidden='true' /> : <Spinner size='sm' color='current' />}</Alert.Indicator>
			<Alert.Content>
				<Alert.Description>
					{connected ? (
						<>Crane connected{serving ? ` · serving ${serving}` : ""}.</>
					) : (
						<>
							Waiting for the Crane to connect…
							{waitedLong && (
								<>
									{" "}
									<a className='underline' href={craneTroubleshootingUrl} target='_blank' rel='noreferrer'>
										Not connecting?
									</a>
								</>
							)}
						</>
					)}
				</Alert.Description>
			</Alert.Content>
		</Alert>
	);
}

type CraneTableProps = {
	projectId: string;
	cranes: CraneCredential[];
};

/** The project's Cranes: one row per running Crane (token), with its status and the targets it serves. */
export function CraneTable({ projectId, cranes }: CraneTableProps) {
	const href = (crane: CraneCredential) => "/projects/" + projectId + "/targets/cranes/" + crane.id;

	const serves = (crane: CraneCredential) => (crane.targets.length === 1 ? crane.targets[0]!.name : pluralize(crane.targets.length, "target"));

	return (
		<ResourceTable<CraneCredential>
			label='Cranes'
			rows={cranes}
			getId={(crane) => crane.id}
			getHref={href}
			paginate={false}
			dense
			columns={[
				{
					id: "name",
					label: "Crane",
					render: (crane) => (
						<>
							<IconPlugConnected size={16} aria-hidden='true' className='text-muted shrink-0' />
							<span className='truncate font-medium'>{craneDisplayName(crane)}</span>
						</>
					),
				},
				{
					id: "status",
					label: "Status",
					width: 170,
					render: (crane) => <StatusChip domain='crane' status={crane.state} dot />,
				},
				{
					id: "serves",
					label: "Serves",
					render: (crane) => <span className='text-muted block truncate text-sm'>{crane.targets.map((target) => target.name).join(", ")}</span>,
					optional: true,
				},
				{
					id: "seen",
					label: "Last seen",
					width: 140,
					optional: true,
					render: (crane) => (crane.lastSeenAt ? <RelativeTime value={crane.lastSeenAt} className='text-muted text-sm' /> : <span className='text-muted text-sm'>Never</span>),
				},
			]}
			mobile={(crane) => ({
				leading: <IconPlugConnected size={18} aria-hidden='true' className='text-muted' />,
				title: craneDisplayName(crane),
				meta: <StatusChip domain='crane' status={crane.state} dot />,
				detail: "Serves " + serves(crane),
			})}
		/>
	);
}

type CraneTokenDialogProps = {
	/** "Connect My laptop": what the token is for. */
	title: string;
	credentialId: string;
	token: string;
	/** The local URLs of the targets it serves; a target without one needs the Crane's own fallback URL. */
	localUrls: (string | null)[];
	onClose: () => void;
};

/** A new Crane token, shown once, with the install and start commands and a live wait for the first connection. */
export function CraneTokenDialog({ title, credentialId, token, localUrls, onClose }: CraneTokenDialogProps) {
	const urls = localUrls.filter((url): url is string => Boolean(url));

	return (
		<SecretRevealDialog isOpen title={title} label='Crane token' secret={token} onClose={onClose}>
			<CraneStartSteps token={token} localUrls={urls} fallbackTarget={urls.length < localUrls.length ? "http://127.0.0.1:3000/webhooks" : undefined} />
			<CraneConnection credentialId={credentialId} />
		</SecretRevealDialog>
	);
}

type CraneModalProps = {
	title: string;
	busy: boolean;
	onClose: () => void;
	children: ReactNode;
};

/** The dialog frame of the Crane page: closes unless an action is running, scrolls inside the viewport. */
export function CraneModal({ title, busy, onClose, children }: CraneModalProps) {
	return (
		<Modal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog aria-label={title} className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{title}</Modal.Heading>
						</Modal.Header>
						{children}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
