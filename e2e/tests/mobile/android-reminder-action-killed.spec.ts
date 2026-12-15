import { type Page } from '@playwright/test';
import { expect, test as base } from '../../fixtures/test.fixture';
import { installAndroidTimerBridge } from '../focus-mode/android-timer-bridge';
import { skipOnboardingForE2E, waitForAppReady } from '../../utils/waits';
import {
  assertNoRuntimeBrowserErrors,
  attachPageErrorCollector,
  installDevErrorDialogHandler,
} from '../../utils/runtime-errors';

const DONE_KEY = 'test-native-reminder-done';
const SNOOZE_KEY = 'test-native-reminder-snooze';
const HOUR_MS = 3_600_000;

type TaskState = {
  tasks: {
    entities: Record<
      string,
      { id: string; title: string; isDone: boolean; remindAt?: number | null }
    >;
  };
};
type ReminderWindow = Window & {
  __e2eTestHelpers: {
    hydrationState: {
      startApplyingRemoteOps: () => void;
      endApplyingRemoteOps: () => void;
    };
    flushPendingWrites: () => Promise<void>;
    processDeferredActions: () => Promise<void>;
    store: {
      subscribe: (callback: (state: TaskState) => void) => { unsubscribe: () => void };
    };
  };
  SUPAndroid: { onResume$: { next: () => void } };
};

/**
 * Native end of the reminder notification Done/Snooze queues
 * (ReminderDoneQueue.kt, ReminderSnoozeQueue.kt). localStorage survives the
 * reload the way SharedPreferences survive process death. The clearing reads
 * return the shapes a web app older than peek/ack expects.
 */
const installReminderActionQueues = (): void => {
  if (window !== window.top) return;
  const DONE = 'test-native-reminder-done';
  const SNOOZE = 'test-native-reminder-snooze';
  type Entry = { id: string; taskId: string };
  const read = (key: string): Entry[] => JSON.parse(localStorage.getItem(key) || '[]');
  const write = (key: string, entries: Entry[]): void => {
    if (entries.length) {
      localStorage.setItem(key, JSON.stringify(entries));
    } else {
      localStorage.removeItem(key);
    }
  };
  const takeAll = (key: string): Entry[] => {
    const entries = read(key);
    localStorage.removeItem(key);
    return entries;
  };
  Object.assign((window as unknown as { SUPAndroid: object }).SUPAndroid, {
    getReminderDoneQueue: (): string | null => {
      const entries = takeAll(DONE);
      return entries.length ? JSON.stringify(entries.map((e) => e.taskId)) : null;
    },
    getReminderSnoozeQueue: (): string | null => {
      const entries = takeAll(SNOOZE);
      return entries.length ? JSON.stringify(entries) : null;
    },
    peekReminderDoneQueue: (): string | null => localStorage.getItem(DONE),
    ackReminderDoneQueue: (id: string): void =>
      write(
        DONE,
        read(DONE).filter((e) => e.id !== id),
      ),
    peekReminderSnoozeQueue: (): string | null => localStorage.getItem(SNOOZE),
    ackReminderSnoozeQueue: (id: string): void =>
      write(
        SNOOZE,
        read(SNOOZE).filter((e) => e.id !== id),
      ),
  });
};

// The native bridge must precede Angular bootstrap: Android detection is
// module-level.
const test = base.extend({
  page: async ({ isolatedContext }, use) => {
    const page = await isolatedContext.newPage();
    const errors = attachPageErrorCollector(page, 'android-reminder');
    installDevErrorDialogHandler(page, 'android-reminder');
    await page.addInitScript(skipOnboardingForE2E);
    await page.addInitScript(installAndroidTimerBridge);
    await page.addInitScript(installReminderActionQueues);
    try {
      await page.goto('/');
      await waitForAppReady(page);
      await use(page);
      assertNoRuntimeBrowserErrors(errors, 'android-reminder');
    } finally {
      await page.close();
    }
  },
});

const readTask = async (
  page: Page,
  taskId: string,
): Promise<TaskState['tasks']['entities'][string] | undefined> => {
  await page.waitForFunction(
    () => !!(window as unknown as ReminderWindow).__e2eTestHelpers,
  );
  return page.evaluate((id) => {
    const store = (window as unknown as ReminderWindow).__e2eTestHelpers.store;
    let state!: TaskState;
    store.subscribe((value) => (state = value)).unsubscribe();
    return state.tasks.entities[id];
  }, taskId);
};

const addTaskAndFlush = async (
  page: Page,
  addTask: (title: string) => Promise<void>,
  title: string,
): Promise<string> => {
  await addTask(title);
  const taskId = await page.evaluate((taskTitle) => {
    const store = (window as unknown as ReminderWindow).__e2eTestHelpers.store;
    let state!: TaskState;
    store.subscribe((value) => (state = value)).unsubscribe();
    return Object.values(state.tasks.entities).find((t) => t.title.endsWith(taskTitle))!
      .id;
  }, title);
  await page.evaluate(() =>
    (window as unknown as ReminderWindow).__e2eTestHelpers.flushPendingWrites(),
  );
  return taskId;
};

/**
 * Holds a write transaction over the whole op-log database until the page
 * goes away: the dispatch and reducer run, the op write does not finish
 * (as on a frozen Android app, docs/plans/2026-10-30-narrow-mobile-background-sync.md § 17).
 */
const stallOpLogWrites = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('SUP_OPS');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    await new Promise<void>((resolve) => {
      const store = db
        .transaction(Array.from(db.objectStoreNames), 'readwrite')
        .objectStore('ops');
      // A transaction commits once it has no pending request, so keep one open.
      const keepOpen = (): void => {
        store.count().onsuccess = () => {
          resolve();
          keepOpen();
        };
      };
      keepOpen();
    });
  });

