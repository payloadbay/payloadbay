import { AppProviders } from "@lib/app-providers";
import { ToastHost } from "@lib/feedback";
import type { Metadata } from "next";
import type { AppLayoutProps } from "@types";
import { connection } from "next/server";
import { readCaptchaUrl, readLegalLinks } from "@domain/config";
import { statusUrlFor } from "@lib/status-page";
import "@fontsource-variable/inter";
import "@styles/globals.css";

export const metadata: Metadata = {
	title: { default: "Payload Bay", template: "%s · Payload Bay" },
	description: "Receive, inspect and deliver webhooks.",
};

export default async function RootLayout({ children }: AppLayoutProps) {
	await connection();
	const preview = process.env.IS_PREVIEW === "true";
	const links = { statusUrl: statusUrlFor(process.env), captchaUrl: readCaptchaUrl(process.env), ...readLegalLinks(process.env) };

	return (
		<html lang='en' data-theme='dark'>
			<body className='flex min-h-svh flex-col' data-preview={preview ? "true" : undefined}>
				<AppProviders links={links}>
					{children}
					<ToastHost />
				</AppProviders>
			</body>
		</html>
	);
}
