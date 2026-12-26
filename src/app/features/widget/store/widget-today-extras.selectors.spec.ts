/* eslint-disable @typescript-eslint/naming-convention */
import { Dictionary } from '@ngrx/entity';
import {
  getWidgetPushSelector,
  selectWidgetHabitSources,
  selectWidgetHabitsByDay,
  selectWidgetOverdueIdsByNextDay,
  selectWidgetSnapshot,
  WidgetOverdueIds,
} from './widget-today-extras.selectors';
import { selectWidgetData } from './widget.selectors';
import { EMPTY_SIMPLE_COUNTER } from '../../simple-counter/simple-counter.const';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../simple-counter/simple-counter.model';
import { WidgetData, WidgetHabit } from '../widget-data.model';
import { SchedulingSnapshot } from '../../tasks/store/task.selectors';
import { Task } from '../../tasks/task.model';
import {
  AppFeaturesConfig,
  LocalizationConfig,
  ReminderConfig,
  TasksConfig,
} from '../../config/global-config.model';
import { TaskReminderOptionId } from '../../tasks/task.model';
import { ProjectState } from '../../project/project.model';
import { TaskRepeatCfg } from '../../task-repeat-cfg/task-repeat-cfg.model';
import { WidgetNextDayPlan } from './widget-next-days.selectors';

// Friday; the next days run Saturday 2026-07-18 to Friday 2026-07-24.
const FRIDAY = '2026-07-17';
const SATURDAY = '2026-07-18';
const MONDAY = '2026-07-20';

const habit = (id: string, partial: Partial<SimpleCounter> = {}): SimpleCounter => ({
  ...EMPTY_SIMPLE_COUNTER,
  id,
  title: `Habit ${id}`,
  isEnabled: true,
  type: SimpleCounterType.ClickCounter,
  isTrackStreaks: true,
  ...partial,
});

const FEATURES = {
  isHabitsEnabled: true,
  isHabitsOnWidgetEnabled: true,
} as AppFeaturesConfig;

const QUICK_ADD_INPUTS = {
  localization: {} as LocalizationConfig,
  reminder: {} as ReminderConfig,
  tasks: {} as TasksConfig,
};

