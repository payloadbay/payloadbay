"use client";

import { use, useState, type FormEvent } from "react";
import Link from "next/link";
import { Alert, Button, Card, Description, FieldError, Form, Label, ListBox, Select, TextField } from "@heroui/react";
import { IconPlus, IconX } from "@tabler/icons-react";
import { CopyableValue } from "@components/ui/copyable-value";
import { Page } from "@components/ui/page-header";
import { ErrorState, ListSkeleton, NoAccessState } from "@components/ui/page-state";
import { PlainInput } from "@components/ui/plain-input";
import { SetupSteps } from "@components/ui/setup-steps";
import type { Destination } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { craneDisplayName, type CraneCredential } from "@lib/crane";
import { notify } from "@lib/feedback";
import { useApiResource } from "@lib/use-api-resource";
import type { ProjectSummary } from "@types";
import { CraneConnection, CraneStartSteps } from "@components/crane/crane-parts";
import { CraneRoutes, type CraneRouteSummary } from "@components/crane/crane-routes";

type AppRow = {
	key: string;
	name: string;
	localUrl: string;
	/** An existing destination's ID, or "new" for one named after the app. */
	destination: string;
	/** Set once saved, so trying again after a failure does not create it twice. */
	groupId?: string;
	targetId?: string;
	errors: { name?: string; localUrl?: string };
};

const newRow = (destination = "new"): AppRow => ({
	key: crypto.randomUUID(),
	name: "",
	localUrl: "",
	destination,
	errors: {},
});

const steps = [
	{ id: "apps", title: "Apps" },
	{ id: "start", title: "Install and start" },
	{ id: "events", title: "Receive events" },
];

