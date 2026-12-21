import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject, of, ReplaySubject } from 'rxjs';
import {
  ANDROID_CAPTURE_INBOX,
  ANDROID_CAPTURE_RECEIPTS_KEY,
  ANDROID_SHARE_RECEIPTS_KEY,
  AndroidCaptureImportService,
  AndroidCaptureInbox,
  readPendingCaptureIds,
} from './android-capture-import.service';
import { signal } from '@angular/core';
import { GlobalConfigService } from '../config/global-config.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { INBOX_PROJECT } from '../project/project.const';
import { getCaptureImportErrorReason } from '../tasks/native-capture/native-capture-importer.service';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { SyncTriggerService } from '../../imex/sync/sync-trigger.service';
import { HydrationStateService } from '../../op-log/apply/hydration-state.service';
import { OperationCaptureService } from '../../op-log/capture/operation-capture.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { selectTaskEntities } from '../tasks/store/task.selectors';
import { TaskService } from '../tasks/task.service';
import { DEFAULT_TASK } from '../tasks/task.model';
import { WorkContextType } from '../work-context/work-context.model';
import { TODAY_TAG } from '../tag/tag.const';
import { selectProjectFeatureState } from '../project/store/project.selectors';
import { Project } from '../project/project.model';
import { selectAllTags } from '../tag/store/tag.reducer';
import { Tag } from '../tag/tag.model';
import { DateService } from '../../core/date/date.service';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { DEFAULT_DATE_INPUT_LOCALE } from '../../core/date-time-format/date-input-locale';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { addTaskRepeatCfgToTask } from '../task-repeat-cfg/store/task-repeat-cfg.actions';
import { addNewTagsFromShortSyntax } from '../tasks/store/task.actions';

