"use client";

import { ErrorState } from "@components/ui/page-state";

export default function RouteError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
	return <ErrorState size='screen' title='Something went wrong' description={null} onRetry={reset} focusTitle />;
}
