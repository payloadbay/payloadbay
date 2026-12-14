import type { Metadata } from "next";
import { SetupPanel } from "@components/auth-setup-panel";

export const metadata: Metadata = { title: "Set up Payload Bay" };

export default function SetupPage() {
	return <SetupPanel />;
}
