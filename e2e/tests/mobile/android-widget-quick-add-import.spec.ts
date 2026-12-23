import { type Page } from '@playwright/test';
import { expect, test as base } from '../../fixtures/test.fixture';
import { ProjectPage } from '../../pages/project.page';
import { TagPage } from '../../pages/tag.page';
import { installAndroidTimerBridge } from '../focus-mode/android-timer-bridge';
import { generateNotificationId } from '../../../src/app/features/android/android-notification-id.util';
import { skipOnboardingForE2E, waitForAppReady } from '../../utils/waits';
import {
  assertNoRuntimeBrowserErrors,
  attachPageErrorCollector,
  installDevErrorDialogHandler,
} from '../../utils/runtime-errors';

const INBOX_KEY = 'test-native-capture-inbox';
const ACKED_KEY = 'test-native-capture-acked';
const PROJECT_TITLE = 'Work';
const TAG_TITLE = 'phone';
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

type E2eTask = {
  id: string;
  title: string;
  projectId: string;
  tagIds: string[];
  priority?: number;
  dueDay?: string | null;
  dueWithTime?: number | null;
  hasPlannedTime?: boolean;
  remindAt?: number;
  repeatCfgId?: string;
  timeEstimate: number;
  created: number;
};
type E2eRepeatCfg = {
  id: string;
  quickSetting: string;
  repeatCycle: string;
  repeatEvery: number;
  startDate?: string;
  startTime?: string;
};
type AppState = {
  taskRepeatCfg: { entities: Record<string, E2eRepeatCfg> };
  tasks: { entities: Record<string, E2eTask> };
  projects: { entities: Record<string, { id: string; title: string }> };
  tag: { entities: Record<string, { id: string; title: string }> };
};
type CaptureWindow = Window & {
  __e2eTestHelpers: {
    flushPendingWrites: () => Promise<void>;
    store: {
      subscribe: (callback: (state: AppState) => void) => { unsubscribe: () => void };
    };
  };
};

/**
 * Native end of the quick add (CaptureInbox.kt): captures wait in localStorage,
 * which survives the reload the way SharedPreferences survive process death.
 */
const installCaptureInbox = (): void => {
  if (window !== window.top) return;
  const INBOX = 'test-native-capture-inbox';
  const ACKED = 'test-native-capture-acked';
  const read = <T>(key: string): T[] => JSON.parse(localStorage.getItem(key) || '[]');
  Object.assign((window as unknown as { SUPAndroid: object }).SUPAndroid, {
    getPendingCaptures: (): string => JSON.stringify(read(INBOX)),
    acknowledgeCapture: (id: string): boolean => {
      localStorage.setItem(ACKED, JSON.stringify([...read<string>(ACKED), id]));
      localStorage.setItem(
        INBOX,
        JSON.stringify(read<{ id: string }>(INBOX).filter((c) => c.id !== id)),
      );
      return true;
    },
  });
};

type NativeCall = { op: 'schedule' | 'cancel'; id: number; reminderType?: string };

/** Records the alarm calls the app makes through the native bridge. */
const installNativeCallRecorder = (): void => {
  if (window !== window.top) return;
  const calls: NativeCall[] = [];
  Object.assign((window as unknown as { SUPAndroid: object }).SUPAndroid, {
    scheduleNativeReminder: (
      id: number,
      _reminderId: string,
      _relatedId: string,
      _title: string,
      reminderType: string,
    ): void => {
      calls.push({ op: 'schedule', id, reminderType });
    },
    cancelNativeReminder: (id: number): void => {
      calls.push({ op: 'cancel', id });
    },
  });
  (window as unknown as { __nativeCalls: NativeCall[] }).__nativeCalls = calls;
};

const readNativeCalls = (page: Page): Promise<NativeCall[]> =>
  page.evaluate(
    () => (window as unknown as { __nativeCalls: NativeCall[] }).__nativeCalls,
  );

// The native bridge must precede Angular bootstrap: Android detection is
// module-level.
const test = base.extend({
  page: async ({ isolatedContext }, use) => {
    const page = await isolatedContext.newPage();
    const errors = attachPageErrorCollector(page, 'android-widget-quick-add');
    installDevErrorDialogHandler(page, 'android-widget-quick-add');
    await page.addInitScript(skipOnboardingForE2E);
    await page.addInitScript(installAndroidTimerBridge);
    await page.addInitScript(installCaptureInbox);
    await page.addInitScript(installNativeCallRecorder);
    try {
      await page.goto('/#/tag/TODAY/tasks');
      await waitForAppReady(page);
      await use(page);
      assertNoRuntimeBrowserErrors(errors, 'android-widget-quick-add');
    } finally {
      await page.close();
    }
  },
});

