"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Card, Chip, Tabs } from "@heroui/react";
import { IconDownload, IconExternalLink, IconKey } from "@tabler/icons-react";
import type { AnyApiReferenceConfiguration } from "@scalar/api-reference-react";
import { BentoGrid } from "@components/ui/bento-grid";
import { CodeBlock } from "@components/ui/content";
import { LoadingState } from "@components/ui/page-state";
import { PreviewNotice } from "@components/preview-notice";
import "@scalar/api-reference-react/style.css";

const ApiReference = dynamic(() => import("@scalar/api-reference-react").then((module) => module.ApiReferenceReact), {
	ssr: false,
	loading: () => <LoadingState label='Loading API documentation…' size='page' />,
});

/** The reference keeps its own layout; only its colors, fonts and radii follow the app tokens. */
const referenceTheme = `
.light-mode, .dark-mode {
	--scalar-background-1: var(--background);
	--scalar-background-2: var(--surface);
	--scalar-background-3: var(--surface-secondary);
	--scalar-background-accent: color-mix(in oklch, var(--accent) 15%, transparent);
	--scalar-border-color: var(--border);
	--scalar-color-1: var(--foreground);
	--scalar-color-2: var(--muted);
	--scalar-color-3: var(--muted);
	--scalar-color-accent: var(--accent);
	--scalar-color-green: var(--success);
	--scalar-color-blue: var(--accent);
	--scalar-color-orange: var(--warning);
	--scalar-color-yellow: var(--warning);
	--scalar-color-red: var(--danger);
	--scalar-font: var(--font-sans);
	--scalar-radius: 8px;
	--scalar-radius-lg: 12px;
	--scalar-radius-xl: 12px;
}

/* No links out to Scalar: the "Powered by Scalar" footer and the toolbar logo (with its divider). */
a[href^="https://scalar.com"],
a[href^="https://scalar.com"] + span[aria-hidden="true"] {
	display: none;
}
`;

const configuration: AnyApiReferenceConfiguration = {
	url: "/api/openapi.json",
	withDefaultFonts: false,
	darkMode: true,
	persistAuth: false,
	telemetry: false,
	hideClientButton: false,
	agent: { disabled: true },
	proxyUrl: "",
	customCss: referenceTheme,
	authentication: { preferredSecurityScheme: "apiToken" },
	customFetch: (input, init) => {
		const target = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
		if (target.origin !== window.location.origin) throw Error("The Payload Bay API console sends requests only to this installation.");
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
		if (!["GET", "HEAD", "OPTIONS"].includes(method)) headers.set("x-payloadbay-csrf", "1");

		return fetch(input, {
			...init,
			headers,
			credentials: "same-origin",
			redirect: "error",
		});
	},
};

const hiddenKey = "payloadbay:api-docs:getting-started-hidden";
const storageEvent = "payloadbay:api-docs-storage";

function subscribeStorage(callback: () => void) {
	window.addEventListener("storage", callback);
	window.addEventListener(storageEvent, callback);

	return () => {
		window.removeEventListener("storage", callback);
		window.removeEventListener(storageEvent, callback);
	};
}

function setGettingStartedHidden(hidden: boolean) {
	try {
		if (hidden) localStorage.setItem(hiddenKey, "1");
		else localStorage.removeItem(hiddenKey);
	} catch {
		/* Storage can be unavailable; the choice then lasts for this visit only. */
	}

	window.dispatchEvent(new Event(storageEvent));
}

const noSubscription = () => () => {};

type Language = "curl" | "javascript" | "python";

function firstRequest(language: Language, url: string) {
	if (language === "javascript") return `const response = await fetch("${url}", {\n\theaders: { Authorization: \`Bearer \${process.env.PAYLOADBAY_TOKEN}\` },\n});\n\nconsole.log(await response.json());`;
	if (language === "python") return `import os\nimport requests\n\nresponse = requests.get(\n\t"${url}",\n\theaders={"Authorization": f"Bearer {os.environ['PAYLOADBAY_TOKEN']}"},\n)\nprint(response.json())`;

	return `curl ${url} \\\n  -H "Authorization: Bearer $PAYLOADBAY_TOKEN"`;
}

const sampleResponse = `[\n\t{\n\t\t"id": "6f1c2d3e-…",\n\t\t"name": "Clipify",\n\t\t"slug": "clipify"\n\t}\n]`;

function StepNumber({ value }: { value: number }) {
	return (
		<span aria-hidden='true' className='bg-default text-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold'>
			{value}
		</span>
	);
}

