import type { AppLayoutProps } from "@types";
import { PreviewNotice } from "@components/preview-notice";

/**
 * Shared frame for every signed-out screen (sign-in, setup, onboarding, invitations):
 * one centered column under the optional preview notice. Pages render only their card.
 */
export default function AuthLayout({ children }: AppLayoutProps) {
	return (
		<>
			{process.env.IS_PREVIEW === "true" && (
				<div className='sticky top-0 z-40'>
					<PreviewNotice />
				</div>
			)}
			{children}
		</>
	);
}