const readState = async (page: Page): Promise<AppState> => {
  await page.waitForFunction(
    () => !!(window as unknown as CaptureWindow).__e2eTestHelpers,
  );
  return page.evaluate(() => {
    const store = (window as unknown as CaptureWindow).__e2eTestHelpers.store;
    let state!: AppState;
    store.subscribe((value) => (state = value)).unsubscribe();
    return state;
  });
};

const findId = (
  entities: Record<string, { id: string; title: string }>,
  title: string,
): string => {
  const found = Object.values(entities).find((e) => e.title === title);
  if (!found) throw new Error(`${title} not found`);
  return found.id;
};

const createProjectAndTag = async (
  page: Page,
): Promise<{ projectId: string; tagId: string }> => {
  await new ProjectPage(page).createProject(PROJECT_TITLE);
  await new TagPage(page).createTag(TAG_TITLE);
  const state = await readState(page);
  return {
    projectId: findId(state.projects.entities, PROJECT_TITLE),
    tagId: findId(state.tag.entities, TAG_TITLE),
  };
};

/** Persist the seed data, put the captures in the fake inbox, then restart the app. */
const queueCapturesAndReload = async (page: Page, captures: object[]): Promise<void> => {
  await page.evaluate(
    async ({ key, value }) => {
      await (window as unknown as CaptureWindow).__e2eTestHelpers.flushPendingWrites();
      localStorage.setItem(key, value);
    },
    { key: INBOX_KEY, value: JSON.stringify(captures) },
  );
  await page.reload();
  await waitForAppReady(page);
};

const readAcked = (page: Page): Promise<string[]> =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '[]'), ACKED_KEY);

/** Local day as YYYY-MM-DD and, on that day, 15:00 as a timestamp. */
const getDay = (
  page: Page,
  offsetDays: number,
): Promise<{ dayStr: string; at15: number }> =>
  page.evaluate((offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    d.setHours(15, 0, 0, 0);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return {
      dayStr: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      at15: d.getTime(),
    };
  }, offsetDays);

