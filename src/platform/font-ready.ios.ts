/** iOS uses system faces only, so there is no font-loading gate. */
export function useCodeFontReady(): boolean {
  return true;
}
