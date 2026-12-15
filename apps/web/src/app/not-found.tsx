import { NotFoundScreen } from "@components/shell/not-found-screen";

export const metadata = { title: "Page not found" };

/**
 * Every address without a page or route handler ends here, with status 404. There is deliberately no catch-all page: it would
 * answer for unknown `/api` and `/ingress` addresses too.
 */
export default function NotFound() {
	return <NotFoundScreen preview={process.env.IS_PREVIEW === "true"} />;
}