/** A notification action queued natively, then the app comes to the front. */
const queueActionAndResume = (
  page: Page,
  key: string,
  entry: Record<string, unknown>,
): Promise<void> =>
  page.evaluate(
    ([queueKey, queued]) => {
      const queue = JSON.parse(localStorage.getItem(queueKey as string) || '[]');
      localStorage.setItem(queueKey as string, JSON.stringify([...queue, queued]));
      (window as unknown as ReminderWindow).SUPAndroid.onResume$.next();
    },
    [key, entry] as const,
  );

const readQueue = (page: Page, key: string): Promise<string | null> =>
  page.evaluate((queueKey) => localStorage.getItem(queueKey), key);

const reloadApp = async (page: Page): Promise<void> => {
  await page.reload();
  await waitForAppReady(page);
};

test.describe('Android reminder notification actions', () => {
  test('keep a Done tap through a process kill before its op was written', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const taskId = await addTaskAndFlush(
      page,
      (title) => workViewPage.addTask(title),
      'Done from a reminder',
    );

    await stallOpLogWrites(page);
    await queueActionAndResume(page, DONE_KEY, { id: 'done-1', taskId, at: Date.now() });
    await expect.poll(async () => (await readTask(page, taskId))?.isDone).toBe(true);

    // Process death: the in-memory change is gone, the native queue is not.
    await reloadApp(page);
    await expect.poll(async () => (await readTask(page, taskId))?.isDone).toBe(true);
    // Acknowledged once durable, so the next start no longer needs the queue.
    await expect.poll(() => readQueue(page, DONE_KEY)).toBeNull();
    await reloadApp(page);
    await expect.poll(async () => (await readTask(page, taskId))?.isDone).toBe(true);
  });

  test('keep a Snooze tap through a process kill before its op was written', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const taskId = await addTaskAndFlush(
      page,
      (title) => workViewPage.addTask(title),
      'Snoozed from a reminder',
    );
    const newRemindAt = Date.now() + HOUR_MS;

    await stallOpLogWrites(page);
    await queueActionAndResume(page, SNOOZE_KEY, {
      id: 'snooze-1',
      taskId,
      newRemindAt,
      reminderType: 'TASK',
      at: Date.now(),
    });
    await expect
      .poll(async () => (await readTask(page, taskId))?.remindAt)
      .toBe(newRemindAt);

    await reloadApp(page);
    await expect
      .poll(async () => (await readTask(page, taskId))?.remindAt)
      .toBe(newRemindAt);
    await expect.poll(() => readQueue(page, SNOOZE_KEY)).toBeNull();
    await reloadApp(page);
    await expect
      .poll(async () => (await readTask(page, taskId))?.remindAt)
      .toBe(newRemindAt);
  });

  // Dispatched while remote ops are applied, the op is buffered and written
  // by the deferred drain, not by the flush.
  test('keep a Done tap queued until its buffered op is written', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const taskId = await addTaskAndFlush(
      page,
      (title) => workViewPage.addTask(title),
      'Done while remote ops apply',
    );

    await page.evaluate(() =>
      (
        window as unknown as ReminderWindow
      ).__e2eTestHelpers.hydrationState.startApplyingRemoteOps(),
    );
    await queueActionAndResume(page, DONE_KEY, { id: 'done-buffered', taskId });
    await expect.poll(async () => (await readTask(page, taskId))?.isDone).toBe(true);
    expect(await readQueue(page, DONE_KEY)).not.toBeNull();

    await page.evaluate(async () => {
      const helpers = (window as unknown as ReminderWindow).__e2eTestHelpers;
      helpers.hydrationState.endApplyingRemoteOps();
      await helpers.processDeferredActions();
    });
    await expect.poll(() => readQueue(page, DONE_KEY)).toBeNull();
    await reloadApp(page);
    await expect.poll(async () => (await readTask(page, taskId))?.isDone).toBe(true);
  });

  // Legacy online mode loads this web app into an APK older than peek/ack.
  test('are applied by a native shell that only has the clearing reads', async ({
    page,
    workViewPage,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const bridge = (window as unknown as { SUPAndroid: Record<string, unknown> })
        .SUPAndroid;
      delete bridge.peekReminderDoneQueue;
      delete bridge.ackReminderDoneQueue;
      delete bridge.peekReminderSnoozeQueue;
      delete bridge.ackReminderSnoozeQueue;
    });
    await reloadApp(page);
    await workViewPage.waitForTaskList();
    const doneId = await addTaskAndFlush(
      page,
      (title) => workViewPage.addTask(title),
      'Done in an old shell',
    );
    const snoozedId = await addTaskAndFlush(
      page,
      (title) => workViewPage.addTask(title),
      'Snoozed in an old shell',
    );
    const newRemindAt = Date.now() + HOUR_MS;

    await queueActionAndResume(page, DONE_KEY, { id: 'old-done', taskId: doneId });
    await queueActionAndResume(page, SNOOZE_KEY, {
      id: 'old-snooze',
      taskId: snoozedId,
      newRemindAt,
      reminderType: 'TASK',
    });
    await expect.poll(async () => (await readTask(page, doneId))?.isDone).toBe(true);
    await expect
      .poll(async () => (await readTask(page, snoozedId))?.remindAt)
      .toBe(newRemindAt);
    expect(await readQueue(page, DONE_KEY)).toBeNull();
    expect(await readQueue(page, SNOOZE_KEY)).toBeNull();
  });
});
