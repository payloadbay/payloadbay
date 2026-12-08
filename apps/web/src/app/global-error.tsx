"use client";

import { ErrorState } from "@components/ui/page-state";

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
	return (
		<html lang='en' data-theme='dark'>
			<body className='flex min-h-svh flex-col'>
				<ErrorState size='screen' title='Something went wrong' description={null} onRetry={reset} focusTitle />
			</body>
		</html>
	);
}