function isHttpUrl(value: string) {
	try {
		const parsed = new URL(value);

		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

/**
 * Connect a Crane: name it and list the apps it delivers to (each becomes a Crane target), get one token and start it,
 * then create the routes that receive events for those apps and send a test event. One page, so it can stay open
 * while the user works in a terminal.
 */
export default function ConnectCranePage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const projectResource = useApiResource<ProjectSummary>("/projects/" + projectId);
	const destinationsResource = useApiResource<Destination[]>("/projects/" + projectId + "/target-groups");
	const routesResource = useApiResource<CraneRouteSummary[]>("/projects/" + projectId + "/endpoints");

	const [step, setStep] = useState(0);
	const [craneName, setCraneName] = useState("My laptop");
	const [craneNameError, setCraneNameError] = useState("");
	const [rows, setRows] = useState<AppRow[]>(() => [newRow()]);
	const [busy, setBusy] = useState(false);
	const [created, setCreated] = useState<{ credential: CraneCredential; token: string } | null>(null);

	const destinationsHref = "/projects/" + projectId + "/targets";
	const loadError = projectResource.error ?? destinationsResource.error ?? routesResource.error;

	if (projectResource.isLoading || destinationsResource.isLoading || routesResource.isLoading)
		return (
			<Page title='Connect a Crane'>
				<ListSkeleton label='Loading…' rows={3} />
			</Page>
		);
	if (loadError instanceof ApiFailure && loadError.status === 403)
		return (
			<Page title='Connect a Crane'>
				<NoAccessState title="You can't connect a Crane" description='Ask a project admin to give you access to destinations.' />
			</Page>
		);
	if (loadError || !projectResource.data)
		return (
			<ErrorState
				size='page'
				title="Couldn't load the project"
				description={loadError?.message}
				onRetry={() => {
					void projectResource.refresh();
					void destinationsResource.refresh();
					void routesResource.refresh();
				}}
			/>
		);

	const project = projectResource.data;
	const destinations = destinationsResource.data ?? [];
	const canConnect = project.permissions.includes("destinations.configure") && project.permissions.includes("payload.read");

	if (!canConnect)
		return (
			<Page title='Connect a Crane'>
				<NoAccessState title="You can't connect a Crane" description='Connecting a Crane needs permission to configure destinations and read payloads. Ask a project admin.' />
			</Page>
		);

	function update(key: string, next: Partial<AppRow>) {
		setRows((current) => current.map((row) => (row.key === key ? { ...row, ...next, errors: { ...row.errors, ...next.errors } } : row)));
	}

	function validate() {
		let valid = true;
		if (!craneName.trim()) {
			setCraneNameError("Enter a name.");
			valid = false;
		}

		const names = new Set<string>();
		setRows((current) =>
			current.map((row) => {
				const errors: AppRow["errors"] = {};
				const name = row.name.trim();
				if (!name) errors.name = "Enter a name.";
				else if (names.has(name.toLowerCase())) errors.name = "Give each app its own name.";
				names.add(name.toLowerCase());
				if (!row.localUrl.trim()) errors.localUrl = "Enter the local URL of your app.";
				else if (!isHttpUrl(row.localUrl.trim())) errors.localUrl = "Enter a URL that starts with http:// or https://.";
				if (errors.name || errors.localUrl) valid = false;

				return { ...row, errors };
			}),
		);

		return valid && rows.every((row) => row.name.trim() && isHttpUrl(row.localUrl.trim()));
	}

	/** Saves each app as a Crane target (with a new destination where asked), then one token for all of them. */
	async function createCrane(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || !validate()) return;

		setBusy(true);
		const saved = rows.map((row) => ({ ...row }));
		try {
			for (const row of saved) {
				if (row.targetId) continue;
				const target = {
					kind: "crane",
					name: row.name.trim(),
					deliveryUrl: row.localUrl.trim(),
					enabled: true,
				};
				const creating = !row.groupId && row.destination === "new";
				try {
					if (creating) {
						// One request creates the destination with its Crane target, so a refused target leaves nothing behind.
						const group = await api<Destination>("/projects/" + projectId + "/target-groups", {
							method: "POST",
							json: {
								name: row.name.trim(),
								mode: "single",
								maxWaitSeconds: 86400,
								target: { ...target, position: 1 },
							},
						});
						row.groupId = group.id;
						row.targetId = group.targets[0]?.id;
					} else {
						row.groupId ??= row.destination;
						const group = destinations.find((item) => item.id === row.groupId);
						const position = Math.max(0, ...(group?.targets ?? []).map((item) => item.position)) + 1;
						row.targetId = (await api<{ id: string }>("/target-groups/" + row.groupId + "/targets", { method: "POST", json: { ...target, position } })).id;
					}
				} catch (cause) {
					if (cause instanceof ApiFailure && cause.code === "name_conflict") row.errors = { name: creating ? "A destination with this name exists. Choose it under Destination." : "This destination already has a target with this name." };
					else if (cause instanceof ApiFailure && cause.code === "invalid_target") row.errors = { localUrl: "This address isn't allowed for a local URL." };
					else throw cause;
					setRows(saved);

					return;
				}
			}

			setRows(saved);
			const credential = await api<CraneCredential & { token: string }>("/projects/" + projectId + "/crane-credentials", { method: "POST", json: { name: craneName.trim(), targetIds: saved.map((row) => row.targetId) } });
			setCreated({ credential, token: credential.token });
			setStep(1);
			void destinationsResource.refresh();
		} catch (cause) {
			setRows(saved);
			notify.failed("Couldn't connect the Crane", { description: cause instanceof Error ? cause.message : "Try again." });
		} finally {
			setBusy(false);
		}
	}

	const groupIds = [...new Set(rows.map((row) => row.groupId).filter((id): id is string => Boolean(id)))];

	return (
		<Page title='Connect a Crane' description='Deliver events to apps on your machine or private network through one Crane.'>
			<div className='flex w-full max-w-3xl min-w-0 flex-col gap-6'>
				<SetupSteps currentStep={step} items={steps} size='sm' />

				{step === 0 && (
					<Card className='p-4 sm:p-5'>
						<Form id='crane-apps' autoComplete='off' validationBehavior='aria' onSubmit={createCrane} className='flex flex-col gap-5'>
							<TextField
								autoFocus
								value={craneName}
								isInvalid={Boolean(craneNameError)}
								isDisabled={busy}
								maxLength={100}
								onChange={(next) => {
									setCraneName(next);
									setCraneNameError("");
								}}
							>
								<Label>Crane name</Label>
								<PlainInput placeholder='My laptop' />
								{craneNameError ? <FieldError>{craneNameError}</FieldError> : <Description>Where the Crane runs. One Crane delivers to every app listed below.</Description>}
							</TextField>

							<fieldset className='flex min-w-0 flex-col gap-3'>
								<legend className='mb-1 text-sm font-medium'>Apps it delivers to</legend>
								<ol className='flex flex-col gap-3'>
									{rows.map((row, index) => (
										<li key={row.key} className='border-separator flex min-w-0 flex-col gap-3 rounded-xl border p-3'>
											<div className='flex items-center justify-between gap-2'>
												<span className='text-muted text-sm'>App {index + 1}</span>
												{rows.length > 1 && !row.targetId && (
													<Button size='sm' variant='ghost' isDisabled={busy} aria-label={"Remove app " + (index + 1)} onPress={() => setRows((current) => current.filter((item) => item.key !== row.key))}>
														<IconX size={16} aria-hidden='true' />
														Remove
													</Button>
												)}
											</div>
											<div className='grid min-w-0 gap-3 sm:grid-cols-2'>
												<TextField value={row.name} isInvalid={Boolean(row.errors.name)} isDisabled={busy || Boolean(row.targetId)} maxLength={100} onChange={(name) => update(row.key, { name, errors: { name: undefined } })}>
													<Label>Name</Label>
													<PlainInput placeholder='Stripe handler' />
													<FieldError>{row.errors.name}</FieldError>
												</TextField>
												<TextField value={row.localUrl} isInvalid={Boolean(row.errors.localUrl)} isDisabled={busy || Boolean(row.targetId)} maxLength={2048} onChange={(localUrl) => update(row.key, { localUrl: localUrl.trim(), errors: { localUrl: undefined } })}>
													<Label>Local URL</Label>
													<PlainInput mono inputMode='url' placeholder='http://localhost:3000/webhooks' />
													{row.errors.localUrl ? <FieldError>{row.errors.localUrl}</FieldError> : <Description>As the Crane&apos;s machine sees it.</Description>}
												</TextField>
											</div>
											<Select fullWidth variant='secondary' value={row.destination} isDisabled={busy || Boolean(row.groupId)} onChange={(key) => update(row.key, { destination: String(key ?? "new") })}>
												<Label>Destination</Label>
												<Select.Trigger>
													<Select.Value />
													<Select.Indicator />
												</Select.Trigger>
												<Select.Popover>
													<ListBox>
														<ListBox.Item id='new' textValue='New destination'>
															{row.name.trim() ? `New destination "${row.name.trim()}"` : "New destination, named after the app"}
															<ListBox.ItemIndicator />
														</ListBox.Item>
														{destinations.map((destination) => (
															<ListBox.Item key={destination.id} id={destination.id} textValue={destination.name}>
																{destination.name}
																<ListBox.ItemIndicator />
															</ListBox.Item>
														))}
													</ListBox>
												</Select.Popover>
												<Description>Routes deliver to destinations. Its own destination keeps this app&apos;s events apart.</Description>
											</Select>
										</li>
									))}
								</ol>
								<div>
									<Button variant='secondary' isDisabled={busy || rows.length >= 20} onPress={() => setRows((current) => [...current, newRow()])}>
										<IconPlus size={18} aria-hidden='true' />
										Add another app
									</Button>
								</div>
							</fieldset>

							<div className='border-separator flex flex-wrap justify-end gap-2 border-t pt-4'>
								<Link href={destinationsHref} className='button button--secondary'>
									Cancel
								</Link>
								<Button type='submit' variant='primary' isPending={busy} isDisabled={busy}>
									Continue
								</Button>
							</div>
						</Form>
					</Card>
				)}

				{step === 1 && created && (
					<Card className='flex flex-col gap-4 p-4 sm:p-5'>
						<Alert status='warning'>
							<Alert.Indicator />
							<Alert.Content>
								<Alert.Title>You won&apos;t see this Crane token again</Alert.Title>
								<Alert.Description>It is written into the commands below. Keep a copy in your secret store.</Alert.Description>
							</Alert.Content>
						</Alert>
						<div className='bg-surface-secondary flex min-w-0 items-center rounded-xl px-3 py-2'>
							<CopyableValue value={created.token} label='Crane token' tail={8} className='flex-1' />
						</div>
						<CraneStartSteps token={created.token} localUrls={rows.map((row) => row.localUrl)} />
						<CraneConnection credentialId={created.credential.id} initial={created.credential} />
						<div className='border-separator flex flex-wrap justify-end gap-2 border-t pt-4'>
							<Button variant='primary' onPress={() => setStep(2)}>
								I saved this Crane token
							</Button>
						</div>
					</Card>
				)}

				{step === 2 && created && (
					<Card className='flex flex-col gap-4 p-4 sm:p-5'>
						<CraneRoutes projectId={projectId} groupIds={groupIds} />
						<div className='border-separator flex flex-wrap justify-end gap-2 border-t pt-4'>
							<Link href={destinationsHref} className='button button--secondary'>
								Open Destinations
							</Link>
							<Link href={destinationsHref + "/cranes/" + created.credential.id} className='button button--primary'>
								Open {craneDisplayName(created.credential)}
							</Link>
						</div>
					</Card>
				)}
			</div>
		</Page>
	);
}
