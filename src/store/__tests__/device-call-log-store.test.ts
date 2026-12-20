import { recordDeviceCall, useDeviceCallLogStore } from '../device-call-log-store';

describe('device call log store', () => {
  beforeEach(() => {
    useDeviceCallLogStore.getState().clear();
  });

  it('starts empty', () => {
    expect(useDeviceCallLogStore.getState().lastCall).toBeNull();
  });

  it('records the latest call and replaces the previous one', () => {
    recordDeviceCall('clipboard.read', true, '12 chars', 1_000);
    expect(useDeviceCallLogStore.getState().lastCall).toEqual({
      name: 'clipboard.read',
      at: 1_000,
      ok: true,
      detail: '12 chars',
    });

    recordDeviceCall('location.current', false, 'permission denied', 2_000);
    expect(useDeviceCallLogStore.getState().lastCall).toEqual({
      name: 'location.current',
      at: 2_000,
      ok: false,
      detail: 'permission denied',
    });
  });

  it('defaults the timestamp to now and omits an absent detail', () => {
    const before = Date.now();
    recordDeviceCall('reminders.list', true);
    const entry = useDeviceCallLogStore.getState().lastCall;
    expect(entry?.name).toBe('reminders.list');
    expect(entry?.ok).toBe(true);
    expect(entry?.detail).toBeUndefined();
    expect(entry?.at).toBeGreaterThanOrEqual(before);
    expect(entry?.at).toBeLessThanOrEqual(Date.now());
  });

  it('caps detail length so payloads cannot ride along', () => {
    recordDeviceCall('clipboard.read', false, 'x'.repeat(500), 3_000);
    expect(useDeviceCallLogStore.getState().lastCall?.detail).toHaveLength(240);
  });

  it('clear resets to empty', () => {
    recordDeviceCall('clipboard.read', true, undefined, 4_000);
    useDeviceCallLogStore.getState().clear();
    expect(useDeviceCallLogStore.getState().lastCall).toBeNull();
  });
});
