import type { ReactNode } from "react";

export type PageHeaderProps = {
	/** Resource type above the title (for example "Project"); only for resource overview pages. */
	eyebrow?: ReactNode;
	title: ReactNode;
	description?: ReactNode;
	/** Header actions; the first one is the page's single primary action. */
	actions?: ReactNode;
	/** Status chips or other compact facts shown under the description. */
	meta?: ReactNode;
	/** Optional trail above the title for pages that need more than the shell breadcrumbs. */
	breadcrumbs?: ReactNode;
	className?: string;
};

/**
 * The one page title block: h1, optional description below it and actions aligned to the
 * top-right (wrapping below the title on narrow screens).
 */
export function PageHeader({ eyebrow, title, description, meta, actions, breadcrumbs, className = "" }: PageHeaderProps) {
	return (
		<header className={`flex flex-wrap items-start justify-between gap-4 ${className}`}>
			<div className='min-w-0 flex-[1_1_16rem]'>
				{breadcrumbs}
				{eyebrow && <p className='text-muted text-sm'>{eyebrow}</p>}
				<h1 className='text-3xl font-semibold wrap-anywhere'>{title}</h1>
				{description && <p className='text-muted mt-2'>{description}</p>}
				{meta && <div className='mt-3 flex flex-wrap items-center gap-2'>{meta}</div>}
			</div>
			{actions && <div className='flex max-w-full flex-wrap items-center gap-2 [&_[role=tab]]:whitespace-nowrap'>{actions}</div>}
		</header>
	);
}

export type PageProps = PageHeaderProps & { children?: ReactNode };

/** Standard page frame: header followed by sections with a consistent vertical rhythm. */
export function Page({ children, className = "", ...header }: PageProps) {
	return (
		<section className={`flex min-w-0 flex-col gap-6 ${className}`}>
			<PageHeader {...header} />
			{children}
		</section>
	);
}
