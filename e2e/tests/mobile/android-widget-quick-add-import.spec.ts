import { type Page } from '@playwright/test';
import { expect, test as base } from '../../fixtures/test.fixture';
import { ProjectPage } from '../../pages/project.page';
import { TagPage } from '../../pages/tag.page';
import { installAndroidTimerBridge } from '../focus-mode/android-timer-bridge';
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
  timeEstimate: number;
  created: number;
};
type AppState = {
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
});
