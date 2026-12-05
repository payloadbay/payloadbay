import type { AppLayoutProps } from "@types";
import { PreviewNotice } from "@components/preview-notice";
import { AuthFrame } from "@components/shell/auth-frame";

/**
 * Shared frame for every signed-out screen (sign-in, setup, onboarding, invitations):
 * the optional preview notice, then one centered card column. Pages render only their content.
 */
export default function AuthLayout({ children }: AppLayoutProps) {
	const preview = process.env.IS_PREVIEW === "true";

	return (
		<>
			{preview && (
				<div className='sticky top-0 z-40'>
					<PreviewNotice />
				</div>
			)}
			<AuthFrame preview={preview}>{children}</AuthFrame>
		</>
	);
}
