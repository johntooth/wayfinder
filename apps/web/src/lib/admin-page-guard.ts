import { redirect } from "next/navigation";
import type { PermissionKey } from "@wayfinder/domain";
import { createApiClient } from "@/trpc/server";
import { canOpenAdminPath, firstAdminHref, type AdminViewer } from "@wayfinder/shared";

// The caller's admin standing, as the API sees it. The layouts and every admin page
// share it so none of them re-derives permissions from a cookie.
export const fetchAdminViewer = async (): Promise<AdminViewer> => {
  const viewer = await createApiClient().user.viewer.query();
  return { isAdmin: viewer.isAdmin, permissions: new Set(viewer.permissions as PermissionKey[]) };
};

// Each admin page calls this with its own path (ADR-066 §4). The admin layout
// cannot do it: it does not re-render on navigation between sibling pages.
// Hiding the page is UX only — the page's procedures enforce the same area.
// Returns the viewer so a page can shape its first render without waiting on
// the client's `user.me`.
export const requireAdminPath = async (pathname: string): Promise<AdminViewer> => {
  const viewer = await fetchAdminViewer();
  if (canOpenAdminPath(viewer, pathname)) return viewer;
  redirect(firstAdminHref(viewer) ?? "/");
};
