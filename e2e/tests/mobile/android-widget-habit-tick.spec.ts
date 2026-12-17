import { type Page } from '@playwright/test';
import { expect, test as base } from '../../fixtures/test.fixture';
import { installAndroidTimerBridge } from '../focus-mode/android-timer-bridge';
import { skipOnboardingForE2E, waitForAppReady } from '../../utils/waits';
import {
  assertNoRuntimeBrowserErrors,
  attachPageErrorCollector,
  installDevErrorDialogHandler,
} from '../../utils/runtime-errors';

const QUEUE_KEY = 'test-native-widget-habit';

type CounterState = {
  simpleCounter: {
    entities: Record<string, { title: string; countOnDay?: Record<string, number> }>;
  };
};
type HabitWindow = Window & {
  __e2eTestHelpers: {
    flushPendingWrites: () => Promise<void>;
    store: {
      subscribe: (callback: (state: CounterState) => void) => { unsubscribe: () => void };
    };
  };
};

/**
 * Native end of the widget habit queue (WidgetHabitQueue.kt): a map of
 * "<habitId>|<YYYY-MM-DD>" to the tapped target. localStorage survives the reload
 * the way SharedPreferences survive process death. Acknowledge removes only the
 * entries whose target still matches, as the native queue does.
 */
const installWidgetHabitQueue = (): void => {
  if (window !== window.top) return;
  const KEY = 'test-native-widget-habit';
  Object.assign((window as unknown as { SUPAndroid: object }).SUPAndroid, {
    peekWidgetHabitQueue: (): string | null => localStorage.getItem(KEY),
    ackWidgetHabitQueue: (ackedJson: string): void => {
      const queue: Record<string, boolean> = JSON.parse(
        localStorage.getItem(KEY) || '{}',
      );
      const acked: Record<string, boolean> = JSON.parse(ackedJson);
      for (const [key, target] of Object.entries(acked)) {
        if (queue[key] === target) delete queue[key];
      }
      if (Object.keys(queue).length) {
        localStorage.setItem(KEY, JSON.stringify(queue));
      } else {
        localStorage.removeItem(KEY);
      }
    },
  });
};

// The native bridge must precede Angular bootstrap: Android detection is
// module-level.
const test = base.extend({
  page: async ({ isolatedContext }, use) => {
    const page = await isolatedContext.newPage();
    const errors = attachPageErrorCollector(page, 'android-widget-habit');
    installDevErrorDialogHandler(page, 'android-widget-habit');
    await page.addInitScript(skipOnboardingForE2E);
    await page.addInitScript(installAndroidTimerBridge);
    await page.addInitScript(installWidgetHabitQueue);
    try {
      await page.goto('/#/habits');
      await waitForAppReady(page, { routeRegex: /habits/ });
      await use(page);
      assertNoRuntimeBrowserErrors(errors, 'android-widget-habit');
    } finally {
      await page.close();
    }
  },
});

const TITLE = 'Widget habit';

const createHabit = async (page: Page): Promise<void> => {
  const addBtn = page.locator('.add-habit-btn');
  await addBtn.waitFor({ state: 'visible', timeout: 15000 });
  await addBtn.click();
  const dialog = page.locator('dialog-simple-counter-edit-settings');
  await dialog.waitFor({ state: 'visible', timeout: 10000 });
  await dialog.locator('formly-form input').first().fill(TITLE);
  await dialog.locator('button[type="submit"]').click();
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  await page.locator('.habit-row', { hasText: TITLE }).waitFor({ state: 'visible' });
};

const readCounters = async (page: Page): Promise<CounterState['simpleCounter']> => {
  await page.waitForFunction(() => !!(window as unknown as HabitWindow).__e2eTestHelpers);
  return page.evaluate(() => {
    const store = (window as unknown as HabitWindow).__e2eTestHelpers.store;
    let state!: CounterState;
    store.subscribe((value) => (state = value)).unsubscribe();
    return state.simpleCounter;
  });
};

const getHabitId = async (page: Page): Promise<string> => {
  const entities = (await readCounters(page)).entities;
  const id = Object.keys(entities).find((key) => entities[key].title === TITLE);
  if (!id) throw new Error('habit not found');
  return id;
};

const getCount = async (page: Page, id: string, dayStr: string): Promise<number> =>
  (await readCounters(page)).entities[id]?.countOnDay?.[dayStr] ?? 0;

const getDayStr = (page: Page, offsetDays: number): Promise<string> =>
  page.evaluate((offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, offsetDays);

const readQueue = (page: Page): Promise<string | null> =>
  page.evaluate((key) => localStorage.getItem(key), QUEUE_KEY);

/** Persist the habit, put the widget's ticks in the fake queue, then restart the app. */
const queueTicksAndReload = async (
  page: Page,
  queue: Record<string, boolean>,
): Promise<void> => {
  await page.evaluate(async (entries) => {
    await (window as unknown as HabitWindow).__e2eTestHelpers.flushPendingWrites();
    localStorage.setItem('test-native-widget-habit', JSON.stringify(entries));
  }, queue);
  await page.reload();
  await waitForAppReady(page, { routeRegex: /habits/ });
};

test.describe('Android widget habit tick', () => {
  test('applies a tick queued while the app was closed and acknowledges it', async ({
    page,
  }) => {
    await createHabit(page);
    const id = await getHabitId(page);
    const today = await getDayStr(page, 0);
    expect(await getCount(page, id, today)).toBe(0);

    await queueTicksAndReload(page, { [`${id}|${today}`]: true });

    await expect.poll(() => getCount(page, id, today), { timeout: 15000 }).toBe(1);
    await expect.poll(() => readQueue(page)).toBeNull();
    await expect(
      page.locator('.habit-row', { hasText: TITLE }).locator('.check-circle.is-done'),
    ).toHaveCount(1);
  });

  test('acknowledges ticks for a deleted habit and a no-op tick without changing anything', async ({
    page,
  }) => {
    await createHabit(page);
    const id = await getHabitId(page);
    const today = await getDayStr(page, 0);
    const yesterday = await getDayStr(page, -1);

    await queueTicksAndReload(page, {
      [`deleted-habit-id|${today}`]: true,
      // un-ticking a day that was never ticked changes nothing
      [`${id}|${yesterday}`]: false,
    });

    await expect.poll(() => readQueue(page), { timeout: 15000 }).toBeNull();
    expect(await getCount(page, id, today)).toBe(0);
    expect(await getCount(page, id, yesterday)).toBe(0);
    await expect(
      page.locator('.habit-row', { hasText: TITLE }).locator('.check-circle.is-done'),
    ).toHaveCount(0);
  });
});
