import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { DateService } from '../../core/date/date.service';
import { DEFAULT_DATE_INPUT_LOCALE } from '../../core/date-time-format/date-input-locale';
import { CapacitorReminderService } from '../../core/platform/capacitor-reminder.service';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { GlobalConfigService } from '../config/global-config.service';
import { INBOX_PROJECT } from '../project/project.const';
import { Project } from '../project/project.model';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectAllTags } from '../tag/store/tag.reducer';
import { Tag } from '../tag/tag.model';
import { addTaskRepeatCfgToTask } from '../task-repeat-cfg/store/task-repeat-cfg.actions';
import { addNewTagsFromShortSyntax } from '../tasks/store/task.actions';
import { DEFAULT_TASK, Task } from '../tasks/task.model';
import { TaskService } from '../tasks/task.service';
import { WorkContextType } from '../work-context/work-context.model';
import { generateNotificationId } from './android-notification-id.util';
import {
  hasQuickAddPicks,
  QuickAddCaptureImportService,
} from './quick-add-capture-import.service';

describe('QuickAddCaptureImportService', () => {
  const id = '7DCC80FA-577A-4D99-B16E-15D4B8787B62';
  const createdAt = new Date(2026, 0, 15, 10, 0).getTime();
  let service: QuickAddCaptureImportService;
  let store: MockStore;
  let taskService: jasmine.SpyObj<TaskService>;
  let shortSyntaxCfg: () => unknown;
  let reminderService: jasmine.SpyObj<CapacitorReminderService>;

  const setProjects = (...projects: Partial<Project>[]): void => {
    store.overrideSelector(selectAllProjects, projects as Project[]);
    store.refreshState();
  };
  const setTags = (...tags: Partial<Tag>[]): void => {
    store.overrideSelector(selectAllTags, tags as Tag[]);
    store.refreshState();
  };
  const dispatched = (): { type: string }[] =>
    (store.dispatch as jasmine.Spy).calls.allArgs().map((args) => args[0]);
  const addedTasks = (): ReturnType<typeof TaskSharedActions.addTask>[] =>
    dispatched().filter(
      (a): a is ReturnType<typeof TaskSharedActions.addTask> =>
        a.type === TaskSharedActions.addTask.type,
    );
  /** What the import does with one capture: parse it when read, then add its task. */
  const importCapture = async (
    title: string,
    picks: object,
    projectId?: string,
    earlyReminderAt?: number,
  ): Promise<void> => {
    const capture = await service.withParsedTitle({
      id,
      title,
      createdAt,
      picks,
      projectId,
      earlyReminderAt,
    });
    service.createTask(capture);
  };
  /** The reminder time the import gives a capture with these picks and title. */
  const remindAtOf = async (
    title: string,
    picks: object,
  ): Promise<number | undefined> => {
    await importCapture(title, picks);
    const remindAt = addedTasks()[0].task.remindAt;
    (store.dispatch as jasmine.Spy).calls.reset();
    return remindAt;
  };
  const FUTURE_DAY = '2030-01-20';
  const PAST_DAY = '2026-01-20';
  const PICKS_15 = { day: FUTURE_DAY, time: '15:00', remindOption: 'AtStart' };

  beforeEach(() => {
    taskService = jasmine.createSpyObj('TaskService', ['createNewTaskWithDefaults']);
    taskService.createNewTaskWithDefaults.and.callFake(
      ({ title, id: taskId, additional }) => ({
        ...DEFAULT_TASK,
        id: taskId as string,
        title: title as string,
        projectId: INBOX_PROJECT.id,
        ...additional,
      }),
    );
    shortSyntaxCfg = () => DEFAULT_GLOBAL_CONFIG.shortSyntax;
    // created before the module is configured: its provider takes the value then
    reminderService = jasmine.createSpyObj('CapacitorReminderService', [
      'cancelReminder',
    ]);
    reminderService.cancelReminder.and.resolveTo(true);
    TestBed.configureTestingModule({
      providers: [
        provideMockStore(),
        { provide: TaskService, useValue: taskService },
        { provide: CapacitorReminderService, useValue: reminderService },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: signal({
              timeTracking: { defaultEstimate: 900_000 },
              reminder: { defaultTaskRemindOption: 'AtStart' },
              get shortSyntax() {
                return shortSyntaxCfg();
              },
            }),
          },
        },
        {
          provide: DateService,
          useValue: {
            getStartOfNextDayDiffMs: () => 0,
            todayStr: () => '2026-01-15',
          },
        },
        {
          provide: DateTimeFormatService,
          useValue: { dateInputLocale: () => DEFAULT_DATE_INPUT_LOCALE },
        },
      ],
    });
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    service = TestBed.inject(QuickAddCaptureImportService);
    setProjects({ id: 'p1', title: 'Work', isArchived: false });
    setTags({ id: 't1', title: 'home' });
  });

  it('should tell captures with picks from older ones', () => {
    expect(hasQuickAddPicks({ picks: {} })).toBeTrue();
    expect(hasQuickAddPicks({ picks: { day: '2026-01-20' } })).toBeTrue();
    expect(hasQuickAddPicks({})).toBeFalse();
    expect(hasQuickAddPicks({ picks: null })).toBeFalse();
    expect(hasQuickAddPicks({ picks: 'today' })).toBeFalse();
  });

  it('should leave a capture without picks unparsed', async () => {
    const capture = { id, title: 'Read +Work', createdAt };

    expect(await service.withParsedTitle(capture)).toBe(capture);
  });

  it('should dispatch one addTask with the typed and picked fields merged', async () => {
    await importCapture(
      'Call Anna 30m',
      { day: '2026-01-20', tagIds: ['t1'], priority: 2 },
      'p1',
    );

    expect(dispatched().length).toBe(1);
    const action = addedTasks()[0];
    expect(action.isIgnoreShortSyntax).toBeTrue();
    expect(action.workContextType).toBe(WorkContextType.PROJECT);
    expect(action.workContextId).toBe('p1');
    expect(action.isAddToBacklog).toBeFalse();
    expect(action.isAddToBottom).toBeFalse();
    expect(action.task).toEqual(
      jasmine.objectContaining({
        id,
        title: 'Call Anna',
        created: createdAt,
        projectId: 'p1',
        tagIds: ['t1'],
        priority: 2,
        dueDay: '2026-01-20',
        timeEstimate: 30 * 60 * 1000,
      }),
    );
  });

  it('should add one repeat config to the task after addTask', async () => {
    await importCapture(
      'Water plants p1',
      { day: '2026-01-20', repeat: 'WEEKLY_CURRENT_WEEKDAY' },
      'p1',
    );

    expect(dispatched().map((a) => a.type)).toEqual([
      TaskSharedActions.addTask.type,
      addTaskRepeatCfgToTask.type,
    ]);
    const repeat = dispatched()[1] as ReturnType<typeof addTaskRepeatCfgToTask>;
    expect(repeat.taskId).toBe(id);
    expect(repeat.taskRepeatCfg).toEqual(
      jasmine.objectContaining({
        projectId: 'p1',
        repeatCycle: 'WEEKLY',
        startDate: '2026-01-20',
        priority: 3,
      }),
    );
    expect(addedTasks()[0].task.remindAt).toBeUndefined();
  });

  it('should schedule a timed task after addTask, as the add bar does', async () => {
    await importCapture(
      'Call Anna',
      { day: '2026-01-20', time: '15:00', remindOption: 'm10' },
      'p1',
    );

    expect(dispatched().map((a) => a.type)).toEqual([
      TaskSharedActions.addTask.type,
      TaskSharedActions.scheduleTaskWithTime.type,
    ]);
    const { task } = addedTasks()[0];
    const at15 = new Date(2026, 0, 20, 15, 0).getTime();
    const tenMinutesBefore = at15 - 600_000;
    expect(task.dueWithTime).toBe(at15);
    expect(task.remindAt).toBe(tenMinutesBefore);
    expect(dispatched()[1]).toEqual(
      TaskSharedActions.scheduleTaskWithTime({
        task: task as Task,
        dueWithTime: at15,
        remindAt: tenMinutesBefore,
        isMoveToBacklog: false,
      }),
    );
  });

  it('should schedule a typed time too', async () => {
    await importCapture('Call Anna @15:00', { day: '2026-01-20' }, 'p1');

    expect(dispatched().map((a) => a.type)).toEqual([
      TaskSharedActions.addTask.type,
      TaskSharedActions.scheduleTaskWithTime.type,
    ]);
  });

  it('should leave a timed repeat to the repeat effect', async () => {
    await importCapture(
      'Water plants',
      { day: '2026-01-20', time: '15:00', repeat: 'WEEKLY_CURRENT_WEEKDAY' },
      'p1',
    );

    expect(dispatched().map((a) => a.type)).toEqual([
      TaskSharedActions.addTask.type,
      addTaskRepeatCfgToTask.type,
    ]);
  });

  it('should add no repeat config without a repeat', async () => {
    await importCapture('Call Anna', { day: '2026-01-20' }, 'p1');

    expect(dispatched().map((a) => a.type)).toEqual([TaskSharedActions.addTask.type]);
  });

  it('should keep No date and the default estimate for empty picks', async () => {
    await importCapture('Read', {});

    const action = addedTasks()[0];
    expect(action.workContextId).toBe(INBOX_PROJECT.id);
    expect(action.task.dueDay).toBeUndefined();
    expect(action.task.timeEstimate).toBe(900_000);
  });

  // isIgnoreShortSyntax stops the effect that would plan it, so addTask must.
  it('should plan a task whose typed deadline is today', async () => {
    shortSyntaxCfg = () => ({
      ...DEFAULT_GLOBAL_CONFIG.shortSyntax,
      isEnableDeadline: true,
    });
    await importCapture('File taxes !today', {});

    const action = addedTasks()[0];
    expect(action.task.deadlineDay).toBe('2026-01-15');
    expect(action.autoPlanToday).toBe('2026-01-15');
    expect(action.autoPlanStartOfNextDayDiffMs).toBe(0);
  });

  it('should not plan a task whose deadline is later', async () => {
    shortSyntaxCfg = () => ({
      ...DEFAULT_GLOBAL_CONFIG.shortSyntax,
      isEnableDeadline: true,
    });
    await importCapture('File taxes !tomorrow', {});

    const action = addedTasks()[0];
    expect(action.task.deadlineDay).toBe('2026-01-16');
    expect(action.autoPlanToday).toBeUndefined();
    expect(action.autoPlanStartOfNextDayDiffMs).toBeUndefined();
  });

  it('should ask to create unknown typed tags after the task', async () => {
    await importCapture('Read #later', {});

    expect(dispatched().map((a) => a.type)).toEqual([
      TaskSharedActions.addTask.type,
      addNewTagsFromShortSyntax.type,
    ]);
    expect(dispatched()[1]).toEqual(
      addNewTagsFromShortSyntax({ taskId: id, newTitles: ['later'] }),
    );
  });

  it('should recheck the ids against the store when creating the task', async () => {
    const capture = await service.withParsedTitle({
      id,
      title: 'Read +Work',
      createdAt,
      picks: { tagIds: ['t1'] },
      projectId: 'p1',
    });
    // remote ops removed both after the title was parsed
    setProjects();
    setTags();
    service.createTask(capture);

    const action = addedTasks()[0];
    expect(action.workContextId).toBe(INBOX_PROJECT.id);
    expect(action.task.projectId).toBe(INBOX_PROJECT.id);
    expect(action.task.tagIds).toEqual([]);
  });

  // As the add bar: short syntax skips archived projects itself (#11285), so the
  // import may pass it all of them.
  it('should match a typed project among the unarchived projects only', async () => {
    setProjects(
      { id: 'p-old', title: 'Home', isArchived: true },
      { id: 'p-reno', title: 'Home Renovation', isArchived: false },
    );

    await importCapture('Paint +Home', {});

    const action = addedTasks()[0];
    expect(action.task.projectId).toBe('p-reno');
    expect(action.task.title).toBe('Paint');
  });

  it('should keep the text of a typed project that is only archived', async () => {
    setProjects(
      { id: 'p-old', title: 'Old', isArchived: true },
      { id: 'p1', title: 'Work', isArchived: false },
    );

    await importCapture('Paint +Old', {}, 'p1');

    const action = addedTasks()[0];
    expect(action.task.projectId).toBe('p1');
    expect(action.task.title).toBe('Paint +Old');
  });

  it('should leave the short syntax to the effect when parsing failed', async () => {
    shortSyntaxCfg = () => ({
      get isEnablePriority(): boolean {
        throw new TypeError('Secret title');
      },
    });
    await importCapture('Read +Work', { priority: 3 });

    const action = addedTasks()[0];
    expect(action.isIgnoreShortSyntax).toBeFalse();
    expect(action.task.title).toBe('Read +Work');
    expect(action.task.priority).toBe(3);
  });

  describe('the reminder the widget rang early', () => {
    it('should keep it when the task keeps the same future reminder', async () => {
      const remindAt = await remindAtOf('Call Anna', PICKS_15);

      await importCapture('Call Anna', PICKS_15, undefined, remindAt);

      expect(reminderService.cancelReminder).not.toHaveBeenCalled();
    });

    it('should cancel it when a typed time moved the reminder', async () => {
      const remindAt = await remindAtOf('Call Anna', PICKS_15);

      await importCapture('Call Anna @5pm', PICKS_15, undefined, remindAt);

      expect(reminderService.cancelReminder).toHaveBeenCalledOnceWith(
        generateNotificationId(id),
      );
    });

    it('should cancel it when a repeat is picked', async () => {
      // a repeat has no reminder time of its own; the widget rang at the one-off time
      const picks = { ...PICKS_15, repeat: 'DAILY' };
      const remindAt = await remindAtOf('Call Anna', PICKS_15);

      await importCapture('Call Anna', picks, undefined, remindAt);

      expect(reminderService.cancelReminder).toHaveBeenCalledOnceWith(
        generateNotificationId(id),
      );
    });

    it('should cancel it when its time has already passed', async () => {
      const picks = { day: PAST_DAY, time: '15:00', remindOption: 'AtStart' };
      const remindAt = await remindAtOf('Call Anna', picks);

      await importCapture('Call Anna', picks, undefined, remindAt);

      expect(reminderService.cancelReminder).toHaveBeenCalledOnceWith(
        generateNotificationId(id),
      );
    });

    it('should not cancel anything for a capture without an early reminder', async () => {
      await importCapture('Call Anna', PICKS_15);

      expect(reminderService.cancelReminder).not.toHaveBeenCalled();
    });

    it('should cancel before the task is added, so the new reminder is not removed', async () => {
      const remindAt = await remindAtOf('Call Anna', PICKS_15);
      const order: string[] = [];
      reminderService.cancelReminder.and.callFake(() => {
        order.push('cancel');
        return Promise.resolve(true);
      });
      (store.dispatch as jasmine.Spy).and.callFake((action: { type: string }) => {
        order.push(action.type);
      });

      await importCapture('Call Anna @5pm', PICKS_15, undefined, remindAt);

      expect(order[0]).toBe('cancel');
      expect(order.indexOf(TaskSharedActions.addTask.type)).toBeGreaterThan(0);
    });
  });
});
