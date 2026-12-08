"use client";

import { I18nProvider } from "react-aria-components";
import type { ReactNode } from "react";
import { APP_LOCALE } from "@lib/format";
import { z } from "zod";

// Zod otherwise probes `new Function` for a faster parser, which a strict content security policy reports as a violation.
z.config({ jitless: true });

/** Pins React Aria (and so HeroUI) labels, date fields and number fields to the app locale. */
export function AppProviders({ children }: { children: ReactNode }) {
	return <I18nProvider locale={APP_LOCALE}>{children}</I18nProvider>;
}
