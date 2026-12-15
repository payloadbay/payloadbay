import type { Metadata } from "next";
import type { AppLayoutProps } from "@types";

export const metadata: Metadata = { title: "Create your organization" };

export default function OnboardingLayout({ children }: AppLayoutProps) {
	return children;
}
