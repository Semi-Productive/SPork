import { Dictionary } from '@ngrx/entity';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../simple-counter/simple-counter.model';
import { Subject, Subscription } from 'rxjs';
import {
  drainWidgetHabitQueue,
  getHabitTicksToApply,
  habitDrainTrigger$,
  WidgetHabitDrainDeps,
  WidgetHabitDrainState,
} from './widget-habit.effects';

const habit = (id: string, overrides: Partial<SimpleCounter> = {}): SimpleCounter =>
  ({
    id,
    title: id,
    isEnabled: true,
    type: SimpleCounterType.ClickCounter,
    isTrackStreaks: true,
    streakMinValue: 1,
    countOnDay: {},
    ...overrides,
  }) as SimpleCounter;

const entities = (...counters: SimpleCounter[]): Dictionary<SimpleCounter> =>
  Object.fromEntries(counters.map((c) => [c.id, c]));

describe('getHabitTicksToApply', () => {
  const DAY = '2026-12-17';

  it('turns a done tick into newVal 1 and an undo into 0', () => {
    const result = getHabitTicksToApply(
      JSON.stringify({ [`a|${DAY}`]: true, [`b|${DAY}`]: false }),
      entities(habit('a'), habit('b', { countOnDay: { [DAY]: 1 } })),
    );
    expect(result).toEqual([
      { id: 'a', dayStr: DAY, newVal: 1 },
      { id: 'b', dayStr: DAY, newVal: 0 },
    ]);
  });

  it('splits the key at the last "|" so an id containing one still works', () => {
    const result = getHabitTicksToApply(
      JSON.stringify({ [`x|y|${DAY}`]: true }),
      entities(habit('x|y')),
    );
    expect(result).toEqual([{ id: 'x|y', dayStr: DAY, newVal: 1 }]);
  });

  it('returns nothing for null, empty or unparseable input', () => {
    const e = entities(habit('a'));
    expect(getHabitTicksToApply(null, e)).toEqual([]);
    expect(getHabitTicksToApply('', e)).toEqual([]);
    expect(getHabitTicksToApply('not json', e)).toEqual([]);
    expect(getHabitTicksToApply('[1,2]', e)).toEqual([]);
    expect(getHabitTicksToApply('null', e)).toEqual([]);
  });

  it('skips bad keys, bad days and non-boolean targets', () => {
    const e = entities(habit('a'));
    const queue = JSON.stringify({
      nopipe: true,
      [`|${DAY}`]: true,
      ['a|2026-13-45x']: true,
      ['a|17.12.2026']: true,
      ['a|']: true,
      [`a|${DAY}`]: 'yes',
    });
    expect(getHabitTicksToApply(queue, e)).toEqual([]);
  });

  it('skips a deleted habit', () => {
    expect(
      getHabitTicksToApply(JSON.stringify({ [`gone|${DAY}`]: true }), entities()),
    ).toEqual([]);
  });

  it('skips disabled and non-qualifying habits', () => {
    const queue = JSON.stringify({
      [`off|${DAY}`]: true,
      [`stopwatch|${DAY}`]: true,
      [`nostreak|${DAY}`]: true,
      [`goal3|${DAY}`]: true,
    });
    const e = entities(
      habit('off', { isEnabled: false }),
      habit('stopwatch', { type: SimpleCounterType.StopWatch }),
      habit('nostreak', { isTrackStreaks: false }),
      habit('goal3', { streakMinValue: 3 }),
    );
    expect(getHabitTicksToApply(queue, e)).toEqual([]);
  });

  it('skips no-ops in both directions', () => {
    const queue = JSON.stringify({
      [`done|${DAY}`]: true,
      [`open|${DAY}`]: false,
      [`zero|${DAY}`]: false,
    });
    const e = entities(
      habit('done', { countOnDay: { [DAY]: 2 } }),
      habit('open'),
      habit('zero', { countOnDay: { [DAY]: 0 } }),
    );
    expect(getHabitTicksToApply(queue, e)).toEqual([]);
  });

  it('applies a tick on a day the habit is no longer scheduled for', () => {
    // 2026-12-17 is a Thursday; the habit now only runs on Mondays.
    const weekdays: Record<number, boolean> = {};
    weekdays[1] = true;
    const result = getHabitTicksToApply(
      JSON.stringify({ [`a|${DAY}`]: true }),
      entities(habit('a', { streakWeekDays: weekdays })),
    );
    expect(result).toEqual([{ id: 'a', dayStr: DAY, newVal: 1 }]);
  });

  describe('delivered read guard', () => {
    it('does not re-apply a target the previous unacknowledged read already held', () => {
      // The earlier drain applied the tick, the user un-ticked in the app, and the
      // earlier drain never acknowledged: the stale tick must not win again.
      const queue = JSON.stringify({ [`a|${DAY}`]: true });
      const e = entities(habit('a'));
      expect(getHabitTicksToApply(queue, e, queue)).toEqual([]);
    });

    it('applies a target that differs from the delivered one', () => {
      const e = entities(habit('a', { countOnDay: { [DAY]: 1 } }));
      const result = getHabitTicksToApply(
        JSON.stringify({ [`a|${DAY}`]: false }),
        e,
        JSON.stringify({ [`a|${DAY}`]: true }),
      );
      expect(result).toEqual([{ id: 'a', dayStr: DAY, newVal: 0 }]);
    });

    it('applies entries the delivered read did not hold and ignores a broken delivered read', () => {
      const e = entities(habit('a'));
      const queue = JSON.stringify({ [`a|${DAY}`]: true });
      expect(getHabitTicksToApply(queue, e, 'garbage')).toEqual([
        { id: 'a', dayStr: DAY, newVal: 1 },
      ]);
      expect(
        getHabitTicksToApply(queue, e, JSON.stringify({ [`b|${DAY}`]: true })),
      ).toEqual([{ id: 'a', dayStr: DAY, newVal: 1 }]);
    });
  });
});

