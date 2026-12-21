import { AgentsApi } from '../agents';
import type { HttpClient } from '../http';

function fakeHttp() {
  const calls: { path: string }[] = [];
  const http = {
    get: (path: string) => {
      calls.push({ path });
      return Promise.resolve([]);
    },
    post: (path: string) => {
      calls.push({ path });
      return Promise.resolve(undefined);
    },
  } as unknown as HttpClient & { get: unknown; post: unknown };
  return { http: http, calls };
}

describe('AgentsApi request shapes', () => {
  it('defaults to scope=mine', async () => {
    const { http, calls } = fakeHttp();
    await new AgentsApi(http).list();
    expect(calls[0].path).toBe('/api/agents?scope=mine');
  });

  it('passes scope=all', async () => {
    const { http, calls } = fakeHttp();
    await new AgentsApi(http).list('all');
    expect(calls[0].path).toBe('/api/agents?scope=all');
  });

  it('builds agent action paths', async () => {
    const { http, calls } = fakeHttp();
    const api = new AgentsApi(http);
    await api.start('a1');
    await api.stop('a1');
    await api.markRead('a1');
    expect(calls.map(c => c.path)).toEqual([
      '/api/agents/a1/start',
      '/api/agents/a1/stop',
      '/api/agents/a1/read',
    ]);
  });

  it('percent-encodes bridge shadow ids in the path', async () => {
    const { http, calls } = fakeHttp();
    await new AgentsApi(http).welcome('bridge:c1:main');
    expect(calls[0].path).toBe('/api/agents/bridge%3Ac1%3Amain/chat/welcome');
  });

});

describe('AgentsApi.create', () => {
  it('posts the body with a longer timeout', async () => {
    const post = jest.fn().mockResolvedValue({ agent_id: 'a1' });
    const http = { post } as unknown as HttpClient;
    await new AgentsApi(http).create({ name: 'Notes', template_name: 'default' });
    expect(post).toHaveBeenCalledWith(
      '/api/agents',
      { name: 'Notes', template_name: 'default' },
      { timeoutMs: 60_000 },
    );
  });
});

describe('AgentsApi expert market', () => {
  it('searches hub, lists bundled, installs and creates from expert', async () => {
    const get = jest.fn().mockResolvedValue({ items: [] });
    const post = jest.fn().mockResolvedValue({ agent_id: 'a1' });
    const api = new AgentsApi({ get, post } as unknown as HttpClient);
    await api.hubExperts('税务 专家');
    await api.bundledExperts();
    await api.installHubExpert('tax pro', '税务顾问');
    await api.createFromExpert('poet', '诗词专家');
    expect(get.mock.calls.map(c => c[0])).toEqual([
      '/api/experts/hub?q=%E7%A8%8E%E5%8A%A1%20%E4%B8%93%E5%AE%B6',
      '/api/experts',
    ]);
    expect(post.mock.calls.map(c => c[0])).toEqual([
      '/api/experts/hub/tax%20pro/install',
      '/api/agents/from-expert/poet',
    ]);
    expect(post.mock.calls[0][1]).toEqual({ name: '税务顾问' });
  });
});
