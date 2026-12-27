import { authClient } from "@/lib/auth-client";
import { rememberReauthReturn } from "@/lib/reauth-return";
import { signOutDestination } from "@/lib/sign-out-destination";

// Better Auth's generic OAuth plugin only sends the authorization parameters
// fixed at configuration, so a per-request `max_age` cannot be asked for.
// Signing out first, through the provider's end-session endpoint when it has
// one, is what makes the next sign-in a real one.
export const reauthenticate = async (returnPath: string): Promise<void> => {
  rememberReauthReturn(window.sessionStorage, returnPath);
  const { data } = await authClient.signOut({ disableRedirect: true });
  window.location.href = signOutDestination(data);
};