describe('drainWidgetHabitQueue', () => {
  const DAY = '2026-12-17';
  const QUEUE = JSON.stringify({ [`a|${DAY}`]: true, [`gone|${DAY}`]: true });

  const setup = (
    overrides: Partial<WidgetHabitDrainDeps> = {},
    queue: string | null = QUEUE,
  ): { deps: WidgetHabitDrainDeps; calls: string[]; state: WidgetHabitDrainState } => {
    const calls: string[] = [];
    const state: WidgetHabitDrainState = {};
    const deps: WidgetHabitDrainDeps = {
      peekQueue: () => {
        calls.push('peek');
        return queue;
      },
      readCounters: async () => entities(habit('a')),
      setCounterForDate: (id, date, newVal) => calls.push(`set:${id}:${date}:${newVal}`),
      flushPendingWrites: async () => {
        calls.push('flush');
      },
      hasUnrecoveredPersistFailure: () => false,
      isInSyncWindow: () => false,
      waitUntilOutsideSyncWindow: async () => {
        calls.push('wait');
      },
      pushSnapshot: async () => {
        calls.push('push');
        return true;
      },
      acknowledgeQueue: (json) => calls.push(`ack:${json}`),
      ...overrides,
    };
    return { deps, calls, state };
  };

  it('applies one set per change, then flushes, pushes and acknowledges the whole read', async () => {
    const { deps, calls, state } = setup();
    expect(await drainWidgetHabitQueue(deps, state)).toBe(1);
    expect(calls.filter((c) => c.startsWith('set:'))).toEqual([`set:a:${DAY}:1`]);
    expect(calls.slice(-3)).toEqual(['flush', 'push', `ack:${QUEUE}`]);
    expect(state.deliveredJson).toBeUndefined();
  });

  it('returns at once on an empty queue, with no waiting', async () => {
    const { deps, calls, state } = setup({}, null);
    expect(await drainWidgetHabitQueue(deps, state)).toBe(0);
    expect(calls).toEqual(['peek']);
  });

  it('acknowledges skipped and no-op entries without applying anything', async () => {
    const { deps, calls, state } = setup({
      readCounters: async () => entities(habit('a', { countOnDay: { [DAY]: 1 } })),
    });
    expect(await drainWidgetHabitQueue(deps, state)).toBe(0);
    expect(calls.some((c) => c.startsWith('set:'))).toBeFalse();
    expect(calls).toContain(`ack:${QUEUE}`);
  });

  it('applies nothing while the sync window is open, then applies once it closes', async () => {
    let open = true;
    const { deps, calls, state } = setup({
      isInSyncWindow: () => open,
      waitUntilOutsideSyncWindow: async () => {
        calls.push('wait');
        open = false;
      },
    });
    await drainWidgetHabitQueue(deps, state);
    expect(calls.indexOf('wait')).toBeLessThan(
      calls.findIndex((c) => c.startsWith('set:')),
    );
  });

  it('does not re-apply a delivered read after a failed push', async () => {
    const { deps, calls, state } = setup({ pushSnapshot: async () => false });
    await expectAsync(drainWidgetHabitQueue(deps, state)).toBeRejected();
    expect(calls.filter((c) => c.startsWith('set:')).length).toBe(1);
    expect(calls.some((c) => c.startsWith('ack:'))).toBeFalse();
    expect(state.deliveredJson).toBe(QUEUE);

    // The user un-ticks in the app; the retried drain must not tick it again.
    const retry = setup({}, QUEUE);
    expect(await drainWidgetHabitQueue(retry.deps, state)).toBe(0);
    expect(retry.calls).toContain(`ack:${QUEUE}`);
  });

  it('acknowledges only after flush and push', async () => {
    const { deps, calls, state } = setup();
    await drainWidgetHabitQueue(deps, state);
    expect(calls.indexOf('flush')).toBeLessThan(calls.indexOf('push'));
    expect(calls.indexOf('push')).toBeLessThan(
      calls.findIndex((c) => c.startsWith('ack:')),
    );
  });

  it('refuses on an unrecovered persist failure and acknowledges nothing', async () => {
    const { deps, calls, state } = setup({ hasUnrecoveredPersistFailure: () => true });
    await expectAsync(drainWidgetHabitQueue(deps, state)).toBeRejected();
    expect(calls.some((c) => c.startsWith('set:') || c.startsWith('ack:'))).toBeFalse();
  });
});

