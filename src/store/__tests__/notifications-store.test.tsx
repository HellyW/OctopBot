import { act, create } from 'react-test-renderer';

import {
  notificationsActions,
  useNotifications,
  type NotificationsValue,
} from '../notifications-store';

/**
 * Regression: the thread screen keys its socket effect on `handleFrame`,
 * which keys on `notifyReply`. When `useNotifications` minted fresh action
 * closures every render, every render tore the socket down and rebuilt it;
 * the reconnect status updates re-rendered the screen, looping until the
 * ErrorBoundary took the conversation. Actions must be module-stable.
 */
describe('useNotifications action identity', () => {
  it('keeps every action identical across renders and state changes', () => {
    const seen: NotificationsValue[] = [];
    function Probe() {
      seen.push(useNotifications());
      return null;
    }
    let renderer: ReturnType<typeof create>;
    act(() => {
      renderer = create(<Probe />);
    });
    act(() => {
      renderer.update(<Probe />);
    });
    act(() => {
      seen[0].setEnabled(false);
    });
    act(() => {
      seen[0].setEnabled(true);
    });

    expect(seen.length).toBeGreaterThanOrEqual(3);
    const first = seen[0];
    for (const value of seen.slice(1)) {
      expect(value.refreshPermission).toBe(first.refreshPermission);
      expect(value.requestPermission).toBe(first.requestPermission);
      expect(value.notifyReply).toBe(first.notifyReply);
      expect(value.askPermissionInContext).toBe(first.askPermissionInContext);
      expect(value.setEnabled).toBe(first.setEnabled);
      expect(value.clearLiveUnread).toBe(first.clearLiveUnread);
    }
    act(() => {
      renderer.unmount();
    });
  });

  it('routes stable actions to the bound slots', async () => {
    const notifyReply = jest.fn();
    const askPermissionInContext = jest.fn();
    const refreshPermission = jest.fn(async () => undefined);
    const requestPermission = jest.fn(async () => 'granted' as const);
    const previous = { ...notificationsActions };
    Object.assign(notificationsActions, {
      notifyReply,
      askPermissionInContext,
      refreshPermission,
      requestPermission,
    });
    try {
      let value: NotificationsValue | null = null;
      function Probe() {
        value = useNotifications();
        return null;
      }
      let renderer: ReturnType<typeof create>;
      act(() => {
        renderer = create(<Probe />);
      });
      value!.notifyReply('agent', 'thread', 'body', 'title');
      value!.askPermissionInContext();
      await value!.refreshPermission();
      await expect(value!.requestPermission()).resolves.toBe('granted');
      expect(notifyReply).toHaveBeenCalledWith('agent', 'thread', 'body', 'title');
      expect(askPermissionInContext).toHaveBeenCalledTimes(1);
      expect(refreshPermission).toHaveBeenCalledTimes(1);
      expect(requestPermission).toHaveBeenCalledTimes(1);
      act(() => {
        renderer.unmount();
      });
    } finally {
      Object.assign(notificationsActions, previous);
    }
  });
});
