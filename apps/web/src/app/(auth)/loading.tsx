import { AuthCardSkeleton } from "@components/auth-card";

/** Signed-out pages load inside the auth frame, in the card's own shape, instead of the full-screen loader. */
export default function AuthLoading() {
	return <AuthCardSkeleton />;
}
