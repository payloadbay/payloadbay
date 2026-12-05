import { LoadingState } from "@components/ui/page-state";
import { Suspense } from "react";
import { DashboardProvider } from "@components/shell/dashboard-context";
import { DashboardShell } from "@components/shell/dashboard-shell";
import type { AppLayoutProps } from "@types";

/** One layout for every signed-in page: data provider, then the shell frame around the page. */
export default function DashboardLayout({ children }: AppLayoutProps) {
	return (
		<Suspense fallback={<LoadingState label='Loading dashboard…' size='screen' />}>
			<DashboardProvider>
				<DashboardShell preview={process.env.IS_PREVIEW === "true"}>{children}</DashboardShell>
			</DashboardProvider>
		</Suspense>
	);
}
