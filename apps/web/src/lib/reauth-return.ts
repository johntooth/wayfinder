export type ReturnStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const STORAGE_KEY = "wayfinder.reauthReturn";

// The sign-in form's callback URL is also untrusted input once it round-trips
// through storage, so only a path on this site is ever followed.
export const isSafeReturnPath = (path: string): boolean =>
  path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\");

export const approvalReturnPath = (approvalId: string): string =>
  `/approvals?decide=${encodeURIComponent(approvalId)}`;

export const rememberReauthReturn = (storage: ReturnStorage, path: string): void => {
  if (!isSafeReturnPath(path)) return;
  storage.setItem(STORAGE_KEY, path);
};

export const takeReauthReturn = (storage: ReturnStorage): string | null => {
  const path = storage.getItem(STORAGE_KEY);
  storage.removeItem(STORAGE_KEY);
  if (path === null || !isSafeReturnPath(path)) return null;
  return path;
};
