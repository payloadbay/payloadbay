"use client";

import { useEffect, useState } from "react";
import { Button, Table } from "@heroui/react";
import { IconRefresh } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, NoAccessState, TableSkeleton } from "@components/ui/page-state";
import { api } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";
import type { AuditPage } from "@contracts/audit";
import type { ScopeRef } from "@domain/authorization";

export function AuditLog({ scope }: { scope: ScopeRef }) {
	const dashboard = useDashboard();

	const held = scope.type === "instance" ? dashboard.me.permissions : ((scope.type === "organization" ? dashboard.organizations : scope.type === "workspace" ? dashboard.workspaces : dashboard.projects).find((resource) => resource.id === scope.id)?.permissions ?? []);
	const authorized = held.includes("audit.read");
	const scopeQuery = "&scopeType=" + scope.type + "&scopeId=" + scope.id;

	const [revision, setRevision] = useState(0);
	const [cursor, setCursor] = useState("");
	const [requestRevision, setRequestRevision] = useState(0);
	const [result, setResult] = useState<{ revision: number; data: AuditPage } | null>(null);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	const data = authorized && result?.revision === revision ? result.data : null;

	// A failed first page is explained inline; only a failed "Load more" needs a toast.
	useFeedbackToast(data ? error : "", "", { error: "Audit log could not be loaded" });

	useEffect(() => {
		if (!authorized) return;
		let active = true;
		api<AuditPage>("/audit?limit=50" + scopeQuery + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""))
			.then((page) => {
				if (active) setResult((previous) => ({ revision, data: { ...page, items: cursor && previous?.revision === revision ? [...previous.data.items, ...page.items] : page.items } }));
			})
			.catch((cause) => {
				if (active) setError(cause instanceof Error ? cause.message : "Audit log is unavailable");
			})
			.finally(() => {
				if (active) setPending(false);
			});

		return () => {
			active = false;
		};
	}, [authorized, revision, cursor, requestRevision, scopeQuery]);

	function refresh() {
		setError("");
		setCursor("");
		setPending(true);
		setRevision((value) => value + 1);
	}

	if (!authorized)
		return (
			<Page title='Audit log'>
				<NoAccessState title='Audit access is restricted' description='Audit access is required for this scope.' />
			</Page>
		);

	return (
		<Page
			title='Audit log'
			description='Actions in this scope, newest first. Private event content and secret values are excluded.'
			actions={
				<Button variant='secondary' onPress={refresh} isDisabled={pending}>
					<IconRefresh aria-hidden='true' size={18} />
					Refresh
				</Button>
			}
		>
			{!data ? (
				error ? (
					<ErrorState title='Audit history is unavailable.' description={error} onRetry={refresh} />
				) : (
					<TableSkeleton label='Loading audit log' rows={8} columns={4} />
				)
			) : (
				<>
					<Table>
						<Table.ScrollContainer>
							<Table.Content aria-label='Audit log' className='w-full min-w-160'>
								<Table.Header>
									<Table.Column isRowHeader>Action</Table.Column>
									<Table.Column>Actor</Table.Column>
									<Table.Column>Scope</Table.Column>
									<Table.Column>Resource</Table.Column>
									<Table.Column>Time</Table.Column>
								</Table.Header>
								<Table.Body renderEmptyState={() => <EmptyState bare title='No audit actions yet' description='Actions in this scope appear here once they are recorded.' />}>
									{data.items.map((item) => (
										<Table.Row id={item.id} key={item.id}>
											<Table.Cell>{item.operation}</Table.Cell>
											<Table.Cell>
												<span>{item.actorName ?? (item.actor === "system" ? "System" : "Unknown user")}</span>
												<span className='text-muted block font-mono text-xs'>{item.actor}</span>
											</Table.Cell>
											<Table.Cell>
												{item.scopeName ?? item.scope.type}
												<span className='text-muted block font-mono text-xs'>{item.scope.id}</span>
											</Table.Cell>
											<Table.Cell>
												<span>{item.resourceName ?? (item.resourceId ? "Recorded resource" : "—")}</span>
												{item.resourceId && <span className='text-muted block font-mono text-xs'>{item.resourceId}</span>}
											</Table.Cell>
											<Table.Cell>{new Date(item.createdAt).toLocaleString()}</Table.Cell>
										</Table.Row>
									))}
								</Table.Body>
							</Table.Content>
						</Table.ScrollContainer>
					</Table>
					{data.nextCursor && (
						<Button
							className='self-center'
							variant='secondary'
							isPending={pending}
							onPress={() => {
								setError("");
								setPending(true);
								setCursor(data.nextCursor!);
								setRequestRevision((value) => value + 1);
							}}
						>
							Load more
						</Button>
					)}
				</>
			)}
		</Page>
	);
}
