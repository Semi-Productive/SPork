import { ReplaySubject } from 'rxjs';
import {
  isReminderSnoozeApplied,
  parseReminderDoneQueue,
  parseReminderSnoozeQueue,
  pullReminderActionQueues,
  ReminderQueueAckDeps,
  ReminderQueueAcks,
  waitUntilOpsWritten,
} from './android-reminder-action-queue';
import type {
  AndroidInterface,
  AndroidReminderDoneEntry,
  AndroidReminderSnoozeEvent,
} from './android-interface';

describe('android reminder action queue', () => {
  describe('parseReminderDoneQueue', () => {
    it('reads entries with their ids from a read native keeps', () => {
      expect(
        parseReminderDoneQueue(
          '[{"id":"u1","taskId":"a","at":1},{"id":"legacy:b","taskId":"b"}]',
          true,
        ),
      ).toEqual([
        { taskId: 'a', id: 'u1' },
        { taskId: 'b', id: 'legacy:b' },
      ]);
    });

    it('reads the bare task ids of a clearing read without ids', () => {
      expect(parseReminderDoneQueue('["a","b"]', false)).toEqual([
        { taskId: 'a' },
        { taskId: 'b' },
      ]);
    });

    it('drops ids from a clearing read, which has nothing to acknowledge', () => {
      expect(parseReminderDoneQueue('[{"id":"u1","taskId":"a"}]', false)).toEqual([
        { taskId: 'a' },
      ]);
    });

    it('skips unusable entries', () => {
      expect(parseReminderDoneQueue('[{"id":"u1"},3,null,"a"]', true)).toEqual([
        { taskId: 'a' },
      ]);
      expect(parseReminderDoneQueue('{"a":true}', true)).toEqual([]);
    });
  });

  describe('parseReminderSnoozeQueue', () => {
    it('reads events with their ids from a read native keeps', () => {
      expect(
        parseReminderSnoozeQueue(
          '[{"id":"u1","taskId":"a","newRemindAt":5,"reminderType":"DEADLINE","at":1}]',
          true,
        ),
      ).toEqual([{ taskId: 'a', newRemindAt: 5, reminderType: 'DEADLINE', id: 'u1' }]);
    });

    it('reads events queued before deadline notifications, without a type', () => {
      expect(parseReminderSnoozeQueue('[{"taskId":"a","newRemindAt":5}]', false)).toEqual(
        [{ taskId: 'a', newRemindAt: 5 }],
      );
    });

    it('skips events without a target time', () => {
      expect(
        parseReminderSnoozeQueue('[{"id":"u1","taskId":"a"},{"taskId":"b"}]', true),
      ).toEqual([]);
    });
  });

  describe('pullReminderActionQueues', () => {
    const createBridge = (
      methods: Partial<AndroidInterface>,
    ): {
      bridge: AndroidInterface;
      done: AndroidReminderDoneEntry[];
      snoozes: AndroidReminderSnoozeEvent[];
    } => {
      const done: AndroidReminderDoneEntry[] = [];
      const snoozes: AndroidReminderSnoozeEvent[] = [];
      const onReminderDone$ = new ReplaySubject<AndroidReminderDoneEntry>(20);
      const onReminderSnooze$ = new ReplaySubject<AndroidReminderSnoozeEvent>(20);
      onReminderDone$.subscribe((e) => done.push(e));
      onReminderSnooze$.subscribe((e) => snoozes.push(e));
      return {
        bridge: { ...methods, onReminderDone$, onReminderSnooze$ } as AndroidInterface,
        done,
        snoozes,
      };
    };

    it('peeks when native can acknowledge and leaves the clearing reads alone', () => {
      const getReminderDoneQueue = jasmine.createSpy('getReminderDoneQueue');
      const getReminderSnoozeQueue = jasmine.createSpy('getReminderSnoozeQueue');
      const { bridge, done, snoozes } = createBridge({
        peekReminderDoneQueue: () => '[{"id":"u1","taskId":"a"}]',
        ackReminderDoneQueue: () => undefined,
        peekReminderSnoozeQueue: () =>
          '[{"id":"u2","taskId":"b","newRemindAt":5,"reminderType":"TASK"}]',
        ackReminderSnoozeQueue: () => undefined,
        getReminderDoneQueue,
        getReminderSnoozeQueue,
      });

      pullReminderActionQueues(bridge, 'Test');

      expect(done).toEqual([{ taskId: 'a', id: 'u1' }]);
      expect(snoozes).toEqual([
        { taskId: 'b', newRemindAt: 5, reminderType: 'TASK', id: 'u2' },
      ]);
      expect(getReminderDoneQueue).not.toHaveBeenCalled();
      expect(getReminderSnoozeQueue).not.toHaveBeenCalled();
    });

    // Legacy online mode loads this web app into an APK older than peek/ack.
    it('uses the clearing reads of a native shell without acknowledge', () => {
      const { bridge, done, snoozes } = createBridge({
        getReminderDoneQueue: () => '["a"]',
        getReminderSnoozeQueue: () => '[{"taskId":"b","newRemindAt":5}]',
      });

      pullReminderActionQueues(bridge, 'Test');

      expect(done).toEqual([{ taskId: 'a' }]);
      expect(snoozes).toEqual([{ taskId: 'b', newRemindAt: 5 }]);
    });

    it('still reads the snooze queue when the done queue is unreadable', () => {
      const { bridge, done, snoozes } = createBridge({
        peekReminderDoneQueue: () => 'not json',
        ackReminderDoneQueue: () => undefined,
        peekReminderSnoozeQueue: () => '[{"id":"u2","taskId":"b","newRemindAt":5}]',
        ackReminderSnoozeQueue: () => undefined,
      });

      pullReminderActionQueues(bridge, 'Test');

      expect(done).toEqual([]);
      expect(snoozes).toEqual([{ taskId: 'b', newRemindAt: 5, id: 'u2' }]);
    });
  });

  describe('waitUntilOpsWritten', () => {
    const createDeps = (
      overrides: Partial<ReminderQueueAckDeps> = {},
    ): ReminderQueueAckDeps => ({
      flushPendingWrites: jasmine.createSpy('flushPendingWrites').and.resolveTo(),
      hasUnrecoveredPersistFailure: () => false,
      hasDeferredWrites: () => false,
      nextDeferredDrain: jasmine.createSpy('nextDeferredDrain').and.resolveTo(),
      ...overrides,
    });

    it('is true once pending writes are flushed', async () => {
      const deps = createDeps();
      expect(await waitUntilOpsWritten(deps)).toBe(true);
      expect(deps.flushPendingWrites).toHaveBeenCalled();
    });

    it('is false after a write failed', async () => {
      expect(
        await waitUntilOpsWritten(
          createDeps({ hasUnrecoveredPersistFailure: () => true }),
        ),
      ).toBe(false);
    });

    // An action dispatched while remote ops were applied is buffered and
    // written by the deferred drain, not by the flush.
    it('waits for buffered actions to be drained before flushing', async () => {
      let bufferedCount = 2;
      const order: string[] = [];
      const deps = createDeps({
        hasDeferredWrites: () => bufferedCount > 0,
        nextDeferredDrain: async () => {
          order.push('drain');
          bufferedCount--;
        },
        flushPendingWrites: async () => {
          order.push('flush');
        },
      });

      expect(await waitUntilOpsWritten(deps)).toBe(true);
      expect(order).toEqual(['drain', 'drain', 'flush']);
    });
  });

  describe('ReminderQueueAcks', () => {
    let ack: jasmine.Spy<(id: string) => void>;
    let flush: jasmine.Spy<() => Promise<void>>;
    let isPersistFailed: boolean;
    let acks: ReminderQueueAcks;

    beforeEach(() => {
      ack = jasmine.createSpy('ack');
      flush = jasmine.createSpy('flushPendingWrites').and.resolveTo();
      isPersistFailed = false;
      acks = new ReminderQueueAcks(
        {
          flushPendingWrites: flush,
          hasUnrecoveredPersistFailure: () => isPersistFailed,
          hasDeferredWrites: () => false,
          nextDeferredDrain: () => Promise.resolve(),
        },
        ack,
      );
    });

    it('acknowledges an entry after its handler ran and its op is written', async () => {
      const order: string[] = [];
      flush.and.callFake(async () => {
        order.push('flush');
      });
      ack.and.callFake(() => order.push('ack'));

      await acks.run('u1', async () => {
        order.push('handle');
      });

      expect(order).toEqual(['handle', 'flush', 'ack']);
      expect(ack).toHaveBeenCalledOnceWith('u1');
    });

    it('keeps an entry queued while its op write is stalled', async () => {
      flush.and.returnValue(new Promise<void>(() => undefined));

      void acks.run('u1', () => Promise.resolve());
      await new Promise((resolve) => setTimeout(resolve));

      expect(ack).not.toHaveBeenCalled();
    });

    // The start and resume reads both deliver an entry that is still queued.
    it('does not handle an entry again while it is being handled', async () => {
      let finishFirst!: () => void;
      const handle = jasmine
        .createSpy('handle')
        .and.returnValues(
          new Promise<void>((resolve) => (finishFirst = resolve)),
          Promise.resolve(),
        );

      const first = acks.run('u1', handle);
      await acks.run('u1', handle);
      expect(handle).toHaveBeenCalledTimes(1);

      finishFirst();
      await first;
      expect(ack).toHaveBeenCalledOnceWith('u1');
    });

    it('handles other entries meanwhile', async () => {
      void acks.run('u1', () => new Promise<void>(() => undefined));
      await acks.run('u2', () => Promise.resolve());

      expect(ack).toHaveBeenCalledOnceWith('u2');
    });

    it('does not acknowledge after a failed write, and a later read retries it', async () => {
      isPersistFailed = true;
      const handle = jasmine.createSpy('handle').and.resolveTo();

      await acks.run('u1', handle);
      expect(ack).not.toHaveBeenCalled();

      isPersistFailed = false;
      await acks.run('u1', handle);
      expect(handle).toHaveBeenCalledTimes(2);
      expect(ack).toHaveBeenCalledOnceWith('u1');
    });

    it('does not acknowledge when the flush times out', async () => {
      flush.and.rejectWith(new Error('Operation write flush timeout'));

      await acks.run('u1', () => Promise.resolve());

      expect(ack).not.toHaveBeenCalled();
    });

    it('does not acknowledge when the handler fails', async () => {
      await acks.run('u1', () => Promise.reject(new Error('boom')));

      expect(flush).not.toHaveBeenCalled();
      expect(ack).not.toHaveBeenCalled();
    });

    it('runs an entry from a clearing read without acknowledging it', async () => {
      const handle = jasmine.createSpy('handle').and.resolveTo();

      await acks.run(undefined, handle);
      await acks.run(undefined, handle);

      expect(handle).toHaveBeenCalledTimes(2);
      expect(flush).not.toHaveBeenCalled();
      expect(ack).not.toHaveBeenCalled();
    });
  });

  describe('isReminderSnoozeApplied', () => {
    it('compares a task snooze with the task reminder', () => {
      expect(isReminderSnoozeApplied({ remindAt: 5 }, 5, 'TASK')).toBe(true);
      expect(isReminderSnoozeApplied({ remindAt: 5 }, 5)).toBe(true);
      expect(isReminderSnoozeApplied({ remindAt: 4 }, 5, 'TASK')).toBe(false);
      expect(isReminderSnoozeApplied({ deadlineRemindAt: 5 }, 5, 'TASK')).toBe(false);
    });

    it('compares a deadline snooze with the deadline reminder only', () => {
      expect(isReminderSnoozeApplied({ deadlineRemindAt: 5 }, 5, 'DEADLINE')).toBe(true);
      expect(isReminderSnoozeApplied({ remindAt: 5 }, 5, 'DEADLINE')).toBe(false);
    });
  });
});
