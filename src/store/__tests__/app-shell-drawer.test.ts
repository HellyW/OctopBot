import { useAppShellStore } from '../app-shell-store';

/**
 * Regression: tapping the menu icon shifted the conversation right but the
 * drawer did not open until a second tap. A stale swipe-cancel/settle
 * callback called finishDrawerClose after openDrawer had already requested
 * the drawer open, unmounting the panel while progress stayed at 1.
 * finishDrawerClose must never unmount a drawer requested open.
 */
describe('drawer open/close state machine', () => {
  beforeEach(() => {
    useAppShellStore.setState({ drawerOpen: false, drawerPresented: false });
  });

  it('one open request presents and opens the drawer', () => {
    useAppShellStore.getState().openDrawer();
    expect(useAppShellStore.getState().drawerPresented).toBe(true);
    expect(useAppShellStore.getState().drawerOpen).toBe(true);
  });

  it('a stale finishDrawerClose does not unmount an open drawer', () => {
    useAppShellStore.getState().openDrawer();
    useAppShellStore.getState().finishDrawerClose();
    expect(useAppShellStore.getState().drawerPresented).toBe(true);
    expect(useAppShellStore.getState().drawerOpen).toBe(true);
  });

  it('finishDrawerClose unmounts after a real close', () => {
    useAppShellStore.getState().openDrawer();
    useAppShellStore.getState().closeDrawer();
    useAppShellStore.getState().finishDrawerClose();
    expect(useAppShellStore.getState().drawerPresented).toBe(false);
    expect(useAppShellStore.getState().drawerOpen).toBe(false);
  });

  it('a drag-mounted closed drawer unmounts on cancel', () => {
    useAppShellStore.setState({ drawerPresented: true, drawerOpen: false });
    useAppShellStore.getState().finishDrawerClose();
    expect(useAppShellStore.getState().drawerPresented).toBe(false);
  });
});
