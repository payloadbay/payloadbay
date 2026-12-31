"use client";

import { Link as HeroLink } from "@heroui/react";
import Link from "next/link";
import { useDashboard } from "@components/shell/dashboard-context";

const EDITIONS_DOCS_URL = "https://github.com/payloadbay/payloadbay/blob/master/docs/editions.md";

/** The next step next to a feature of a paid edition: owners can enter a license, everyone else can read what it is. With a plan, owners can choose another one instead. */
export function EditionLink({ className, basis = "license", billingHref }: { className?: string; basis?: "plan" | "license"; billingHref?: string }) {
	const { me } = useDashboard();

	if (basis === "plan" && billingHref)
		return (
			<Link href={billingHref} className={`link ${className ?? ""}`}>
				See plans
			</Link>
		);

	if (basis === "license" && me.permissions.includes("ownership.transfer"))
		return (
			<Link href='/admin/installation' className={`link ${className ?? ""}`}>
				Enter a license
			</Link>
		);

	return (
		<HeroLink href={EDITIONS_DOCS_URL} target='_blank' rel='noreferrer' className={className}>
			About editions
			<HeroLink.Icon />
		</HeroLink>
	);
}
