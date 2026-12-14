import type { Metadata } from "next";
import { NotFoundState } from "@components/ui/page-state";

export const metadata: Metadata = { title: "Page not found · Payload Bay" };

/** An unmatched URL with one way back: `/` opens the overview when signed in and the sign-in page when not. */
export default function NotFound() {
	return (
		<div className='flex min-h-dvh w-full items-center justify-center'>
			<NotFoundState title='Page not found' description='The link may be old or mistyped.' backHref='/' backLabel='Go to Payload Bay' focusTitle />
		</div>
	);
}