test.describe('Android widget quick add import', () => {
  test('imports a capture with picks as one task, typed project winning', async ({
    page,
  }) => {
    const { projectId, tagId } = await createProjectAndTag(page);
    const tomorrow = await getDay(page, 1);
    const createdAt = Date.now();

    await queueCapturesAndReload(page, [
      {
        id: 'capture-with-picks',
        title: 'Call Anna +Work',
        createdAt,
        // the picked project: the typed +Work wins over it
        projectId: 'INBOX_PROJECT',
        picks: {
          day: tomorrow.dayStr,
          time: '15:00',
          remindOption: 'AtStart',
          // a tag deleted since the pick is dropped
          tagIds: [tagId, 'deleted-tag-id'],
          priority: 3,
        },
      },
    ]);

    await expect
      .poll(() => readAcked(page), { timeout: 15000 })
      .toEqual(['capture-with-picks']);
    const tasks = Object.values((await readState(page)).tasks.entities);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: 'capture-with-picks',
      title: 'Call Anna',
      projectId,
      tagIds: [tagId],
      priority: 3,
      dueWithTime: tomorrow.at15,
      hasPlannedTime: true,
      remindAt: tomorrow.at15,
      created: createdAt,
    });
    expect(tasks[0].dueDay).toBeFalsy();

    await page.goto(`/#/project/${projectId}/tasks`);
    await expect(page.locator('task', { hasText: 'Call Anna' })).toBeVisible();
  });

  test('keeps the early reminder when the import takes its time unchanged', async ({
    page,
  }) => {
    const tomorrow = await getDay(page, 1);
    const captureId = 'capture-early-kept';

    await queueCapturesAndReload(page, [
      {
        id: captureId,
        title: 'Call Anna',
        createdAt: Date.now(),
        projectId: 'INBOX_PROJECT',
        picks: { day: tomorrow.dayStr, time: '15:00', remindOption: 'AtStart' },
        // the widget rang at the task's own reminder time
        earlyReminderAt: tomorrow.at15,
      },
    ]);

    await expect.poll(() => readAcked(page), { timeout: 15000 }).toEqual([captureId]);
    const id = generateNotificationId(captureId);
    await expect
      .poll(() => readNativeCalls(page))
      .toContainEqual(
        expect.objectContaining({ op: 'schedule', id, reminderType: 'TASK' }),
      );
    expect(await readNativeCalls(page)).not.toContainEqual(
      expect.objectContaining({ op: 'cancel', id }),
    );
  });

  test('cancels the early reminder when a typed time moves it', async ({ page }) => {
    const tomorrow = await getDay(page, 1);
    const captureId = 'capture-early-moved';

    await queueCapturesAndReload(page, [
      {
        id: captureId,
        title: 'Call Anna @5pm',
        createdAt: Date.now(),
        projectId: 'INBOX_PROJECT',
        picks: { day: tomorrow.dayStr, time: '15:00', remindOption: 'AtStart' },
        earlyReminderAt: tomorrow.at15,
      },
    ]);

    await expect.poll(() => readAcked(page), { timeout: 15000 }).toEqual([captureId]);
    await expect
      .poll(() => readNativeCalls(page))
      .toContainEqual(
        expect.objectContaining({ op: 'cancel', id: generateNotificationId(captureId) }),
      );
  });

  test('imports an old capture without picks as before', async ({ page }) => {
    const today = await getDay(page, 0);

    // no picks: the short syntax effect parses the title, as it did before
    await queueCapturesAndReload(page, [
      { id: 'old-capture', title: 'Read book 30m', createdAt: Date.now() },
    ]);

    await expect.poll(() => readAcked(page), { timeout: 15000 }).toEqual(['old-capture']);
    await expect
      .poll(async () => (await readState(page)).tasks.entities['old-capture']?.title)
      .toBe('Read book');
    const tasks = Object.values((await readState(page)).tasks.entities);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      projectId: 'INBOX_PROJECT',
      tagIds: [],
      timeEstimate: 30 * 60 * 1000,
      dueDay: today.dayStr,
    });
    expect(tasks[0].priority).toBeFalsy();
    await expect(page.locator('task', { hasText: 'Read book' })).toBeVisible();
  });

  test('imports a picked weekly repeat as a task plus a repeat config', async ({
    page,
  }) => {
    const inTwoDays = await getDay(page, 2);
    await queueCapturesAndReload(page, [
      {
        id: 'weekly-capture',
        title: 'Water plants',
        createdAt: Date.now(),
        picks: {
          day: inTwoDays.dayStr,
          time: '15:00',
          remindOption: 'm15',
          repeat: 'WEEKLY_CURRENT_WEEKDAY',
        },
      },
    ]);

    await expect
      .poll(() => readAcked(page), { timeout: 15000 })
      .toEqual(['weekly-capture']);
    const state = await readState(page);
    const cfgs = Object.values(state.taskRepeatCfg.entities);
    expect(cfgs).toHaveLength(1);
    expect(cfgs[0]).toMatchObject({
      quickSetting: 'WEEKLY_CURRENT_WEEKDAY',
      repeatCycle: 'WEEKLY',
      repeatEvery: 1,
      startDate: inTwoDays.dayStr,
      startTime: '15:00',
    });
    const task = state.tasks.entities['weekly-capture'];
    expect(task.repeatCfgId).toBe(cfgs[0].id);
    // the importer sets no reminder; the repeat effect schedules the first instance
    // with the picked lead from the config
    expect(task.dueWithTime).toBe(inTwoDays.at15);
    await expect
      .poll(
        async () => (await readState(page)).tasks.entities['weekly-capture']?.remindAt,
      )
      .toBe(inTwoDays.at15 - FIFTEEN_MINUTES_MS);
  });

  test('imports a typed every-3-days repeat as an interval config', async ({ page }) => {
    await queueCapturesAndReload(page, [
      {
        id: 'interval-capture',
        title: 'Stretch @every 3 days',
        createdAt: Date.now(),
        picks: {},
      },
    ]);

    await expect
      .poll(() => readAcked(page), { timeout: 15000 })
      .toEqual(['interval-capture']);
    const state = await readState(page);
    const cfgs = Object.values(state.taskRepeatCfg.entities);
    expect(cfgs).toHaveLength(1);
    expect(cfgs[0]).toMatchObject({
      quickSetting: 'CUSTOM',
      repeatCycle: 'DAILY',
      repeatEvery: 3,
    });
    const task = state.tasks.entities['interval-capture'];
    expect(task.title).toBe('Stretch');
    expect(task.repeatCfgId).toBe(cfgs[0].id);
  });

  test('a timed repeat on a passed day lands on today, an untimed one stays overdue', async ({
    page,
  }) => {
    const yesterday = await getDay(page, -1);
    const today = await getDay(page, 0);
    await queueCapturesAndReload(page, [
      {
        id: 'timed-passed',
        title: 'Timed passed',
        createdAt: Date.now(),
        picks: { day: yesterday.dayStr, time: '15:00', repeat: 'WEEKLY_CURRENT_WEEKDAY' },
      },
      {
        id: 'untimed-passed',
        title: 'Untimed passed',
        createdAt: Date.now() + 1,
        picks: { day: yesterday.dayStr, repeat: 'WEEKLY_CURRENT_WEEKDAY' },
      },
    ]);

    await expect
      .poll(async () => (await readAcked(page)).length, { timeout: 15000 })
      .toBe(2);
    await expect
      .poll(
        async () => (await readState(page)).tasks.entities['timed-passed']?.dueWithTime,
      )
      .toBe(today.at15);
    const tasks = (await readState(page)).tasks.entities;
    expect(tasks['untimed-passed'].dueDay).toBe(yesterday.dayStr);
    expect(tasks['untimed-passed'].dueWithTime).toBeFalsy();
  });
});
