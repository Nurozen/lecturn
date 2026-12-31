import { T } from "gt-react";
import { useConnectSignIn } from "./useConnectSignIn";

/**
 * "Sign in again" on a sidebar account bar. Loaded lazily, so a client without
 * Lecturn Connect never downloads Clerk for it.
 */
export default function SidebarSignInAgainButton({ accountId }: { readonly accountId: string }) {
  const { authPrompt, signInAgainAs } = useConnectSignIn();
  return (
    <>
      <button
        type="button"
        data-lecturn-hover
        className="shrink-0 cursor-pointer rounded px-1 text-2xs font-medium text-warning hover:bg-sidebar-row-hover"
        onClick={() => signInAgainAs(accountId)}
      >
        <T>Sign in again</T>
      </button>
      {authPrompt}
    </>
  );
}
