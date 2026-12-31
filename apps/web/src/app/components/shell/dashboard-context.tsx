"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter, usePathname } from "next/navigation";
import { LoadingState, ErrorState } from "@components/ui/page-state";
import { LiveSubscription } from "@components/live-subscription";
import { useFeedbackToast } from "@lib/feedback";
import { api, ApiFailure } from "@lib/api-client";
import { bindApiCacheToUser } from "@lib/use-api-resource";
import type { OrganizationScope } from "./navigation-model";
import type { MeProfile, OrganizationSummary, WorkspaceSummary, ProjectSummary } from "@types";

export type DashboardState = {
	me: MeProfile;
	organizations: OrganizationSummary[];
	workspaces: WorkspaceSummary[];
	projects: ProjectSummary[];
	reload: () => Promise<void>;
	/** Routes a failed request: a 401 sends the user to sign-in or onboarding, anything else is reported. */
	fail: (cause: unknown) => void;
};

/** Exported so component tests can provide a dashboard without the shell. */
export const DashboardContext = createContext<DashboardState | null>(null);
const Context = DashboardContext;

/** The organization selected at the top, for the pages that show one organization at a time. The shell provides it. */
export const OrganizationScopeContext = createContext<OrganizationScope | null>(null);

export function useOrganizationScope() {
	return useContext(OrganizationScopeContext);
}

export function useDashboard() {
	const state = useContext(Context);

	if (!state) throw Error("Dashboard context is unavailable");

	return state;
}

/** The edition that counts at a place: its organization's plan, or the license of the instance. */
export function useEdition(scope: { type: string; id: string }) {
	const { me, organizations, workspaces, projects } = useDashboard();

	const place = scope.type === "organization" ? organizations.find((item) => item.id === scope.id) : scope.type === "workspace" ? workspaces.find((item) => item.id === scope.id) : scope.type === "project" ? projects.find((item) => item.id === scope.id) : undefined;

	const organizationId = place && "organization_id" in place ? place.organization_id : place?.id;
	const owned = organizations.find((item) => item.id === organizationId)?.permissions.includes("ownership.transfer");

	return { edition: place?.edition ?? me.edition, basis: place?.plan ? ("plan" as const) : ("license" as const), billingHref: me.billing && owned ? `/organizations/${organizationId}/billing` : undefined };
}

async function fetchData() {
	const [me, organizations, workspaces, projects] = await Promise.all([api<MeProfile>("/me"), api<OrganizationSummary[]>("/organizations"), api<WorkspaceSummary[]>("/workspaces"), api<ProjectSummary[]>("/projects")]);

	bindApiCacheToUser(me.user.id);

	return {
		me,
		organizations,
		workspaces,
		projects,
	};
}

type Loaded = Omit<DashboardState, "reload" | "fail">;

/**
 * Loads the signed-in user and the resources they can see once per layout, refreshes on
 * navigation and live reconnects, and keeps one credentialed live stream for every page below.
 *
 * `signedOut` is for a page that also works without signing in: it shows until the data is there and stays when there
 * is none, instead of the loading screen and the way to sign-in.
 */
export function DashboardProvider({ children, signedOut }: { children: ReactNode; signedOut?: ReactNode }) {
	const router = useRouter();

	const pathname = usePathname();

	const [data, setData] = useState<Loaded | null>(null);
	const [error, setError] = useState("");

	// A failed reload keeps the page; only a failed first load replaces it with ErrorState.
	useFeedbackToast(data ? error : "", "", { error: "Dashboard error" });

	const staysSignedOut = signedOut !== undefined;

	const failed = useCallback(
		(cause: unknown) => {
			if (cause instanceof ApiFailure && cause.status === 401) {
				setData(null);
				if (staysSignedOut) return;
				void api<{ needsOrganization: boolean }>("/onboarding")
					.then((status) => router.replace(status.needsOrganization ? "/onboarding" : "/login"))
					.catch(() => router.replace("/login"));
			} else setError(cause instanceof Error ? cause.message : "Dashboard unavailable");
		},
		[router, staysSignedOut],
	);

	const receive = useCallback((next: Loaded) => {
		setData(next);
		setError("");
	}, []);

	const load = useCallback(async () => {
		try {
			receive(await fetchData());
		} catch (cause) {
			failed(cause);
		}
	}, [receive, failed]);

	useEffect(() => {
		let active = true;
		fetchData().then(
			(next) => {
				if (active) receive(next);
			},
			(cause) => {
				if (active) failed(cause);
			},
		);

		return () => {
			active = false;
		};
	}, [receive, failed, pathname]);

	const value = useMemo(() => (data ? { ...data, reload: load, fail: failed } : null), [data, load, failed]);

	if (!value && staysSignedOut) return signedOut;

	if (!value) return <main className='flex min-h-dvh flex-col items-center justify-center'>{error ? <ErrorState size='screen' title='Could not load your dashboard.' description={error} onRetry={() => void load()} /> : <LoadingState label='Loading your dashboard…' size='screen' />}</main>;

	return (
		<Context.Provider value={value}>
			<LiveSubscription instanceId={value.me.instanceId} onReconnect={load}>
				{children}
			</LiveSubscription>
		</Context.Provider>
	);
}
