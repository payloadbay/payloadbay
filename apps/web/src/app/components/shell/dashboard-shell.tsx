"use client";

import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useState, useEffect, type ReactNode } from "react";
import { RouterProvider } from "react-aria-components";
import { DashboardLayout } from "@components/ui/dashboard-layout";
import { CommandSearch } from "@components/ui/command-search";
import { useNavigationSearch } from "@components/ui/use-navigation-search";
import { api } from "@lib/api-client";
import { useDashboard } from "./dashboard-context";
import { buildNavigationModel, routeIdFromPath, type BrowseTarget } from "./navigation-model";
import { buildBreadcrumbs } from "./route-labels";
import { ShellNavigation } from "./sidebar-nav";
import { ShellBreadcrumbs } from "./shell-breadcrumbs";
import { ShellHeader } from "./shell-header";

/** Keeps the visual viewport size available to CSS so mobile browser chrome cannot hide controls. */
function useVisualViewportVariables() {
	useEffect(() => {
		const viewport = window.visualViewport;
		if (!viewport) return;

		const update = () => {
			document.documentElement.style.setProperty("--dashboard-viewport-height", viewport.height + "px");
			document.documentElement.style.setProperty("--dashboard-viewport-top", viewport.offsetTop + "px");
		};

		update();
		viewport.addEventListener("resize", update);
		viewport.addEventListener("scroll", update);

		return () => {
			viewport.removeEventListener("resize", update);
			viewport.removeEventListener("scroll", update);
			document.documentElement.style.removeProperty("--dashboard-viewport-height");
			document.documentElement.style.removeProperty("--dashboard-viewport-top");
		};
	}, []);
}

/** The name of the ingress route in the URL, for the sidebar title and breadcrumbs. */
function useRouteName(routeId: string | undefined, fail: (cause: unknown) => void) {
	const [metadata, setMetadata] = useState<{ id: string; name: string } | null>(null);

	useEffect(() => {
		if (!routeId) return;
		let active = true;
		api<{ id: string; name: string }>("/endpoints/" + routeId)
			.then((value) => {
				if (active) setMetadata(value);
			})
			.catch(fail);

		return () => {
			active = false;
		};
	}, [routeId, fail]);

	return metadata;
}

/**
 * The single signed-in frame: header, sidebar, breadcrumbs, command search and the page
 * column. Every page under the dashboard route group renders inside it.
 */
export function DashboardShell({ children, preview = false }: { children: ReactNode; preview?: boolean }) {
	const router = useRouter();

	const pathname = usePathname();
	const search = useSearchParams();

	const state = useDashboard();
	const { searchOpen, navigationOpen, onSearchOpenChange: setSearchOpen, onNavigationOpenChange, onNavigationClosed } = useNavigationSearch();

	// Browsing to a parent scope lasts until the dashboard data is next refreshed (i.e. the next navigation).
	const [browsing, setBrowsing] = useState<{ state: typeof state; target: BrowseTarget }>({ state, target: null });

	const browse = browsing.state === state ? browsing.target : null;

	const rawRouteId = routeIdFromPath(pathname);

	const routeMetadata = useRouteName(rawRouteId, state.fail);

	useVisualViewportVariables();

	useEffect(() => {
		const openSearch = () => setSearchOpen(true);

		document.addEventListener("payloadbay:open-search", openSearch);

		return () => document.removeEventListener("payloadbay:open-search", openSearch);
	}, [setSearchOpen]);

	const model = buildNavigationModel({
		data: state,
		pathname,
		search,
		browse,
		routeName: routeMetadata && routeMetadata.id === rawRouteId ? routeMetadata.name : undefined,
	});
	const breadcrumbs = buildBreadcrumbs({
		pathname,
		organization: model.currentOrganization,
		workspace: model.currentWorkspace,
		project: model.currentProject,
		routeId: model.routeId,
		routeName: routeMetadata?.name,
		routeAddress: model.routeAddress,
		routeSection: model.routeSection,
		routeSectionLabel: model.routeLinks.find((item) => item.id === model.routeSection)?.label,
	});

	function navigate(href: string) {
		setSearchOpen(false);
		if (!window.dispatchEvent(new CustomEvent("payloadbay:before-navigate", { detail: { href }, cancelable: true }))) return;
		onNavigationOpenChange(false);
		router.push(href);
		setBrowsing({ state, target: null });
		setSearchOpen(false);
	}

	return (
		<RouterProvider navigate={navigate}>
			<DashboardLayout
				className='dashboard-app-layout'
				brand='Payload Bay'
				navigationLabel='Dashboard navigation'
				width={256}
				open={navigationOpen}
				onOpenChange={onNavigationOpenChange}
				onClosed={onNavigationClosed}
				navigation={(collapsed) => <ShellNavigation model={model} pathname={pathname} collapsed={collapsed} onSearch={() => setSearchOpen(true)} onBrowse={(target) => setBrowsing({ state, target })} onNavigate={navigate} />}
				header={(toggleNavigation) => <ShellHeader me={state.me} preview={preview} onToggleNavigation={toggleNavigation} />}
			>
				<main className='mx-auto w-full max-w-6xl min-w-0 p-4 sm:p-6 lg:p-10'>
					<ShellBreadcrumbs items={breadcrumbs} />
					{children}
				</main>
			</DashboardLayout>
			<CommandSearch
				open={searchOpen}
				onOpenChange={setSearchOpen}
				hideLauncher
				items={model.searchItems.map((item) => ({ id: item.id, label: item.label, icon: <item.icon size={18} /> }))}
				onAction={(id) => {
					const item = model.searchItems.find((entry) => entry.id === id);
					if (item) navigate(item.href);
				}}
			/>
		</RouterProvider>
	);
}