describe('widget-today-extras selectors', () => {
  describe('selectWidgetHabitSources', () => {
    it('should keep only habits that can appear on a widget, in store order', () => {
      const a = habit('a');
      const b = habit('b', { widgetMode: 'hidden' });
      const c = habit('c', { isEnabled: false });
      const d = habit('d', { isTrackStreaks: false });
      const e = habit('e');
      expect(selectWidgetHabitSources.projector([a, b, c, d, e])).toEqual([a, e]);
    });

    it('should return the same array while only an unrelated counter changes', () => {
      const a = habit('a');
      const stopwatch = (countOnDay: Record<string, number>): SimpleCounter =>
        habit('sw', { type: SimpleCounterType.StopWatch, countOnDay });
      const first = selectWidgetHabitSources.projector([a, stopwatch({ [FRIDAY]: 1 })]);
      const second = selectWidgetHabitSources.projector([a, stopwatch({ [FRIDAY]: 2 })]);
      expect(second).toBe(first);
    });

    it('should return a new array when a habit changes', () => {
      const a = habit('a');
      const first = selectWidgetHabitSources.projector([a]);
      const second = selectWidgetHabitSources.projector([
        { ...a, countOnDay: { [FRIDAY]: 1 } },
      ]);
      expect(second).not.toBe(first);
      expect(second[0].countOnDay[FRIDAY]).toBe(1);
    });
  });

  describe('selectWidgetHabitsByDay', () => {
    const byDay = (
      sources: SimpleCounter[],
      features: Partial<AppFeaturesConfig> = {},
      todayStr = FRIDAY,
    ): ReturnType<typeof selectWidgetHabitsByDay.projector> =>
      selectWidgetHabitsByDay.projector(sources, todayStr, {
        ...FEATURES,
        ...features,
      });

    it('should cover today and the seven days after it', () => {
      const result = byDay([habit('a')])!;
      expect(Object.keys(result)).toEqual([
        FRIDAY,
        '2026-07-18',
        '2026-07-19',
        '2026-07-20',
        '2026-07-21',
        '2026-07-22',
        '2026-07-23',
        '2026-07-24',
      ]);
    });

    it('should list a weekday habit only on its days', () => {
      // Saturday (6) and Monday (1)
      const a = habit('a', { streakWeekDays: { 6: true, 1: true } as never });
      const result = byDay([a])!;
      expect(result[FRIDAY]).toEqual([]);
      expect(result[SATURDAY].map((h) => h.id)).toEqual(['a']);
      expect(result['2026-07-19']).toEqual([]);
      expect(result[MONDAY].map((h) => h.id)).toEqual(['a']);
    });

    it('should list a weekly-frequency habit on every day', () => {
      const a = habit('a', { streakMode: 'weekly-frequency', streakWeeklyFrequency: 3 });
      const result = byDay([a])!;
      expect(Object.values(result).every((list) => list.length === 1)).toBeTrue();
    });

    it('should carry id, title and isDone per day', () => {
      const a = habit('a', {
        streakMode: 'weekly-frequency',
        countOnDay: { [FRIDAY]: 1, [SATURDAY]: 0 },
      });
      const result = byDay([a])!;
      expect(result[FRIDAY]).toEqual([{ id: 'a', title: 'Habit a', isDone: true }]);
      expect(result[SATURDAY]).toEqual([{ id: 'a', title: 'Habit a', isDone: false }]);
      expect(result[MONDAY][0].isDone).toBeFalse();
    });

    describe('hide-when-week-met', () => {
      const weekly = (countOnDay: Record<string, number>): SimpleCounter =>
        habit('a', {
          streakMode: 'weekly-frequency',
          streakWeeklyFrequency: 2,
          widgetMode: 'hide-when-week-met',
          countOnDay,
        });

      it('should hide the habit for the rest of the week once the goal is met', () => {
        // Monday and Tuesday done: the week of Friday 2026-07-17 has met 2 of 2
        const result = byDay([weekly({ '2026-07-13': 1, '2026-07-14': 1 })])!;
        expect(result[FRIDAY]).toEqual([]);
        expect(result[SATURDAY]).toEqual([]);
        expect(result['2026-07-19']).toEqual([]);
        // the next Monday starts a new week
        expect(result[MONDAY].map((h) => h.id)).toEqual(['a']);
      });

      it('should keep the habit while the goal is not met', () => {
        const result = byDay([weekly({ '2026-07-13': 1 })])!;
        expect(result[FRIDAY].map((h) => h.id)).toEqual(['a']);
      });

      it('should keep a habit done on that day so the tick shows', () => {
        const result = byDay([weekly({ '2026-07-13': 1, [FRIDAY]: 1 })])!;
        expect(result[FRIDAY]).toEqual([{ id: 'a', title: 'Habit a', isDone: true }]);
        expect(result[SATURDAY]).toEqual([]);
      });
    });

    it('should give null when either switch is off', () => {
      const a = habit('a');
      expect(byDay([a], { isHabitsEnabled: false })).toBeNull();
      expect(byDay([a], { isHabitsOnWidgetEnabled: false })).toBeNull();
    });

    it('should count a missing widget switch as on', () => {
      const result = byDay([habit('a')], { isHabitsOnWidgetEnabled: undefined })!;
      expect(result[FRIDAY].length).toBe(1);
    });

    it('should resolve weekdays from local noon of the date', () => {
      // a Sunday-only habit must show on 2026-07-19 whatever the time zone
      const a = habit('a', { streakWeekDays: { 0: true } as never });
      const result = byDay([a])!;
      expect(Object.keys(result).filter((d) => result[d].length)).toEqual(['2026-07-19']);
    });
  });

  describe('selectWidgetSnapshot', () => {
    const base = {
      v: 1,
      dayStr: FRIDAY,
      tasks: [],
      projectColors: { p0: '#000000' },
      nextDays: [
        { dayStr: SATURDAY, validUntil: 1, tasks: [] },
        { dayStr: MONDAY, validUntil: 2, tasks: [] },
      ],
    } as unknown as WidgetData;
    const byDay = {
      [FRIDAY]: [{ id: 'a', title: 'A', isDone: true }],
      [SATURDAY]: [{ id: 'b', title: 'B', isDone: false }],
      [MONDAY]: [],
    };

    const overdueIds = {
      [SATURDAY]: { ids: ['t1', 'gone'], hasMore: true as const },
      [MONDAY]: { ids: [] },
    };
    const entities = {
      t1: { id: 't1', title: 'T1', isDone: false, projectId: 'p1' },
      t2: { id: 't2', title: 'T2', isDone: false, projectId: 'p0' },
    } as unknown as Dictionary<Task>;
    const projectState = {
      ids: ['p0', 'p1'],
      entities: {
        p0: { id: 'p0', theme: { primary: '#ffffff' } },
        p1: { id: 'p1', theme: { primary: '#123456' } },
      },
    } as unknown as ProjectState;
    const run = (
      habits: Record<string, WidgetHabit[]> | null,
      overdue: Record<string, WidgetOverdueIds> = overdueIds,
    ): WidgetData =>
      selectWidgetSnapshot.projector(
        base,
        habits,
        overdue,
        entities,
        projectState,
        [],
        QUICK_ADD_INPUTS.localization,
        QUICK_ADD_INPUTS.reminder,
        QUICK_ADD_INPUTS.tasks,
        0,
      ) as WidgetData;

    describe('quickAdd', () => {
      const quickAdd = (
        inputs: Partial<typeof QUICK_ADD_INPUTS>,
        projects: ProjectState = projectState,
      ): WidgetData['quickAdd'] =>
        (
          selectWidgetSnapshot.projector(
            base,
            null,
            overdueIds,
            entities,
            projects,
            [],
            inputs.localization ?? QUICK_ADD_INPUTS.localization,
            inputs.reminder ?? QUICK_ADD_INPUTS.reminder,
            inputs.tasks ?? QUICK_ADD_INPUTS.tasks,
            0,
          ) as WidgetData
        ).quickAdd;
      const withInbox = {
        ids: ['p0', 'INBOX_PROJECT'],
        entities: {
          p0: { id: 'p0', title: 'Zero', isArchived: false },
          p1: { id: 'p1', title: 'One', isArchived: true },
          INBOX_PROJECT: { id: 'INBOX_PROJECT', title: 'Posteingang' },
        },
      } as unknown as ProjectState;

      it('should send the settings that are set', () => {
        expect(
          quickAdd(
            {
              localization: { firstDayOfWeek: 0 } as LocalizationConfig,
              reminder: {
                defaultTaskRemindOption: TaskReminderOptionId.m10,
              } as ReminderConfig,
              tasks: { defaultProjectId: 'p0' } as TasksConfig,
            },
            withInbox,
          ),
        ).toEqual({
          firstDayOfWeek: 0,
          defaultRemindOption: TaskReminderOptionId.m10,
          defaultProject: { id: 'p0', title: 'Zero' },
        });
      });

      it('should fall back to Monday, AtStart and the Inbox when nothing is set', () => {
        expect(quickAdd({}, withInbox)).toEqual({
          firstDayOfWeek: 1,
          defaultRemindOption: TaskReminderOptionId.AtStart,
          defaultProject: { id: 'INBOX_PROJECT', title: 'Posteingang' },
        });
      });

      it('should keep Sunday and fall back to Monday for null or a negative day', () => {
        const day = (firstDayOfWeek: number | null): number | undefined =>
          quickAdd({ localization: { firstDayOfWeek } as LocalizationConfig })
            ?.firstDayOfWeek;
        expect(day(0)).toBe(0);
        expect(day(6)).toBe(6);
        expect(day(null)).toBe(1);
        expect(day(-1)).toBe(1);
      });

      it('should use the Inbox for an archived, missing or unset default project', () => {
        for (const defaultProjectId of ['p1', 'gone', null, false] as const) {
          expect(
            quickAdd({ tasks: { defaultProjectId } as TasksConfig }, withInbox)
              ?.defaultProject,
          ).toEqual({ id: 'INBOX_PROJECT', title: 'Posteingang' });
        }
      });

      it('should name the Inbox even when the project state lacks it', () => {
        expect(quickAdd({})?.defaultProject).toEqual({
          id: 'INBOX_PROJECT',
          title: 'Inbox',
        });
      });
    });

    it('should add habits to the root and match next days by dayStr', () => {
      const result = run(byDay);
      expect(result.habits).toEqual(byDay[FRIDAY]);
      expect(result.nextDays[0].habits).toEqual(byDay[SATURDAY]);
      expect(result.nextDays[1].habits).toEqual([]);
    });

    it('should leave a next day without habits when its day is not in the map', () => {
      const result = run({ [FRIDAY]: [] });
      expect('habits' in result.nextDays[0]).toBe(false);
    });

    it('should write no habits field at all when habits are off', () => {
      const result = run(null);
      expect('habits' in result).toBe(false);
      expect('habits' in result.nextDays[0]).toBe(false);
    });

    it('should map overdue ids to tasks per day, skipping missing tasks', () => {
      const result = run(null);
      expect(result.nextDays[0].overdue).toEqual([
        { id: 't1', title: 'T1', isDone: false, projectId: 'p1' },
      ]);
      expect(result.nextDays[0].overdueHasMore).toBeTrue();
      expect(result.nextDays[1].overdue).toEqual([]);
      expect('overdueHasMore' in result.nextDays[1]).toBe(false);
    });

    // #12237: overdue rows carry no time, and keep the list cut at 20
    it("should send next days' overdue rows without times, cut at 20", () => {
      const ids = Array.from({ length: 21 }, (_, i) => `t${i}`);
      const tasks = Object.fromEntries(
        ids.map((id) => [
          id,
          {
            id,
            title: id,
            isDone: false,
            dueWithTime: new Date(2026, 6, 17, 9).getTime(),
            timeEstimate: 60000,
          } as Task,
        ]),
      );
      const idsByDay = selectWidgetOverdueIdsByNextDay.projector(
        ids.map((id) => ({ ...tasks[id], subTaskIds: [], tagIds: [] }) as never),
        FRIDAY,
        0,
      );
      const result = selectWidgetSnapshot.projector(
        base,
        null,
        idsByDay,
        tasks,
        projectState,
        [],
        QUICK_ADD_INPUTS.localization,
        QUICK_ADD_INPUTS.reminder,
        QUICK_ADD_INPUTS.tasks,
        0,
      ) as WidgetData;

      const overdue = result.nextDays[0].overdue!;
      expect(overdue.length).toBe(20);
      expect(overdue[0]).toEqual({ id: 't0', title: 't0', isDone: false });
    });

    it("should add the colour of a next day's overdue task to projectColors", () => {
      expect(run(null).projectColors).toEqual({ p0: '#000000', p1: '#123456' });
    });

    it('should keep the colours the base blob already has', () => {
      const result = run(null, { [SATURDAY]: { ids: ['t2'] } });
      expect(result.projectColors).toEqual({ p0: '#000000' });
    });

    it('should keep the base days when overdue is missing for a day', () => {
      const result = run(null, {});
      expect('overdue' in result.nextDays[0]).toBe(false);
    });

    describe('skip overdue repeats', () => {
      const SUNDAY = '2026-07-19';
      const instance = (id: string, partial: Partial<Task> = {}): Task =>
        ({
          id,
          title: id,
          isDone: false,
          repeatCfgId: 'c1',
          subTaskIds: [],
          timeSpent: 0,
          ...partial,
        }) as Task;
      const cfg = (skipOverdue: boolean): TaskRepeatCfg =>
        ({ id: 'c1', skipOverdue }) as TaskRepeatCfg;
      const plan = (
        dayStr: string,
        ...repeatCfgs: TaskRepeatCfg[]
      ): WidgetNextDayPlan => ({
        dayStr,
        taskIds: [],
        repeatCfgs,
      });
      const overdueOf = (
        tasks: Dictionary<Task>,
        plans: WidgetNextDayPlan[],
      ): string[][] =>
        (
          selectWidgetSnapshot.projector(
            base,
            null,
            { [SATURDAY]: { ids: ['r'] }, [MONDAY]: { ids: ['r'] } },
            tasks,
            projectState,
            plans,
            QUICK_ADD_INPUTS.localization,
            QUICK_ADD_INPUTS.reminder,
            QUICK_ADD_INPUTS.tasks,
            0,
          ) as WidgetData
        ).nextDays.map((day) => (day.overdue ?? []).map((task) => task.id));

      it('should leave out an untouched instance from the day its repeat is due again', () => {
        const tasks = { r: instance('r') };
        expect(
          overdueOf(tasks, [plan(SATURDAY, cfg(true)), plan(SUNDAY), plan(MONDAY)]),
        ).toEqual([[], []]);
        expect(
          overdueOf(tasks, [plan(SATURDAY), plan(SUNDAY, cfg(true)), plan(MONDAY)]),
        ).toEqual([['r'], []]);
      });

      it('should keep the instances the app keeps', () => {
        const plans = [plan(SATURDAY, cfg(true)), plan(SUNDAY), plan(MONDAY)];
        const doneSubTask = instance('s', { parentId: 'r', isDone: true });
        const kept: Dictionary<Task>[] = [
          { r: instance('r', { timeSpent: 60000 }) },
          { r: instance('r', { subTaskIds: ['s'] }), s: doneSubTask },
          { r: instance('r', { repeatCfgId: 'other' }) },
          { r: instance('r', { parentId: 'p' }) },
        ];
        for (const tasks of kept) {
          expect(overdueOf(tasks, plans)).toEqual([['r'], ['r']]);
        }
      });

      it('should keep instances of repeats without skip overdue', () => {
        expect(
          overdueOf({ r: instance('r') }, [plan(SATURDAY, cfg(false)), plan(MONDAY)]),
        ).toEqual([['r'], ['r']]);
      });
    });

    // #12237: Android lists a timed subtask as its own row under a listed parent
    describe('timed subtasks', () => {
      const HOUR = 60 * 60 * 1000;
      const at = (day: number, hours: number): number =>
        new Date(2026, 6, day, hours).getTime();
      const sub = (id: string, partial: Partial<Task>): Task =>
        ({
          id,
          title: id,
          isDone: false,
          parentId: 'top',
          subTaskIds: [],
          ...partial,
        }) as Task;
      const tasks: Dictionary<Task> = {
        top: {
          id: 'top',
          title: 'Top',
          isDone: false,
          dueWithTime: at(17, 8),
          subTaskIds: ['mid', 'deep', 'done', 'untimed', 'other-day', 'sat'],
        } as unknown as Task,
        mid: sub('mid', {
          dueWithTime: at(17, 9),
          timeEstimate: HOUR,
          projectId: 'p1',
        }),
        deep: sub('deep', { nestedUnderId: 'mid', dueWithTime: at(17, 10) }),
        done: sub('done', { isDone: true, dueWithTime: at(17, 7) }),
        untimed: sub('untimed', {}),
        ['other-day']: sub('other-day', { dueWithTime: at(19, 9) }),
        sat: sub('sat', { dueWithTime: at(18, 9) }),
        orphan: sub('orphan', { parentId: 'unlisted', dueWithTime: at(17, 11) }),
        unlisted: {
          id: 'unlisted',
          title: 'Unlisted',
          subTaskIds: ['orphan'],
        } as unknown as Task,
      };
      const plans: WidgetNextDayPlan[] = [
        { dayStr: SATURDAY, taskIds: ['top'], repeatCfgs: [] },
      ];
      const data = (
        entityMap = tasks,
        dayPlans = plans,
        startOfNextDayDiffMs = 0,
      ): WidgetData =>
        selectWidgetData.projector(
          ['top', 'orphan'],
          entityMap,
          projectState,
          [],
          FRIDAY,
          startOfNextDayDiffMs,
          null,
          [],
          new Map(),
          dayPlans,
          [],
          [],
        ) as WidgetData;
      const snapshot = (
        entityMap = tasks,
        dayPlans = plans,
        startOfNextDayDiffMs = 0,
      ): WidgetData =>
        selectWidgetSnapshot.projector(
          data(entityMap, dayPlans, startOfNextDayDiffMs),
          null,
          {},
          entityMap,
          projectState,
          dayPlans,
          QUICK_ADD_INPUTS.localization,
          QUICK_ADD_INPUTS.reminder,
          QUICK_ADD_INPUTS.tasks,
          startOfNextDayDiffMs,
        ) as WidgetData;

      it("should send each day's timed subtasks of listed parents, done ones too", () => {
        const result = snapshot();

        expect(result.timedSubTasks).toEqual([
          {
            id: 'mid',
            title: 'mid',
            isDone: false,
            projectId: 'p1',
            startsAt: at(17, 9),
            durationMs: HOUR,
            parentTitle: 'Top',
          },
          {
            id: 'deep',
            title: 'deep',
            isDone: false,
            startsAt: at(17, 10),
            parentTitle: 'mid',
          },
          {
            id: 'done',
            title: 'done',
            isDone: true,
            startsAt: at(17, 7),
            parentTitle: 'Top',
          },
        ]);
        expect(result.nextDays[0].timedSubTasks).toEqual([
          {
            id: 'sat',
            title: 'sat',
            isDone: false,
            startsAt: at(18, 9),
            parentTitle: 'Top',
          },
        ]);
        expect(result.projectColors).toEqual({ p1: '#123456' });
      });

      it('should put a subtask before the start of the next day on the day before', () => {
        const withNight: Dictionary<Task> = {
          ...tasks,
          top: { ...tasks.top!, subTaskIds: ['night'] },
          night: sub('night', { dueWithTime: at(18, 1) }),
        };

        const result = snapshot(withNight, plans, 4 * HOUR);

        expect(result.timedSubTasks!.map((t) => t.id)).toEqual(['night']);
        expect('timedSubTasks' in result.nextDays[0]).toBe(false);
      });

      it("should keep the timed subtask of a parent cut off a next day's list", () => {
        const fillerIds = Array.from({ length: 30 }, (_, i) => `filler${i}`);
        const withFillers: Dictionary<Task> = { ...tasks };
        for (const id of fillerIds) {
          withFillers[id] = { id, title: id, isDone: false, subTaskIds: [] } as never;
        }

        const day = snapshot(withFillers, [
          { dayStr: SATURDAY, taskIds: [...fillerIds, 'top'], repeatCfgs: [] },
        ]).nextDays[0];

        expect(day.tasks.map((t) => t.id)).not.toContain('top');
        expect(day.timedSubTasks!.map((t) => t.id)).toEqual(['sat']);
      });

      it('should keep a subtask whose parent is not listed in tasks', () => {
        const result = snapshot();

        expect(result.tasks.map((t) => [t.id, t.parentTitle])).toEqual([
          ['top', undefined],
          ['orphan', 'Unlisted'],
        ]);
        expect(result.timedSubTasks!.map((t) => t.id)).not.toContain('orphan');
      });

      it('should write no timedSubTasks field when there are none', () => {
        expect('timedSubTasks' in run(null)).toBe(false);
        expect('timedSubTasks' in run(null).nextDays[0]).toBe(false);
      });

      it('should give the iOS data no timedSubTasks', () => {
        const result = data();

        expect('timedSubTasks' in result).toBe(false);
        expect('timedSubTasks' in result.nextDays[0]).toBe(false);
      });
    });

    it('should not mutate the base snapshot', () => {
      run(byDay);
      expect('habits' in base).toBe(false);
      expect('habits' in base.nextDays[0]).toBe(false);
      expect('overdue' in base.nextDays[0]).toBe(false);
      expect(base.projectColors).toEqual({ p0: '#000000' });
    });
  });

  describe('selectWidgetOverdueIdsByNextDay', () => {
    const snap = (
      id: string,
      partial: Partial<SchedulingSnapshot> = {},
    ): SchedulingSnapshot => ({
      id,
      isDone: false,
      dueDay: null,
      dueWithTime: null,
      deadlineDay: null,
      deadlineWithTime: null,
      parentId: null,
      nestedUnderId: null,
      subTaskIds: [],
      tagIds: [],
      ...partial,
    });
    const run = (
      snaps: SchedulingSnapshot[],
      offset = 0,
    ): ReturnType<typeof selectWidgetOverdueIdsByNextDay.projector> =>
      selectWidgetOverdueIdsByNextDay.projector(snaps, FRIDAY, offset);

    it('should list an open task due today as overdue from the first next day, not today', () => {
      const result = run([snap('a', { dueDay: FRIDAY })]);
      expect(result[SATURDAY].ids).toEqual(['a']);
      expect(result[FRIDAY]).toBeUndefined();
    });

    it('should leave out done tasks', () => {
      const result = run([snap('a', { dueDay: FRIDAY, isDone: true })]);
      expect(result[SATURDAY].ids).toEqual([]);
    });

    it('should make a task due on a next day overdue from the day after', () => {
      const result = run([snap('a', { dueDay: SATURDAY })]);
      expect(result[SATURDAY].ids).toEqual([]);
      expect(result['2026-07-19'].ids).toEqual(['a']);
    });

    it('should honour the start-of-next-day offset for dueWithTime', () => {
      const twoHours = 2 * 60 * 60 * 1000;
      const dueAt = new Date(2026, 6, 18, 1, 0).getTime();
      // 01:00 on Saturday is before Saturday's logical start (02:00): overdue on Saturday
      expect(run([snap('a', { dueWithTime: dueAt })], twoHours)[SATURDAY].ids).toEqual([
        'a',
      ]);
      // without an offset it is after Saturday's start (00:00): not yet overdue
      expect(run([snap('a', { dueWithTime: dueAt })], 0)[SATURDAY].ids).toEqual([]);
    });

    it('should sort oldest due first', () => {
      const result = run([
        snap('late', { dueDay: FRIDAY }),
        snap('early', { dueDay: '2026-07-10' }),
      ]);
      expect(result[SATURDAY].ids).toEqual(['early', 'late']);
    });

    it('should cut at 20 ids and mark hasMore', () => {
      const snaps = Array.from({ length: 21 }, (_, i) =>
        snap(`t${i}`, { dueDay: FRIDAY }),
      );
      const day = run(snaps)[SATURDAY];
      expect(day.ids.length).toBe(20);
      expect(day.hasMore).toBeTrue();
      const exact = run(snaps.slice(0, 20))[SATURDAY];
      expect(exact.ids.length).toBe(20);
      expect(exact.hasMore).toBeUndefined();
    });

    it('should return the same reference when the result did not change', () => {
      const snaps = [snap('a', { dueDay: FRIDAY })];
      expect(run(snaps)).toBe(run(snaps));
      expect(run([...snaps])).toBe(run(snaps));
    });
  });
});

describe('getWidgetPushSelector', () => {
  it('uses the habit snapshot on Android and the plain data elsewhere', () => {
    expect(getWidgetPushSelector(true)).toBe(selectWidgetSnapshot);
    expect(getWidgetPushSelector(false)).toBe(selectWidgetData);
  });
});
