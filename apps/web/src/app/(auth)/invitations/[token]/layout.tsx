import type { Metadata } from "next";
import type { AppLayoutProps } from "@types";

/** The page names the place once the invitation loads; the tab only says what kind of page this is. */
export const metadata: Metadata = { title: "Invitation", referrer: "no-referrer" };

export default function InvitationLayout({ children }: AppLayoutProps) {
	return children;
}