function GettingStarted({ onHide }: { onHide: () => void }) {
	const [language, setLanguage] = useState<Language>("curl");

	const origin = useSyncExternalStore(
		noSubscription,
		() => window.location.origin,
		() => "",
	);

	const url = (origin || "https://payloadbay.example") + "/api/v1/projects";

	return (
		<section aria-labelledby='api-getting-started' className='mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4 px-4 py-6'>
			<div className='flex flex-wrap items-start justify-between gap-3'>
				<div className='min-w-0 flex-[1_1_16rem]'>
					<h1 id='api-getting-started' className='text-2xl font-semibold'>
						Payload Bay API
					</h1>
					<p className='text-muted mt-1'>Manage projects, routes, events and secrets on this installation over HTTPS.</p>
				</div>
				<div className='flex flex-wrap items-center gap-2'>
					<a href='/api/openapi.json' download='payloadbay-openapi.json' className='button button--secondary button--sm'>
						<IconDownload size={16} aria-hidden='true' />
						Download OpenAPI
					</a>
					<Button size='sm' variant='ghost' onPress={onHide}>
						Hide getting started
					</Button>
				</div>
			</div>

			<BentoGrid>
				<BentoGrid.Item span={4}>
					<Card className='gap-3 p-4'>
						<div className='flex items-center gap-2'>
							<StepNumber value={1} />
							<h3 className='font-semibold'>Create an API key</h3>
						</div>
						<p className='text-muted text-sm'>A personal key acts with your access. It&apos;s shown once, so save it when you create it.</p>
						<div className='mt-auto flex flex-wrap gap-2'>
							<Link href='/account/api-keys' className='button button--primary button--sm'>
								<IconKey size={16} aria-hidden='true' />
								New API key
							</Link>
						</div>
					</Card>
				</BentoGrid.Item>
				<BentoGrid.Item span={4}>
					<Card className='min-w-0 gap-3 p-4'>
						<div className='flex items-center gap-2'>
							<StepNumber value={2} />
							<h3 className='font-semibold'>Send your first request</h3>
						</div>
						<Tabs selectedKey={language} onSelectionChange={(key) => setLanguage(String(key) as Language)} variant='secondary'>
							<Tabs.ListContainer className='w-full'>
								<Tabs.List aria-label='Request language' className='w-full'>
									<Tabs.Tab id='curl' className='flex-1'>
										cURL
										<Tabs.Indicator />
									</Tabs.Tab>
									<Tabs.Tab id='javascript' className='flex-1'>
										JavaScript
										<Tabs.Indicator />
									</Tabs.Tab>
									<Tabs.Tab id='python' className='flex-1'>
										Python
										<Tabs.Indicator />
									</Tabs.Tab>
								</Tabs.List>
							</Tabs.ListContainer>
						</Tabs>
						<div className='min-w-0'>
							<CodeBlock code={firstRequest(language, url)} language={language === "curl" ? "bash" : language} title={language === "curl" ? "cURL" : language === "javascript" ? "JavaScript" : "Python"} />
						</div>
						<p className='text-muted mt-auto text-xs'>Export your key as PAYLOADBAY_TOKEN first.</p>
					</Card>
				</BentoGrid.Item>
				<BentoGrid.Item span={4}>
					<Card className='min-w-0 gap-3 p-4'>
						<div className='flex items-center gap-2'>
							<StepNumber value={3} />
							<h3 className='font-semibold'>Read the response</h3>
							<Chip size='sm' variant='soft' color='success'>
								200 OK
							</Chip>
						</div>
						<p className='text-muted text-sm'>The projects your key can access.</p>
						<div className='min-w-0'>
							<CodeBlock code={sampleResponse} language='json' title='JSON' />
						</div>
					</Card>
				</BentoGrid.Item>
			</BentoGrid>
		</section>
	);
}

export default function ApiDocumentationPage() {
	const header = useRef<HTMLElement>(null);

	const hidden = useSyncExternalStore(
		subscribeStorage,
		() => {
			try {
				return localStorage.getItem(hiddenKey) === "1";
			} catch {
				return false;
			}
		},
		() => false,
	);

	useEffect(() => {
		const element = header.current;
		const container = element?.parentElement;
		if (!element || !container) return;

		const update = () => container.style.setProperty("--scalar-custom-header-height", `${element.getBoundingClientRect().height}px`);

		const observer = new ResizeObserver(update);
		observer.observe(element);
		update();

		return () => observer.disconnect();
	}, []);

	return (
		<main className='min-w-0 flex-1 [--scalar-font:var(--font-sans)] [&_.section-header-label]:[overflow-wrap:anywhere]'>
			<header ref={header} className='border-border bg-background sticky top-0 z-20 border-b'>
				<div className='hidden [[data-preview=true]_&]:block'>
					<PreviewNotice />
				</div>
				<div className='flex min-h-14 min-w-0 items-center gap-3 px-4'>
					<Link href='/' aria-label='Payload Bay home' className='shrink-0'>
						<Image src='/brand/payloadbay-logo-dark-transparent.svg' alt='Payload Bay' width={137} height={30} className='hidden sm:block' />
						<Image src='/brand/payloadbay-icon-dark-transparent.svg' alt='Payload Bay' width={28} height={28} className='sm:hidden' />
					</Link>
					<span aria-hidden='true' className='bg-border h-5 w-px shrink-0' />
					<span className='truncate font-semibold'>API reference</span>
					<Chip size='sm' variant='soft' className='shrink-0'>
						v1
					</Chip>
					<div className='ms-auto flex shrink-0 items-center gap-2'>
						{hidden && (
							<Button size='sm' variant='ghost' className='hidden sm:inline-flex' onPress={() => setGettingStartedHidden(false)}>
								Get started
							</Button>
						)}
						<Link href='/' className='button button--secondary button--sm'>
							<IconExternalLink size={16} aria-hidden='true' className='hidden sm:block' />
							Open Payload Bay
						</Link>
					</div>
				</div>
			</header>
			{!hidden && <GettingStarted onHide={() => setGettingStartedHidden(true)} />}
			<ApiReference configuration={configuration} />
		</main>
	);
}
