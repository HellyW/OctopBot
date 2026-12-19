import { useDeviceToolsStore, type DeviceConfirmRequest } from '../device-tools-store';
import { useSessionSocketStore } from '../session-socket-store';

function request(callId: string): DeviceConfirmRequest {
  return {
    callId,
    name: 'phone.call',
    input: { number: '10086' },
    summary: '拨打 10086',
    threadId: 'main-thread',
    agentId: 'agent-1',
  };
}

describe('enqueueLocal approval waiters', () => {
  const sent: unknown[] = [];
  const executed: string[] = [];

  beforeEach(() => {
    sent.length = 0;
    executed.length = 0;
    useDeviceToolsStore.getState().resetQueue();
    useDeviceToolsStore.getState().setExecuteCall(callId => {
      executed.push(callId);
    });
    useSessionSocketStore.setState({
      send: frame => {
        sent.push(frame);
        return true;
      },
    });
  });

  afterEach(() => {
    useDeviceToolsStore.getState().resetQueue();
  });

  it('approve resolves true locally without socket or executeCall', async () => {
    const pending = useDeviceToolsStore.getState().enqueueLocal(request('local-1'));
    expect(useDeviceToolsStore.getState().queue).toHaveLength(1);
    useDeviceToolsStore.getState().approve('local-1');
    await expect(pending).resolves.toBe(true);
    expect(executed).toEqual([]);
    expect(sent).toEqual([]);
    expect(useDeviceToolsStore.getState().queue).toHaveLength(0);
  });

  it('cancel resolves false locally without a socket result', async () => {
    const pending = useDeviceToolsStore.getState().enqueueLocal(request('local-2'));
    useDeviceToolsStore.getState().cancel('local-2');
    await expect(pending).resolves.toBe(false);
    expect(sent).toEqual([]);
  });

  it('resetQueue settles waiters as denied', async () => {
    const pending = useDeviceToolsStore.getState().enqueueLocal(request('local-3'));
    useDeviceToolsStore.getState().resetQueue();
    await expect(pending).resolves.toBe(false);
  });

  it('server-path approvals keep the original behavior', () => {
    useDeviceToolsStore.getState().enqueue(request('server-1'));
    useDeviceToolsStore.getState().approve('server-1');
    expect(executed).toEqual(['server-1']);

    useDeviceToolsStore.getState().enqueue(request('server-2'));
    useDeviceToolsStore.getState().cancel('server-2');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'device_tool_result', call_id: 'server-2' });
  });
});
