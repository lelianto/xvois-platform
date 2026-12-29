/** Remembers in this tab that the person pressed the button, so the setup goes on after signing in. A link cannot set it. */
const PENDING = "xvois.site-to-create";

export const previewPath = (id: string) => `/sites/new?preview=${encodeURIComponent(id)}`;
/** Whether signing in is a part of making an agent. */
export const isPreviewPath = (path: string) => path.startsWith("/sites/new?preview=");

export const rememberPending = (id: string) => window.sessionStorage.setItem(PENDING, id);
/** For somebody who goes back to the preview without signing in: nothing must be saved then. */
export const forgetPending = () => window.sessionStorage.removeItem(PENDING);

/** True once, for the preview that the person asked to keep. */
export function takePending(id: string): boolean {
  if (window.sessionStorage.getItem(PENDING) !== id) return false;
  forgetPending();
  return true;
}
