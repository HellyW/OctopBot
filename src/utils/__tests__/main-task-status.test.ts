import { mainTaskStatus, taskElapsedLabel } from '../main-task-status';

describe('mainTaskStatus', () => {
  it('hides when idle with an empty queue', () => {
    expect(
      mainTaskStatus({ routing: false, busy: false, waiting: false, queued: 0, held: false })
        .visible,
    ).toBe(false);
  });

  it('shows assign active while routing, execute pending', () => {
    const status = mainTaskStatus({
      routing: true,
      busy: false,
      waiting: false,
      queued: 2,
      held: false,
    });
    expect(status).toMatchObject({
      visible: true,
      assign: 'active',
      execute: 'pending',
      queued: 2,
    });
  });

  it('marks assign done and execute active while the expert works', () => {
    const status = mainTaskStatus({
      routing: false,
      busy: true,
      waiting: false,
      queued: 0,
      held: false,
    });
    expect(status).toMatchObject({ assign: 'done', execute: 'active', finish: 'pending' });
  });

  it('shows execute waiting on a decision pause', () => {
    const status = mainTaskStatus({
      routing: false,
      busy: false,
      waiting: true,
      queued: 1,
      held: false,
    });
    expect(status).toMatchObject({ visible: true, assign: 'done', execute: 'waiting' });
  });

  it('stays visible for a held queue with nothing running', () => {
    const status = mainTaskStatus({
      routing: false,
      busy: false,
      waiting: false,
      queued: 1,
      held: true,
    });
    expect(status).toMatchObject({ visible: true, held: true, assign: 'pending' });
  });
});

describe('taskElapsedLabel', () => {
  it('formats seconds and minutes', () => {
    expect(taskElapsedLabel(1000, 13000)).toBe('12s');
    expect(taskElapsedLabel(0, 65000)).toBe('1:05');
    expect(taskElapsedLabel(5000, 1000)).toBe('0s');
  });
});
