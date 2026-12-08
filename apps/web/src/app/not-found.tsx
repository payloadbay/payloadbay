import { NotFoundState } from "@components/ui/page-state";

export default function NotFound() {
	return (
		<div className='flex min-h-dvh w-full items-center justify-center'>
			<NotFoundState title='Page not found' description={null} backHref='/' backLabel='Back to overview' focusTitle />
		</div>
	);
}