describe('AndroidCaptureImportService', () => {
  const id = '7DCC80FA-577A-4D99-B16E-15D4B8787B62';
  const id2 = '0F1B7C9E-3D2A-4B5C-8E6F-7A8B9C0D1E2F';
  let service: AndroidCaptureImportService;
  let store: MockStore;
  let taskService: jasmine.SpyObj<TaskService>;
  let flush: jasmine.SpyObj<OperationWriteFlushService>;
  let capture: jasmine.SpyObj<OperationCaptureService>;
  let loaded: ReplaySubject<boolean>;
  let syncWindow: BehaviorSubject<boolean>;
  let pending: string | null;
  let acknowledge: jasmine.Spy<(id: string) => boolean>;
  /** Undefined: an APK without share capture. */
  let shares: string | null | undefined;
  let shortSyntaxCfg: () => unknown;

  const setup = (withInbox = true): void => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ANDROID_CAPTURE_INBOX,
          useValue: withInbox
            ? {
                getPendingCaptures: () => pending,
                ...(shares === undefined ? {} : { getPendingShares: () => shares }),
                acknowledgeCapture: acknowledge,
              }
            : null,
        },
        provideMockStore({
          selectors: [
            { selector: selectTaskEntities, value: {} },
            { selector: selectProjectFeatureState, value: { ids: [], entities: {} } },
            { selector: selectAllTags, value: [] },
          ],
        }),
        { provide: TaskService, useValue: taskService },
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
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: loaded },
        },
        {
          provide: SyncTriggerService,
          useValue: { afterInitialSyncDoneStrict$: of(true) },
        },
        {
          provide: HydrationStateService,
          useValue: {
            isInSyncWindow$: syncWindow,
            isInSyncWindow: () => syncWindow.value,
          },
        },
        { provide: OperationWriteFlushService, useValue: flush },
        { provide: OperationCaptureService, useValue: capture },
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
      ],
    });
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    service = TestBed.inject(AndroidCaptureImportService);
  };

  const addedTasks = (): ReturnType<typeof TaskSharedActions.addTask>[] =>
    (store.dispatch as jasmine.Spy).calls
      .allArgs()
      .map((args) => args[0] as ReturnType<typeof TaskSharedActions.addTask>)
      .filter((action) => action.type === TaskSharedActions.addTask.type);

  const entries = (
    ...list: { id: string; title: string; projectId?: string | null }[]
  ): string =>
    JSON.stringify(list.map((e, i) => ({ v: 1, ...e, createdAt: i, source: 'overlay' })));

  beforeEach(() => {
    pending = entries({ id, title: 'Buy milk #shop' });
    acknowledge = jasmine.createSpy('acknowledgeCapture').and.returnValue(true);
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
    flush = jasmine.createSpyObj('Flush', ['flushPendingWrites']);
    flush.flushPendingWrites.and.resolveTo();
    capture = jasmine.createSpyObj('Capture', ['hasUnrecoveredPersistFailure']);
    capture.hasUnrecoveredPersistFailure.and.returnValue(false);
    loaded = new ReplaySubject<boolean>(1);
    syncWindow = new BehaviorSubject(false);
    shares = undefined;
    setup();
  });

  afterEach(() => {
    store.resetSelectors();
    localStorage.removeItem(ANDROID_CAPTURE_RECEIPTS_KEY);
    localStorage.removeItem(ANDROID_SHARE_RECEIPTS_KEY);
  });

  it('waits for data load, creates the task with the capture id, then acknowledges', async () => {
    const imported = service.importPending();
    await Promise.resolve();
    expect(addedTasks()).toEqual([]);
    loaded.next(true);
    expect(await imported).toBe(1);
    // As if typed into Today's add bar (short syntax on), only the id is
    // fixed: the import runs on whatever screen the app resumes on.
    expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledOnceWith({
      title: 'Buy milk #shop',
      id,
      workContextType: WorkContextType.TAG,
      workContextId: TODAY_TAG.id,
    });
    expect(addedTasks().length).toBe(1);
    const action = addedTasks()[0];
    expect(action.task.id).toBe(id);
    expect(action.task.title).toBe('Buy milk #shop');
    expect(action.workContextId).toBe(TODAY_TAG.id);
    expect(action.workContextType).toBe(WorkContextType.TAG);
    expect(action.isIgnoreShortSyntax).toBeUndefined();
    expect(flush.flushPendingWrites).toHaveBeenCalled();
    expect(acknowledge).toHaveBeenCalledOnceWith(id);
  });

  describe('quick add from a project widget', () => {
    const setProjects = (...projects: Partial<Project>[]): void => {
      store.overrideSelector(selectProjectFeatureState, {
        ids: projects.map((p) => p.id as string),
        entities: Object.fromEntries(projects.map((p) => [p.id, p as Project])),
      } as ReturnType<typeof selectProjectFeatureState>);
      store.refreshState();
    };

    beforeEach(() => loaded.next(true));

    it('files the task in the widget project', async () => {
      setProjects({ id: 'p1', isArchived: false });
      pending = entries({ id, title: 'Draft intro', projectId: 'p1' });

      expect(await service.importPending()).toBe(1);
      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledOnceWith({
        title: 'Draft intro',
        id,
        workContextType: WorkContextType.PROJECT,
        workContextId: 'p1',
      });
      expect(addedTasks()[0].workContextId).toBe('p1');
      expect(addedTasks()[0].workContextType).toBe(WorkContextType.PROJECT);
      expect(acknowledge).toHaveBeenCalledOnceWith(id);
    });

    it('falls back to Today when the project is gone or archived', async () => {
      setProjects({ id: 'archived', isArchived: true });
      pending = entries(
        { id, title: 'Gone', projectId: 'deleted' },
        { id: id2, title: 'Archived', projectId: 'archived' },
      );

      expect(await service.importPending()).toBe(2);
      expect(addedTasks().map((a) => a.workContextId)).toEqual([
        TODAY_TAG.id,
        TODAY_TAG.id,
      ]);
      expect(addedTasks().map((a) => a.workContextType)).toEqual([
        WorkContextType.TAG,
        WorkContextType.TAG,
      ]);
    });
  });

  it('does not acknowledge until the task write has completed', async () => {
    let finish!: () => void;
    flush.flushPendingWrites.and.returnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    loaded.next(true);
    const imported = service.importPending();
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
    expect(addedTasks().length).toBe(1);
    expect(acknowledge).not.toHaveBeenCalled();
    finish();
    await imported;
    expect(acknowledge).toHaveBeenCalledWith(id);
  });

  it('keeps the capture when persistence fails', async () => {
    capture.hasUnrecoveredPersistFailure.and.returnValue(true);
    loaded.next(true);
    await expectAsync(service.importPending()).toBeRejected();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('does not recreate a task that was persisted before a crash', async () => {
    store.overrideSelector(selectTaskEntities, {
      [id]: { ...DEFAULT_TASK, id, projectId: 'INBOX_PROJECT' },
    });
    store.refreshState();
    loaded.next(true);
    expect(await service.importPending()).toBe(0);
    expect(addedTasks()).toEqual([]);
    expect(acknowledge).toHaveBeenCalledWith(id);
  });

  it('retries a failed acknowledgement without creating the task again', async () => {
    acknowledge.and.returnValue(false);
    loaded.next(true);
    await expectAsync(service.importPending()).toBeRejected();
    // The user may delete the task before the retry; the receipt still covers it.
    acknowledge.and.returnValue(true);
    expect(await service.importPending()).toBe(0);
    expect(addedTasks().length).toBe(1);
    expect(acknowledge).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(ANDROID_CAPTURE_RECEIPTS_KEY)).toBe('[]');
  });

  it('waits until remote replay ends before creating a task', async () => {
    syncWindow.next(true);
    loaded.next(true);
    const imported = service.importPending();
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
    expect(addedTasks()).toEqual([]);
    syncWindow.next(false);
    await imported;
    expect(addedTasks().length).toBe(1);
  });

  it('imports several captures in order and skips malformed entries', async () => {
    pending = JSON.stringify([
      { v: 1, id, title: 'First', createdAt: 1 },
      { v: 1, id: 42, title: 'Bad id' },
      { v: 1, id: id2, title: '   ' },
      { v: 1, id: id2, title: 'Second', createdAt: 2 },
    ]);
    loaded.next(true);
    expect(await service.importPending()).toBe(2);
    expect(addedTasks().map((a) => a.task.title)).toEqual(['First', 'Second']);
  });

  it('fails without acknowledging when the native inbox cannot be read', async () => {
    pending = null;
    loaded.next(true);
    await expectAsync(service.importPending()).toBeRejected();
    expect(addedTasks()).toEqual([]);
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('is a no-op when the native bridge lacks the capture inbox', async () => {
    TestBed.resetTestingModule();
    setup(false);
    expect(await service.importPending()).toBe(0);
  });

  it('fails with log-safe reasons for unreadable or corrupt inboxes', async () => {
    loaded.next(true);
    pending = null;
    const unreadable = await service.importPending().catch((err: unknown) => err);
    expect(getCaptureImportErrorReason(unreadable)).toBe('Could not read capture inbox');
    pending = '["Buy milk"';
    const corrupt = await service.importPending().catch((err: unknown) => err);
    expect(getCaptureImportErrorReason(corrupt)).toBe('SyntaxError');
  });

  describe('quick add with picks', () => {
    const createdAt = new Date(2026, 0, 15, 10, 0).getTime();
    const picked = (title: string, picks: object, projectId?: string): string =>
      JSON.stringify([{ v: 1, id, title, createdAt, picks, projectId }]);
    const setProjects = (...projects: Partial<Project>[]): void => {
      store.overrideSelector(selectProjectFeatureState, {
        ids: projects.map((p) => p.id as string),
        entities: Object.fromEntries(projects.map((p) => [p.id, p as Project])),
      } as ReturnType<typeof selectProjectFeatureState>);
      store.refreshState();
    };
    const setTags = (...tags: Partial<Tag>[]): void => {
      store.overrideSelector(selectAllTags, tags as Tag[]);
      store.refreshState();
    };
    const dispatched = (): { type: string }[] =>
      (store.dispatch as jasmine.Spy).calls.allArgs().map((args) => args[0]);

    beforeEach(() => {
      loaded.next(true);
      setProjects({ id: 'p1', title: 'Work', isArchived: false });
      setTags({ id: 't1', title: 'home' });
    });

    it('dispatches one addTask with the typed and picked fields merged', async () => {
      pending = picked(
        'Call Anna 30m',
        { day: '2026-01-20', tagIds: ['t1'], priority: 2 },
        'p1',
      );

      expect(await service.importPending()).toBe(1);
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
      expect(acknowledge).toHaveBeenCalledOnceWith(id);
    });

    it('adds one repeat config to the task after addTask', async () => {
      pending = picked(
        'Water plants p1',
        { day: '2026-01-20', repeat: 'WEEKLY_CURRENT_WEEKDAY' },
        'p1',
      );

      expect(await service.importPending()).toBe(1);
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

    it('adds no repeat config without a repeat', async () => {
      pending = picked('Call Anna', { day: '2026-01-20' }, 'p1');

      await service.importPending();

      expect(dispatched().map((a) => a.type)).toEqual([TaskSharedActions.addTask.type]);
    });

    it('keeps No date and the default estimate for empty picks', async () => {
      pending = picked('Read', {});

      await service.importPending();
      const action = addedTasks()[0];
      expect(action.workContextId).toBe(INBOX_PROJECT.id);
      expect(action.task.dueDay).toBeUndefined();
      expect(action.task.timeEstimate).toBe(900_000);
    });

    // isIgnoreShortSyntax stops the effect that would plan it, so addTask must.
    it('plans a task whose typed deadline is today', async () => {
      shortSyntaxCfg = () => ({
        ...DEFAULT_GLOBAL_CONFIG.shortSyntax,
        isEnableDeadline: true,
      });
      pending = picked('File taxes !today', {});

      await service.importPending();
      const action = addedTasks()[0];
      expect(action.task.deadlineDay).toBe('2026-01-15');
      expect(action.autoPlanToday).toBe('2026-01-15');
      expect(action.autoPlanStartOfNextDayDiffMs).toBe(0);
    });

    it('does not plan a task whose deadline is later', async () => {
      shortSyntaxCfg = () => ({
        ...DEFAULT_GLOBAL_CONFIG.shortSyntax,
        isEnableDeadline: true,
      });
      pending = picked('File taxes !tomorrow', {});

      await service.importPending();
      const action = addedTasks()[0];
      expect(action.task.deadlineDay).toBe('2026-01-16');
      expect(action.autoPlanToday).toBeUndefined();
      expect(action.autoPlanStartOfNextDayDiffMs).toBeUndefined();
    });

    it('asks to create unknown typed tags after the task', async () => {
      pending = picked('Read #later', {});

      await service.importPending();
      expect(dispatched().map((a) => a.type)).toEqual([
        TaskSharedActions.addTask.type,
        addNewTagsFromShortSyntax.type,
      ]);
      expect(dispatched()[1]).toEqual(
        addNewTagsFromShortSyntax({ taskId: id, newTitles: ['later'] }),
      );
    });

    it('rechecks the ids against the store when creating the task', async () => {
      pending = picked('Read +Work', { tagIds: ['t1'] }, 'p1');
      syncWindow.next(true);

      const imported = service.importPending();
      // subscribed only once the captures were read and parsed
      while (!syncWindow.observed) {
        await new Promise((resolve) => setTimeout(resolve));
      }
      setProjects();
      setTags();
      syncWindow.next(false);
      await imported;

      const action = addedTasks()[0];
      expect(action.workContextId).toBe(INBOX_PROJECT.id);
      expect(action.task.projectId).toBe(INBOX_PROJECT.id);
      expect(action.task.tagIds).toEqual([]);
    });

    it('leaves the short syntax to the effect when parsing failed', async () => {
      shortSyntaxCfg = () => ({
        get isEnablePriority(): boolean {
          throw new TypeError('Secret title');
        },
      });
      pending = picked('Read +Work', { priority: 3 });

      expect(await service.importPending()).toBe(1);
      const action = addedTasks()[0];
      expect(action.isIgnoreShortSyntax).toBeFalse();
      expect(action.task.title).toBe('Read +Work');
      expect(action.task.priority).toBe(3);
    });
  });

  describe('shares', () => {
    const shareId = 'b7a1c2d3-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const share = (fields: Record<string, unknown>): Record<string, unknown> => ({
      v: 1,
      id: shareId,
      source: 'share',
      createdAt: 7,
      client: 'Android share',
      ...fields,
    });
    const reset = (list: Record<string, unknown>[]): void => {
      pending = '[]';
      shares = JSON.stringify(list);
      TestBed.resetTestingModule();
      setup();
      loaded.next(true);
    };
    const addedTask = (): ReturnType<typeof TaskSharedActions.addTask> =>
      (store.dispatch as jasmine.Spy).calls.mostRecent().args[0] as ReturnType<
        typeof TaskSharedActions.addTask
      >;

    it('adds a shared link as one literal Inbox task carrying its LINK attachment', async () => {
      reset([
        share({
          title: 'Read #later +work',
          notes: 'https://example.com/a',
          link: 'https://example.com/a',
        }),
      ]);
      expect(await service.importPending()).toBe(1);
      expect(store.dispatch).toHaveBeenCalledTimes(1);
      const action = addedTask();
      expect(action.type).toBe(TaskSharedActions.addTask.type);
      expect(action.isIgnoreShortSyntax).toBeTrue();
      expect(action.workContextId).toBe(INBOX_PROJECT.id);
      expect(action.task.id).toBe(shareId);
      expect(action.task.title).toBe('Read #later +work');
      expect(action.task.projectId).toBe(INBOX_PROJECT.id);
      expect(action.task.timeEstimate).toBe(900_000);
      // The URL only stood in notes for apps that predate `link`.
      expect(action.task.notes).toBe('');
      expect(action.task.attachments).toEqual([
        jasmine.objectContaining({
          type: 'LINK',
          path: 'https://example.com/a',
          title: 'Read #later +work',
          icon: 'link',
        }),
      ]);
      expect(acknowledge).toHaveBeenCalledOnceWith(shareId);
    });

    it('keeps shared text as notes, beyond the server limit', async () => {
      const text = 'x'.repeat(20_000);
      reset([share({ title: 'Note', notes: text })]);
      await service.importPending();
      expect(addedTask().task.notes).toBe(text);
      expect(addedTask().task.attachments).toEqual([]);
    });

    it('drops a link that is not http(s), keeping the text', async () => {
      reset([
        share({
          title: 'Bad',
          notes: 'javascript:alert(1)',
          link: 'javascript:alert(1)',
        }),
      ]);
      await service.importPending();
      expect(addedTask().task.attachments).toEqual([]);
      expect(addedTask().task.notes).toBe('javascript:alert(1)');
    });

    it('leaves an invalid share in the inbox', async () => {
      reset([share({ title: '   ' })]);
      expect(await service.importPending()).toBe(0);
      expect(store.dispatch).not.toHaveBeenCalled();
      expect(acknowledge).not.toHaveBeenCalled();
    });

    it('imports title captures and shares in one run', async () => {
      reset([share({ title: 'Shared', notes: 'Shared' })]);
      pending = entries({ id, title: 'Typed' });
      expect(await service.importPending()).toBe(2);
      expect(addedTasks().map((a) => [a.task.title, !!a.isIgnoreShortSyntax])).toEqual([
        ['Typed', false],
        ['Shared', true],
      ]);
      expect(acknowledge.calls.allArgs()).toEqual([[id], [shareId]]);
    });

    it('fails without acknowledging when the shares cannot be read', async () => {
      reset([]);
      shares = null;
      await expectAsync(service.importPending()).toBeRejected();
      expect(acknowledge).not.toHaveBeenCalled();
    });
  });

  describe('readPendingCaptureIds', () => {
    const inbox = (json: string | null): AndroidCaptureInbox => ({
      getPendingCaptures: () => json,
      acknowledgeCapture: () => true,
    });

    it('lists the ids the imported tasks will get', () => {
      expect(
        readPendingCaptureIds(
          inbox(entries({ id, title: 'Buy milk' }, { id: id2, title: 'Call Anna' })),
        ),
      ).toEqual(new Set([id, id2]));
    });

    it('leaves out entries the import skips', () => {
      expect(
        readPendingCaptureIds(inbox(JSON.stringify([{ v: 1, id, title: '  ' }]))),
      ).toEqual(new Set());
    });

    it('is null when the inbox cannot be read', () => {
      expect(readPendingCaptureIds(inbox(null))).toBeNull();
      expect(readPendingCaptureIds(inbox('["Buy milk"'))).toBeNull();
    });

    it('is empty without a native inbox', () => {
      expect(readPendingCaptureIds(null)).toEqual(new Set());
    });
  });

  it('keeps a capture listed for the widget done queue until its task is persisted', async () => {
    // The drain holds a widget tap on a capture while the inbox lists it
    // (getDeliverableDoneTargets), so the import must not acknowledge it early.
    let finish!: () => void;
    flush.flushPendingWrites.and.returnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    acknowledge.and.callFake((ackedId: string) => {
      pending = '[]';
      return ackedId === id;
    });
    loaded.next(true);
    const imported = service.importPending();
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
    expect(addedTasks().map((a) => a.task.id)).toEqual([id]);
    expect(readPendingCaptureIds(TestBed.inject(ANDROID_CAPTURE_INBOX))).toEqual(
      new Set([id]),
    );
    finish();
    await imported;
    expect(readPendingCaptureIds(TestBed.inject(ANDROID_CAPTURE_INBOX))).toEqual(
      new Set(),
    );
  });
});
