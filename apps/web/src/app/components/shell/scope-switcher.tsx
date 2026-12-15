"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Kbd, Popover, SearchField } from "@heroui/react";
import { plainFieldProps } from "@components/ui/plain-input";
import { IconCheck, IconCornerDownLeft, IconChevronRight, IconLayoutList } from "@tabler/icons-react";
import { Autocomplete, Header, Menu, MenuItem, MenuSection, SelectableCollectionContext } from "react-aria-components";
import { api } from "@lib/api-client";
import { cn } from "@lib/cn";
import { pluralize } from "@lib/format";
import { useIsMac, useNumberShortcut } from "@components/ui/use-shortcuts";
import { scopeIcons, type DashboardData, type NavigationModel, type ScopeKind } from "./navigation-model";

type SwitchLevel = "organization" | "workspace" | "project" | "route";

type Option = {
	id: string;
	label: string;
	href: string;
	kind: ScopeKind | "list";
	meta?: string;
	mono?: boolean;
	current?: boolean;
};

type RouteOption = { id: string; name: string; slug: string };

/** The scope's square: an organization's initial, or the scope icon. */
export function ScopeTile({ kind, label, size = "md" }: { kind: ScopeKind | "list"; label: string; size?: "sm" | "md" }) {
	const Icon = kind === "list" ? IconLayoutList : scopeIcons[kind];

	return (
		<span
			aria-hidden='true'
			data-kind={kind}
			className={cn("flex shrink-0 items-center justify-center rounded-[7px] font-bold", size === "sm" ? "size-5 text-[10px] [&_svg]:size-3.5" : "size-[22px] text-[11px] [&_svg]:size-3.5", "data-[kind=organization]:bg-accent data-[kind=organization]:text-accent-foreground", "data-[kind=project]:bg-accent-soft data-[kind=project]:text-accent-soft-foreground data-[kind=route]:bg-accent-soft data-[kind=route]:text-accent-soft-foreground", "bg-surface-tertiary text-muted")}
		>
			{kind === "organization" ? label.trim().charAt(0).toUpperCase() || "?" : <Icon />}
		</span>
	);
}

function matches(option: Option, query: string) {
	return option.label.toLowerCase().includes(query) || Boolean(option.meta?.toLowerCase().includes(query));
}

type OptionRowProps = {
	option: Option;
	position: number;
	mac: boolean;
	onOpen: () => void;
};

function OptionRow({ option, position, mac, onOpen }: OptionRowProps) {
	return (
		<MenuItem id={option.id} href={option.href} textValue={option.label} onAction={onOpen} className='group/item data-[focused]:bg-default flex h-9 min-h-9 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 text-[13.5px] outline-none max-sm:h-11'>
			{option.kind === "list" ? <IconLayoutList size={16} aria-hidden='true' className='text-muted shrink-0' /> : <ScopeTile kind={option.kind} label={option.label} />}
			<span className='min-w-0 flex-1 truncate'>{option.label}</span>
			{option.meta && <span className={cn("text-muted min-w-0 shrink truncate text-xs", option.mono && "font-mono")}>{option.meta}</span>}
			{option.current && <IconCheck size={16} aria-label='Current' className='text-accent shrink-0' />}
			{position <= 9 && (
				<>
					<Kbd aria-hidden='true' data-testid='shortcut-hint' className='inline-flex shrink-0 group-hover/item:hidden group-data-[focused]/item:hidden max-sm:hidden'>
						<Kbd.Abbr keyValue={mac ? "ctrl" : "alt"} />
						<Kbd.Content>{position}</Kbd.Content>
					</Kbd>
					<IconCornerDownLeft size={16} aria-hidden='true' className='text-muted hidden shrink-0 group-hover/item:block group-data-[focused]/item:block max-sm:hidden' />
				</>
			)}
		</MenuItem>
	);
}

