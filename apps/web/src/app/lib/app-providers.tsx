"use client";

import { I18nProvider } from "react-aria-components";
import { createContext, useContext, type ReactNode } from "react";
import { APP_LOCALE } from "@lib/format";

/** Links that depend on how this instance is deployed. */
export type InstanceLinks = {
	statusUrl?: string;
	termsUrl?: string;
	privacyUrl?: string;
	/** Where the security check before a sign-in code runs, when this instance uses one. */
	captchaUrl?: string;
};

const InstanceLinksContext = createContext<InstanceLinks>({});

/** The links for this instance, such as the hosted service status page. */
export function useInstanceLinks() {
	return useContext(InstanceLinksContext);
}

/** Pins React Aria (and so HeroUI) labels, date fields and number fields to the app locale, and shares the instance links. */
export function AppProviders({ children, links = {} }: { children: ReactNode; links?: InstanceLinks }) {
	return (
		<I18nProvider locale={APP_LOCALE}>
			<InstanceLinksContext value={links}>{children}</InstanceLinksContext>
		</I18nProvider>
	);
}
