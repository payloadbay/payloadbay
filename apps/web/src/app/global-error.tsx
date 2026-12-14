"use client";

import "@fontsource-variable/inter";
import "@styles/globals.css";
import { AppErrorScreen } from "@components/app-error-screen";

/** Replaces the root layout, so it loads the app's font and styles itself. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
	return (
		<html lang='en' data-theme='dark'>
			<body className='flex min-h-svh flex-col'>
				<AppErrorScreen digest={error.digest} reset={reset} />
			</body>
		</html>
	);
}
