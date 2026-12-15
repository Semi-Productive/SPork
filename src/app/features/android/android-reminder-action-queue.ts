import { DroidLog } from '../../core/log';
import type { Task } from '../tasks/task.model';
import type {
  AndroidInterface,
  AndroidReminderDoneEntry,
  AndroidReminderSnoozeEvent,
} from './android-interface';

// Reminder notification Done/Snooze taps, queued natively by
// ReminderActionReceiver (ReminderDoneQueue.kt, ReminderSnoozeQueue.kt). The
// receiver has already dismissed the notification and cancelled or moved the
// alarm, so an entry leaves the native queue only once its op is written
// (docs/plans/2026-10-30-narrow-mobile-background-sync.md § 10, R1).

type QueueRecord = Record<string, unknown>;

const parseQueue = (json: string): unknown[] => {
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed) ? parsed : [];
};

const isRecord = (value: unknown): value is QueueRecord =>
  typeof value === 'object' && value !== null;

/** Only a read native keeps until acknowledged has ids to acknowledge. */
const getAckId = (entry: QueueRecord, isAckable: boolean): { id?: string } =>
  isAckable && typeof entry['id'] === 'string' ? { id: entry['id'] } : {};

/**
 * Done taps of a queue read: `{id, taskId}` entries, or bare task ids from the
 * clearing read of a native shell without acknowledge.
 */
export const parseReminderDoneQueue = (
  json: string,
  isAckable: boolean,
): AndroidReminderDoneEntry[] =>
  parseQueue(json).flatMap((entry): AndroidReminderDoneEntry[] => {
    if (typeof entry === 'string') {
      return [{ taskId: entry }];
    }
    return isRecord(entry) && typeof entry['taskId'] === 'string'
      ? [{ taskId: entry['taskId'], ...getAckId(entry, isAckable) }]
      : [];
  });

export const parseReminderSnoozeQueue = (
  json: string,
  isAckable: boolean,
): AndroidReminderSnoozeEvent[] =>
  parseQueue(json).flatMap((entry): AndroidReminderSnoozeEvent[] =>
    isRecord(entry) &&
    typeof entry['taskId'] === 'string' &&
    typeof entry['newRemindAt'] === 'number'
      ? [
          {
            taskId: entry['taskId'],
            newRemindAt: entry['newRemindAt'],
            ...(typeof entry['reminderType'] === 'string'
              ? { reminderType: entry['reminderType'] }
              : {}),
            ...getAckId(entry, isAckable),
          },
        ]
      : [],
  );

/**
 * Reads the reminder Done and Snooze queues into their subjects, on start and
 * on every resume. A native shell with acknowledge keeps each entry until
 * {@link ReminderQueueAcks} reports it written, so a later read delivers it
 * again; one without it (legacy online mode loads this web app into an older
 * APK) only has the clearing read.
 */
export const pullReminderActionQueues = (
  bridge: AndroidInterface,
  trigger: string,
): void => {
  try {
    const isAckable = !!bridge.ackReminderDoneQueue;
    const json = isAckable
      ? bridge.peekReminderDoneQueue?.()
      : bridge.getReminderDoneQueue?.();
    if (json) {
      const entries = parseReminderDoneQueue(json, isAckable);
      DroidLog.log(`${trigger}: reminder done queue`, {
        taskIds: entries.map((e) => e.taskId),
      });
      for (const entry of entries) {
        bridge.onReminderDone$.next(entry);
      }
    }
  } catch (e) {
    DroidLog.err('Failed to read reminder done queue', e);
  }

  try {
    const isAckable = !!bridge.ackReminderSnoozeQueue;
    const json = isAckable
      ? bridge.peekReminderSnoozeQueue?.()
      : bridge.getReminderSnoozeQueue?.();
    if (json) {
      const events = parseReminderSnoozeQueue(json, isAckable);
      DroidLog.log(`${trigger}: reminder snooze queue`, {
        taskIds: events.map((e) => e.taskId),
      });
      for (const event of events) {
        bridge.onReminderSnooze$.next(event);
      }
    }
  } catch (e) {
    DroidLog.err('Failed to read reminder snooze queue', e);
  }
};

export interface ReminderQueueAckDeps {
  flushPendingWrites: () => Promise<void>;
  hasUnrecoveredPersistFailure: () => boolean;
  hasDeferredWrites: () => boolean;
  /** Resolves after the next drain of the deferred actions, succeeded or not. */
  nextDeferredDrain: () => Promise<void>;
}

/**
 * Resolves true once every op dispatched so far is written. An action
 * dispatched while remote ops were applied is written by the deferred drain,
 * so that is awaited first. False after a failed write: the change exists only
 * in memory and is gone after the reload the user is asked for.
 */
export const waitUntilOpsWritten = async (
  deps: ReminderQueueAckDeps,
): Promise<boolean> => {
  while (deps.hasDeferredWrites()) {
    await deps.nextDeferredDrain();
  }
  await deps.flushPendingWrites();
  return !deps.hasUnrecoveredPersistFailure();
};

/**
 * Hands each queued reminder action to its handler and acknowledges it per
 * entry, only after the handler's op, or the state that made it skip the
 * entry, is written. An entry that is not acknowledged (the flush timed out, a
 * write failed, the handler threw, or it was never delivered, e.g. past the 20
 * a subject replays at start) stays queued natively and is delivered again by
 * the next read; the handlers skip a task already done or already at the
 * snooze target. An entry being handled is not handled a second time when the
 * start and resume reads both deliver it.
 */
export class ReminderQueueAcks {
  private readonly _inFlight = new Set<string>();

  constructor(
    private readonly _deps: ReminderQueueAckDeps,
    private readonly _ack: (id: string) => void,
  ) {}

  /** @param id absent for an entry from a clearing read: nothing to acknowledge */
  async run(id: string | undefined, handle: () => Promise<void>): Promise<void> {
    if (id !== undefined) {
      if (this._inFlight.has(id)) {
        return;
      }
      this._inFlight.add(id);
    }
    try {
      await handle();
      if (id !== undefined && (await waitUntilOpsWritten(this._deps))) {
        this._ack(id);
      }
    } catch (e) {
      // Not acknowledged: an entry native keeps is delivered again by the next read.
      DroidLog.err('Failed to apply a queued reminder action', e);
    } finally {
      if (id !== undefined) {
        this._inFlight.delete(id);
      }
    }
  }
}

/**
 * Whether the task already has the reminder a snooze sets, e.g. a snooze read
 * again after its op was written but before its entry was acknowledged. A
 * deadline snooze moves only the deadline reminder (ReminderModule._dispatchSnooze).
 */
export const isReminderSnoozeApplied = (
  task: Pick<Task, 'remindAt' | 'deadlineRemindAt'>,
  newRemindAt: number,
  reminderType?: string,
): boolean =>
  (reminderType === 'DEADLINE' ? task.deadlineRemindAt : task.remindAt) === newRemindAt;