describe('habitDrainTrigger$', () => {
  // Lets a resolved drain promise reach the operators.
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
  let resume$: Subject<void>;
  let coldStartReady$: Subject<void>;
  let resumeReady$: Subject<void>;
  let finishDrain: (() => void)[];
  let drain: jasmine.Spy<() => Promise<void>>;
  let sub: Subscription;

  beforeEach(() => {
    resume$ = new Subject();
    coldStartReady$ = new Subject();
    resumeReady$ = new Subject();
    finishDrain = [];
    drain = jasmine
      .createSpy('drain')
      .and.callFake(() => new Promise<void>((resolve) => finishDrain.push(resolve)));
    sub = habitDrainTrigger$(resume$, coldStartReady$, resumeReady$, drain).subscribe();
  });

  afterEach(() => sub.unsubscribe());

  it('drains at cold start only once the first sync is done', () => {
    resumeReady$.next();
    expect(drain).not.toHaveBeenCalled();
    coldStartReady$.next();
    expect(drain).toHaveBeenCalledTimes(1);
  });

  it('starts no second drain for resumes while waiting or draining', async () => {
    resume$.next();
    coldStartReady$.next();
    resume$.next();
    resumeReady$.next();
    expect(drain).toHaveBeenCalledTimes(1);
    finishDrain[0]();
    await settle();
    // Nothing was queued behind the drain.
    resumeReady$.next();
    expect(drain).toHaveBeenCalledTimes(1);
  });

  it('drains on a later resume once the data is loaded, not on the first-sync signal', async () => {
    coldStartReady$.next();
    finishDrain[0]();
    await settle();
    resume$.next();
    coldStartReady$.next();
    expect(drain).toHaveBeenCalledTimes(1);
    resumeReady$.next();
    expect(drain).toHaveBeenCalledTimes(2);
  });
});