export type ScopeSwitcherProps = {
	level: SwitchLevel;
	data: DashboardData;
	model: NavigationModel;
	recentProjectIds: string[];
	/** Accessible name of the trigger, for example "Switch project". */
	label: string;
	triggerClassName?: string;
	children: ReactNode;
};

/**
 * The context switcher behind every scope-bar segment and the scope header card. It handles places only:
 * workspaces, then the projects in the focused workspace and Recent; typing searches every level.
 */
export function ScopeSwitcher({ level, data, model, recentProjectIds, label, triggerClassName, children }: ScopeSwitcherProps) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [focusedWorkspace, setFocusedWorkspace] = useState<string | null>(null);
	const [routes, setRoutes] = useState<{ projectId: string; items: RouteOption[] } | null>(null);

	const mac = useIsMac();

	const results = useRef<HTMLDivElement>(null);

	const organization = model.currentOrganization;
	const project = model.currentProject;
	const projectId = project?.id;

	useEffect(() => {
		if (!open || level !== "route" || !projectId || routes?.projectId === projectId) return;
		let active = true;
		api<RouteOption[]>("/projects/" + projectId + "/endpoints").then(
			(items) => {
				if (active) setRoutes({ projectId, items });
			},
			() => {
				if (active) setRoutes({ projectId, items: [] });
			},
		);

		return () => {
			active = false;
		};
	}, [open, level, projectId, routes?.projectId]);

	const workspaces = useMemo(() => data.workspaces.filter((item) => item.organization_id === organization?.id), [data.workspaces, organization?.id]);

	const workspaceName = useMemo(() => new Map(data.workspaces.map((item) => [item.id, item.name])), [data.workspaces]);

	const projectOption = (item: DashboardData["projects"][number], meta: string | undefined): Option => ({
		id: "p-" + item.id,
		label: item.name,
		href: "/projects/" + item.id,
		kind: "project",
		meta,
		current: item.id === project?.id,
	});

	const focusWorkspace = focusedWorkspace ?? model.currentWorkspace?.id ?? workspaces[0]?.id ?? null;
	const columns = level === "project" && workspaces.length > 1;

	const needle = query.trim().toLowerCase();

	// Switching routes keeps the current section, so two routes' Playgrounds can be compared.
	const routeSuffix = model.routeSection === "protection" ? "/protection" : model.routeSection === "middleware" ? "?section=overview" : "?section=" + model.routeSection;

	const everything: Option[] = [
		...model.scopes.map((item): Option => ({
			id: "o-" + item.id,
			label: item.name,
			href: model.organizationHref(item),
			kind: item.organization ? "organization" : "shared",
			meta: item.organization ? "Organization" : undefined,
			current: item.id === model.organizationScope?.id && level === "organization",
		})),
		...workspaces.map((item): Option => ({
			id: "w-" + item.id,
			label: item.name,
			href: "/workspaces/" + item.id,
			kind: "workspace",
			meta: "Workspace",
			current: item.id === model.currentWorkspace?.id && level === "workspace",
		})),
		...data.projects.filter((item) => item.organization_id === organization?.id).map((item) => projectOption(item, workspaceName.get(item.workspace_id))),
		...(routes?.items ?? []).map((item): Option => ({
			id: "r-" + item.id,
			label: item.name,
			href: "/projects/" + routes!.projectId + "/routes/" + item.id + routeSuffix,
			kind: "route",
			meta: "Route",
			current: item.id === model.routeId,
		})),
	];

	const recent: Option[] = recentProjectIds
		.map((id) => data.projects.find((item) => item.id === id))
		.filter((item): item is DashboardData["projects"][number] => Boolean(item))
		.slice(0, 3)
		.map((item) => ({ ...projectOption(item, workspaceName.get(item.workspace_id)), id: "recent-" + item.id }));

	const sections: Array<{ id: string; label: string; options: Option[] }> = needle
		? [{ id: "results", label: "Results", options: everything.filter((option) => matches(option, needle)) }]
		: level === "organization"
			? [
					{
						id: "organizations",
						label: "Organizations",
						options: [
							...model.scopes.map((item): Option => ({
								id: "o-" + item.id,
								label: item.name,
								href: model.organizationHref(item),
								kind: item.organization ? "organization" : "shared",
								meta: pluralize(item.projects.length, "project"),
								current: item.id === model.organizationScope?.id,
							})),
							...(model.instanceAccess
								? [
										{
											id: "all-organizations",
											label: "All organizations",
											href: "/organizations",
											kind: "list" as const,
										},
									]
								: []),
						],
					},
				]
			: level === "workspace"
				? [
						{
							id: "workspaces",
							label: "Workspaces in " + (organization?.name ?? "this organization"),
							options: [
								...workspaces.map((item): Option => ({
									id: "w-" + item.id,
									label: item.name,
									href: "/workspaces/" + item.id,
									kind: "workspace",
									meta: String(data.projects.filter((entry) => entry.workspace_id === item.id).length),
									current: item.id === model.currentWorkspace?.id,
								})),
								...(organization
									? [
											{
												id: "all-workspaces",
												label: "All workspaces",
												href: "/organizations/" + organization.id,
												kind: "list" as const,
											},
										]
									: []),
							],
						},
					]
				: level === "route"
					? [
							{
								id: "routes",
								label: "Routes in " + (project?.name ?? "this project"),
								options: [
									...(routes?.items ?? []).map((item): Option => ({
										id: "r-" + item.id,
										label: item.name,
										href: "/projects/" + routes!.projectId + "/routes/" + item.id + routeSuffix,
										kind: "route",
										meta: item.slug,
										mono: true,
										current: item.id === model.routeId,
									})),
									...(project
										? [
												{
													id: "all-routes",
													label: "All routes in " + project.name,
													href: "/projects/" + project.id,
													kind: "list" as const,
												},
											]
										: []),
								],
							},
						]
					: [
							{
								id: "projects",
								label: columns ? "Projects in " + (workspaceName.get(focusWorkspace ?? "") ?? "workspace") : "Projects",
								options: data.projects.filter((item) => item.organization_id === organization?.id && (!columns || item.workspace_id === focusWorkspace)).map((item) => projectOption(item, columns ? item.slug : workspaceName.get(item.workspace_id))),
							},
							{ id: "recent", label: "Recent", options: recent },
						].filter((section) => section.options.length > 0);

	const close = () => {
		setOpen(false);
		setQuery("");
		setFocusedWorkspace(null);
	};

	// The Nth visible row is the Nth item in the results list; pressing it runs the row's own link and close.
	useNumberShortcut(
		(position, event) => {
			event.preventDefault();
			results.current?.querySelectorAll<HTMLElement>("[role='menuitem']")[position - 1]?.click();
		},
		open,
		true,
	);

	const placeholder = level === "organization" ? "Find an organization…" : level === "workspace" ? "Find a workspace…" : level === "route" ? "Find a route in " + (project?.name ?? "this project") + "…" : "Find a workspace or project…";

	return (
		<Popover
			isOpen={open}
			onOpenChange={(value) => {
				if (value) setOpen(true);
				else close();
			}}
		>
			<Button variant='ghost' size='sm' aria-label={label} className={triggerClassName}>
				{children}
			</Button>
			<Popover.Content placement='bottom start' offset={6} className={cn("w-[min(360px,calc(100vw-1rem))] p-0", columns && !needle && "sm:w-[min(620px,calc(100vw-2rem))]")}>
				<Popover.Dialog aria-label={label} className='flex max-h-[min(30rem,calc(100dvh-6rem))] flex-col gap-0 p-0'>
					<Autocomplete inputValue={query} onInputChange={setQuery}>
						<SearchField aria-label={placeholder.replace("…", "")} variant='secondary' autoFocus className='border-separator shrink-0 border-b px-2'>
							<SearchField.Group className='h-12 rounded-none border-0 bg-transparent shadow-none focus-within:ring-0 data-[focus-within=true]:ring-0'>
								<SearchField.SearchIcon />
								<SearchField.Input
									{...plainFieldProps}
									className='h-full bg-transparent px-2 py-0 text-base sm:text-sm'
									placeholder={placeholder}
									onKeyDownCapture={(event) => {
										if (event.key === "Escape") {
											event.preventDefault();
											event.stopPropagation();
											close();
										}
									}}
								/>
								<SearchField.ClearButton aria-label='Clear search' className='bg-transparent' />
							</SearchField.Group>
						</SearchField>
						<div className={cn("grid min-h-0 flex-1 overflow-y-auto overscroll-contain", columns && !needle && "sm:grid-cols-[220px_minmax(0,1fr)]")}>
							{columns && !needle && (
								<div className='border-separator border-b p-2 sm:border-r sm:border-b-0'>
									<p className='text-muted m-0 px-2.5 pt-2 pb-1.5 text-[11px] font-medium'>Workspaces</p>
									{/* The workspace column keeps its own keyboard focus; only the results list follows the search field. */}
									<SelectableCollectionContext.Provider value={null}>
										<Menu aria-label='Workspaces' className='flex flex-col gap-0.5 outline-none' onAction={(key) => setFocusedWorkspace(String(key).slice(2))}>
											{workspaces.map((item) => (
												<MenuItem key={item.id} id={"f-" + item.id} textValue={item.name} onHoverStart={() => setFocusedWorkspace(item.id)} className={cn("data-[focused]:bg-default flex h-9 min-h-9 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 text-[13.5px] outline-none", item.id === focusWorkspace && "bg-default")}>
													<ScopeTile kind='workspace' label={item.name} />
													<span className='min-w-0 flex-1 truncate'>{item.name}</span>
													<span className='text-muted text-xs'>{data.projects.filter((entry) => entry.workspace_id === item.id).length}</span>
													<IconChevronRight size={14} aria-hidden='true' className='text-muted shrink-0' />
												</MenuItem>
											))}
										</Menu>
									</SelectableCollectionContext.Provider>
								</div>
							)}
							<div ref={results} className='p-2'>
								<Menu aria-label={label + " results"} className='flex flex-col gap-0.5 outline-none' renderEmptyState={() => <p className='text-muted m-0 p-3 text-sm'>{level === "route" && !routes ? "Loading routes…" : needle ? "No matching places." : "Nothing here yet."}</p>}>
									{sections.map((section, sectionIndex) => (
										<MenuSection key={section.id} id={section.id}>
											<Header className='text-muted truncate px-2.5 pt-2 pb-1.5 text-[11px] font-medium'>{section.label}</Header>
											{section.options.map((option, optionIndex) => (
												<OptionRow key={section.id + option.id} option={option} position={sections.slice(0, sectionIndex).reduce((total, previous) => total + previous.options.length, 0) + optionIndex + 1} mac={mac} onOpen={close} />
											))}
										</MenuSection>
									))}
								</Menu>
							</div>
						</div>
					</Autocomplete>
					<footer className='border-separator text-muted flex h-10 shrink-0 items-center gap-4 border-t px-4 text-xs max-sm:hidden'>
						<span className='flex items-center gap-1'>
							<Kbd>
								<Kbd.Abbr keyValue='up' />
							</Kbd>
							<Kbd>
								<Kbd.Abbr keyValue='down' />
							</Kbd>
							Move
						</span>
						<span className='flex items-center gap-1'>
							<Kbd>
								<Kbd.Abbr keyValue='enter' />
							</Kbd>
							Open
						</span>
						<span className='ml-auto truncate'>Typing searches every workspace</span>
					</footer>
				</Popover.Dialog>
			</Popover.Content>
		</Popover>
	);
}
