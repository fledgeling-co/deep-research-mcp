import { DELIVERY_HEALTH_WINDOW_MS, NOTICE_RETENTION_FLOOR_MS } from '@dossier/contract';
import { MemoryRunNoticeStore } from '../persistence/run.memory.stores';
import type { RunNoticeStore } from '../runs/ports';
import { NoticeRetention, noticeRetentionMs } from './notice.retention';

/**
 * The outbox's reclaim path, and the three things it must never do.
 *
 * The cases are arranged around what the sweep CANNOT reach rather than what it
 * removes, because the removal is one `deleteMany` and the constraints are the
 * feature. A retention sweep that can touch an owed notice loses deliveries to
 * save disk; one that can outrun the operator view blinds the surface
 * `DOS-delivery-observability` built.
 *
 * The store is the real `MemoryRunNoticeStore`, not a stub. A stub would prove
 * the loop and nothing about the filter, and the filter is where every property
 * asserted here actually lives.
 */

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const notice = (createdAt: number) =>
  ({
    channel: 'run',
    fleetId: 'fleet-a',
    runId: 'run_1',
    kind: 'finished',
    title: 'Your research is ready',
    body: 'Six sources, two contradictions.',
    deviceIds: ['device-iphone-1'],
    createdAt,
  }) as const;

describe('the notice retention window', () => {
  it('defaults to thirty days when nothing is configured', () => {
    expect(noticeRetentionMs({})).toBe(30 * DAY);
  });

  it('takes a configured number of days', () => {
    expect(noticeRetentionMs({ NOTICE_RETENTION_DAYS: '90' })).toBe(90 * DAY);
  });

  it('never drops below the operator view’s own window, however it is configured', () => {
    // The brief's constraint: a window that erases yesterday makes the admin
    // view answer a narrower question than it does today. The clamp is what
    // makes that unreachable rather than merely discouraged.
    expect(noticeRetentionMs({ NOTICE_RETENTION_DAYS: '1' })).toBe(NOTICE_RETENTION_FLOOR_MS);
    expect(noticeRetentionMs({ NOTICE_RETENTION_DAYS: '0' })).toBeGreaterThanOrEqual(
      DELIVERY_HEALTH_WINDOW_MS,
    );
    expect(noticeRetentionMs({ NOTICE_RETENTION_DAYS: 'soon' })).toBeGreaterThanOrEqual(
      DELIVERY_HEALTH_WINDOW_MS,
    );
    expect(noticeRetentionMs({ NOTICE_RETENTION_DAYS: '-5' })).toBeGreaterThanOrEqual(
      DELIVERY_HEALTH_WINDOW_MS,
    );
  });
});

describe('NoticeRetention', () => {
  let notices: MemoryRunNoticeStore;
  let retention: NoticeRetention;

  beforeEach(() => {
    notices = new MemoryRunNoticeStore();
    retention = new NoticeRetention(notices);
  });

  it('removes a notice that settled outside the window', async () => {
    const old = await notices.append(notice(NOW - 60 * DAY));
    await notices.markSent(old.id, NOW - 60 * DAY);

    expect(await retention.sweepOnce(NOW)).toBe(1);
    expect(await notices.listByFleet('fleet-a', 10)).toHaveLength(0);
  });

  it('leaves a notice that settled inside the window', async () => {
    const recent = await notices.append(notice(NOW - DAY));
    await notices.markSent(recent.id, NOW - DAY);

    expect(await retention.sweepOnce(NOW)).toBe(0);
    expect(await notices.listByFleet('fleet-a', 10)).toHaveLength(1);
  });

  it('never removes an owed notice, however old', async () => {
    // Appended a year ago and never sent. This is the property that makes the
    // sweep unable to lose a delivery: the rows it can see are the rows that
    // are already finished with.
    await notices.append(notice(NOW - 365 * DAY));

    expect(await retention.sweepOnce(NOW)).toBe(0);
    expect(await notices.listByFleet('fleet-a', 10)).toHaveLength(1);
  });

  it('leaves the operator view’s answer identical across a sweep', async () => {
    // A3, end to end and through the service rather than the store: with
    // retention misconfigured to an hour, the clamp still protects everything
    // the view can see.
    process.env.NOTICE_RETENTION_DAYS = '0';
    try {
      const visible = await notices.append(notice(NOW - 60_000));
      await notices.markSent(visible.id, NOW - 60_000);
      const ancient = await notices.append(notice(NOW - 90 * DAY));
      await notices.bury(ancient.id, NOW - 90 * DAY, 'attempts', 'gave up');

      const query = {
        sinceMillis: NOW - DELIVERY_HEALTH_WINDOW_MS,
        nowMillis: NOW,
        limit: 10,
      };
      const before = await notices.health(query);

      expect(await retention.sweepOnce(NOW)).toBe(1);
      expect(await notices.health(query)).toEqual(before);
    } finally {
      delete process.env.NOTICE_RETENTION_DAYS;
    }
  });

  it('swallows a store that throws rather than rejecting its timer', async () => {
    // A timer callback that throws is an unhandled rejection, and a process
    // must not die of reclaiming disk (`DOS-delivery-observability` A14).
    const broken = {
      purgeSettled: () => Promise.reject(new Error('mongo went away mid-sweep')),
    } as unknown as RunNoticeStore;

    await expect(new NoticeRetention(broken).sweep()).resolves.toBeUndefined();
  });

  it('reads the window at call time, so a change needs a restart and not a deploy', async () => {
    const row = await notices.append(notice(NOW - 45 * DAY));
    await notices.markSent(row.id, NOW - 45 * DAY);

    // Ninety days: outside nothing, so the row stays.
    process.env.NOTICE_RETENTION_DAYS = '90';
    try {
      expect(await retention.sweepOnce(NOW)).toBe(0);

      // Thirty: the same row, the same service instance, now outside.
      process.env.NOTICE_RETENTION_DAYS = '30';
      expect(await retention.sweepOnce(NOW)).toBe(1);
    } finally {
      delete process.env.NOTICE_RETENTION_DAYS;
    }
  });
});
