import { DroidLog } from '../../core/log';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DEFAULT_DATE_INPUT_LOCALE } from '../../core/date-time-format/date-input-locale';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { DEFAULT_PROJECT, INBOX_PROJECT } from '../project/project.const';
import { Project } from '../project/project.model';
import { DEFAULT_TAG, TODAY_TAG } from '../tag/tag.const';
import { Tag } from '../tag/tag.model';
import { ShortSyntaxConfig } from '../config/global-config.model';
import { TaskReminderOptionId } from '../tasks/task.model';
import {
  buildQuickAddTask,
  parseQuickAddPicks,
  parseQuickAddTitle,
  QuickAddPicks,
} from './quick-add-capture';

const VALID: QuickAddPicks = {
  day: '2026-01-20',
  time: '15:00',
  remindOption: TaskReminderOptionId.m10,
  repeat: 'DAILY',
  tagIds: ['t1', 't2'],
  priority: 3,
};

const without = (...fields: (keyof QuickAddPicks)[]): QuickAddPicks =>
  Object.fromEntries(
    Object.entries(VALID).filter(([key]) => !fields.includes(key as keyof QuickAddPicks)),
  );

describe('parseQuickAddPicks', () => {
  let warnSpy: jasmine.Spy;

  beforeEach(() => {
    warnSpy = spyOn(DroidLog, 'warn');
  });

  it('should keep every valid field', () => {
    expect(parseQuickAddPicks({ ...VALID })).toEqual(VALID);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('should return no picks for an empty object', () => {
    expect(parseQuickAddPicks({})).toEqual({});
  });

  [undefined, null, 'x', 5, [1]].forEach((raw) => {
    it(`should return no picks for ${JSON.stringify(raw)}`, () => {
      expect(parseQuickAddPicks(raw)).toEqual({});
    });
  });

  const INVALID: [keyof QuickAddPicks, unknown[]][] = [
    ['time', ['24:00', '9:00', '12:60', 'noon', 900]],
    ['remindOption', ['m7', '', 'toString', 1]],
    ['repeat', ['CUSTOM', 'HOURLY', 'toString', 1]],
    ['tagIds', ['t1', {}, 1]],
    ['priority', [0, 4, '3', 1.5]],
  ];
  INVALID.forEach(([field, values]) => {
    values.forEach((value) => {
      it(`should drop only ${String(field)} when it is ${JSON.stringify(value)}`, () => {
        expect(parseQuickAddPicks({ ...VALID, [field]: value })).toEqual(without(field));
        expect(warnSpy).toHaveBeenCalledOnceWith(jasmine.any(String), { pick: field });
      });
    });
  });

  ['2026-02-30', '2026-1-05', 'tomorrow', 20260120].forEach((day) => {
    it(`should drop the time along with the invalid day ${day}`, () => {
      expect(parseQuickAddPicks({ ...VALID, day })).toEqual(without('day', 'time'));
    });
  });

  it('should drop a time that has no day', () => {
    expect(parseQuickAddPicks(without('day'))).toEqual(without('day', 'time'));
  });

  it('should keep only the strings of tagIds', () => {
    expect(parseQuickAddPicks({ tagIds: ['a', 1, null, 'b'] })).toEqual({
      tagIds: ['a', 'b'],
    });
  });
});

describe('parseQuickAddTitle', () => {
  const CFG = DEFAULT_GLOBAL_CONFIG.shortSyntax;
  // a Thursday, long past, so a parse against the real clock would differ
  const CREATED_AT = new Date(2026, 0, 15, 10, 0).getTime();
  const parse = (
    title: string,
    cfg: ShortSyntaxConfig = CFG,
  ): ReturnType<typeof parseQuickAddTitle> =>
    parseQuickAddTitle(title, CREATED_AT, cfg, [], [], DEFAULT_DATE_INPUT_LOCALE);

  it('should resolve relative dates against createdAt', async () => {
    const result = await parse('Call Anna @tomorrow');

    expect(result?.taskChanges.title).toBe('Call Anna');
    expect(getDbDateStr(result!.taskChanges.dueWithTime!)).toBe('2026-01-16');
  });

  it('should parse a typed repeat preset', async () => {
    const result = await parse('Water plants @every friday');

    expect(result?.taskChanges.title).toBe('Water plants');
    expect(result?.repeat).toEqual(jasmine.objectContaining({ type: 'PRESET' }));
  });

  it('should parse a typed repeat interval', async () => {
    const result = await parse('Water plants @every 3 days');

    expect(result?.taskChanges.title).toBe('Water plants');
    expect(result?.repeat).toEqual(
      jasmine.objectContaining({
        type: 'INTERVAL',
        repeatCycle: 'DAILY',
        repeatEvery: 3,
      }),
    );
  });

  it('should return an empty result when there is nothing to parse', async () => {
    const result = await parse('Just a title');

    expect(result).toEqual({
      taskChanges: {},
      newTagTitles: [],
      remindAt: null,
      projectId: undefined,
      attachments: [],
      repeat: null,
      parsedRanges: [],
    });
  });

  it('should return undefined and log no user content when parsing throws', async () => {
    const warnSpy = spyOn(DroidLog, 'warn');
    const throwingCfg = {
      get isEnablePriority(): boolean {
        throw new TypeError('Secret title');
      },
    } as unknown as ShortSyntaxConfig;

    expect(await parse('Secret title', throwingCfg)).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledOnceWith(jasmine.any(String), {
      reason: 'TypeError',
    });
  });
});

describe('buildQuickAddTask', () => {
  const HOUR = 60 * 60 * 1000;
  const MIN = 60 * 1000;
  // Thursday 10:00
  const CREATED_AT = new Date(2026, 0, 15, 10, 0).getTime();
  const at = (day: number, h: number, m = 0): number =>
    new Date(2026, 0, day, h, m).getTime();

  const project = (id: string, title: string, isArchived = false): Project => ({
    ...DEFAULT_PROJECT,
    id,
    title,
    isArchived,
  });
  const tag = (id: string, title: string): Tag => ({ ...DEFAULT_TAG, id, title });
  const PROJECTS = [
    project(INBOX_PROJECT.id, 'Inbox'),
    project('work', 'Work'),
    project('home', 'Home'),
    project('old', 'Old', true),
  ];
  const TAGS = [TODAY_TAG, tag('t1', 'errand'), tag('t2', 'phone')];

  const build = async (
    title: string,
    picks: QuickAddPicks = {},
    {
      createdAt = CREATED_AT,
      offset = 0,
      defaultRemindOption = TaskReminderOptionId.AtStart,
      defaultEstimate = 0,
      cfg = DEFAULT_GLOBAL_CONFIG.shortSyntax,
      projectId = undefined as string | undefined,
      defaultProjectId = undefined as string | undefined,
    } = {},
  ): Promise<ReturnType<typeof buildQuickAddTask>> => {
    const parsed = await parseQuickAddTitle(
      title,
      createdAt,
      cfg,
      TAGS,
      PROJECTS,
      DEFAULT_DATE_INPUT_LOCALE,
    );
    return buildQuickAddTask(
      { title, createdAt, projectId, picks, parsed },
      {
        reminderCfg: {
          ...DEFAULT_GLOBAL_CONFIG.reminder,
          defaultTaskRemindOption: defaultRemindOption,
        },
        defaultEstimate,
        startOfNextDayDiffMs: offset,
        projects: PROJECTS,
        tags: TAGS,
        defaultProjectId,
      },
    );
  };

  // both are off by default
  const ALL_SYNTAX: ShortSyntaxConfig = {
    ...DEFAULT_GLOBAL_CONFIG.shortSyntax,
    isEnableDeadline: true,
    urlBehavior: 'extract',
  };

  const PICKED: QuickAddPicks = { day: '2026-01-20', time: '15:00' };

  it('should use the picked day and time', async () => {
    const { task, isIgnoreShortSyntax } = await build('Call Anna', PICKED);

    expect(task.title).toBe('Call Anna');
    expect(task.dueWithTime).toBe(at(20, 15));
    expect(task.hasPlannedTime).toBeTrue();
    expect('dueDay' in task && task.dueDay === undefined).toBeTrue();
    expect(isIgnoreShortSyntax).toBeTrue();
  });

  it('should use a picked day without a time, with no reminder', async () => {
    const { task } = await build('Call Anna', { day: '2026-01-20' });

    expect(task.dueDay).toBe('2026-01-20');
    expect(task.dueWithTime).toBeUndefined();
    expect(task.remindAt).toBeUndefined();
  });

  it('should set dueDay to undefined for No date', async () => {
    const { task } = await build('Call Anna');

    expect('dueDay' in task && task.dueDay === undefined).toBeTrue();
    expect(task.dueWithTime).toBeUndefined();
    expect(task.remindAt).toBeUndefined();
  });

  it('should let a typed day win over the picked day and time', async () => {
    const { task } = await build('Call Anna @tomorrow', PICKED);

    expect(task.title).toBe('Call Anna');
    expect(task.dueDay).toBe('2026-01-16');
    expect(task.dueWithTime).toBeUndefined();
  });

  it('should let a typed day and time win over the picks', async () => {
    const { task } = await build('Call Anna @tomorrow 9:30', PICKED);

    expect(task.dueWithTime).toBe(at(16, 9, 30));
    expect(task.hasPlannedTime).toBeTrue();
  });

  it('should keep a picked future day for a typed bare time', async () => {
    const { task } = await build('Call Anna @17:00', PICKED);

    expect(task.dueWithTime).toBe(at(20, 17));
  });

  ['2026-01-15', '2026-01-14'].forEach((day) => {
    it(`should take the next such time for a typed bare time with ${day} picked`, async () => {
      const { task } = await build('Call Anna @9:00', { day });

      expect(task.dueWithTime).toBe(at(16, 9));
    });
  });

  it('should keep the picked day when imported after that day has come', async () => {
    // "future" is judged when typed, so the import time cannot move the task
    const { task } = await build('Call Anna @17:00', { day: '2026-01-16' });

    expect(task.dueWithTime).toBe(at(16, 17));
  });

  it('should place a picked time before the day start on the next date', async () => {
    const { task } = await build(
      'Call Anna',
      { day: '2026-01-20', time: '01:00' },
      { offset: 4 * HOUR },
    );

    expect(task.dueWithTime).toBe(at(21, 1));
  });

  it('should keep a typed late night time on its logical day', async () => {
    const { task } = await build(
      'Call Anna @2am',
      {},
      { createdAt: at(15, 22), offset: 4 * HOUR },
    );

    expect(task.dueWithTime).toBe(at(16, 2));
  });

  it('should treat a typed midnight as a day without a time', () => {
    const { task } = buildQuickAddTask(
      {
        title: 'Call Anna',
        createdAt: CREATED_AT,
        picks: PICKED,
        parsed: {
          taskChanges: { dueWithTime: at(16, 0), isDueTimeOnly: true },
          newTagTitles: [],
          remindAt: null,
          projectId: undefined,
          attachments: [],
          repeat: null,
          parsedRanges: [],
        },
      },
      {
        reminderCfg: DEFAULT_GLOBAL_CONFIG.reminder,
        defaultEstimate: 0,
        startOfNextDayDiffMs: 0,
        projects: PROJECTS,
        tags: TAGS,
      },
    );

    expect(task.dueDay).toBe('2026-01-20');
    expect(task.dueWithTime).toBeUndefined();
  });

  it('should apply the default reminder', async () => {
    const { task } = await build('Call Anna', PICKED, {
      defaultRemindOption: TaskReminderOptionId.m30,
    });

    expect(task.remindAt).toBe(at(20, 14, 30));
  });

  it('should prefer the picked reminder over the default', async () => {
    const { task } = await build(
      'Call Anna',
      { ...PICKED, remindOption: TaskReminderOptionId.m10 },
      { defaultRemindOption: TaskReminderOptionId.m30 },
    );

    expect(task.remindAt).toBe(at(20, 14, 50));
  });

  it('should apply the picked reminder to a typed time', async () => {
    const { task } = await build('Call Anna @tomorrow 9:30', {
      ...PICKED,
      remindOption: TaskReminderOptionId.m10,
    });

    expect(task.remindAt).toBe(at(16, 9, 20));
  });

  it('should set no reminder for Never', async () => {
    const { task } = await build('Call Anna', {
      ...PICKED,
      remindOption: TaskReminderOptionId.DoNotRemind,
    });

    expect(task.remindAt).toBeUndefined();
  });

  it('should take created from the capture', async () => {
    const { task } = await build('Call Anna');

    expect(task.created).toBe(CREATED_AT);
  });

  it('should pass a typed estimate and time spent through', async () => {
    const { task } = await build('Call Anna 10m/1h', {}, { defaultEstimate: 5 * MIN });

    expect(task.timeEstimate).toBe(HOUR);
    // on the day it was typed, not the day of the import
    expect(task.timeSpentOnDay).toEqual({ ['2026-01-15']: 10 * MIN });
    expect(task.timeSpent).toBe(10 * MIN);
  });

  it('should use the default estimate when none is typed', async () => {
    const { task } = await build('Call Anna', {}, { defaultEstimate: 5 * MIN });

    expect(task.timeEstimate).toBe(5 * MIN);
  });

  it('should pass a typed deadline day through', async () => {
    const { task } = await build('Call Anna !tomorrow', {}, { cfg: ALL_SYNTAX });

    expect(task.deadlineDay).toBe('2026-01-16');
    expect(task.deadlineWithTime).toBeUndefined();
    // a deadline is not a due date
    expect('dueDay' in task && task.dueDay === undefined).toBeTrue();
  });

  it('should pass a typed deadline time through', async () => {
    const { task } = await build('Call Anna !tomorrow 9:30', {}, { cfg: ALL_SYNTAX });

    expect(task.deadlineWithTime).toBe(at(16, 9, 30));
    expect(task.deadlineDay).toBeUndefined();
  });

  it('should pass a typed URL through as an attachment', async () => {
    const { task } = await build('Read https://example.com/a', {}, { cfg: ALL_SYNTAX });

    expect(task.attachments?.map((a) => a.path)).toEqual(['https://example.com/a']);
  });

  it('should apply the picks to the raw title when parsing failed', () => {
    const title = 'Call Anna @tomorrow';
    const { task, isIgnoreShortSyntax } = buildQuickAddTask(
      { title, createdAt: CREATED_AT, picks: PICKED },
      {
        reminderCfg: DEFAULT_GLOBAL_CONFIG.reminder,
        defaultEstimate: 0,
        startOfNextDayDiffMs: 0,
        projects: PROJECTS,
        tags: TAGS,
      },
    );

    expect(task.title).toBe(title);
    expect(task.dueWithTime).toBe(at(20, 15));
    expect(task.remindAt).toBe(at(20, 15));
    expect(isIgnoreShortSyntax).toBeFalse();
  });

  describe('project', () => {
    it('should use the capture project', async () => {
      const { task } = await build('Call Anna', {}, { projectId: 'home' });

      expect(task.projectId).toBe('home');
    });

    it('should let a typed project win over the capture project', async () => {
      const { task } = await build('Call Anna +Work', {}, { projectId: 'home' });

      expect(task.title).toBe('Call Anna');
      expect(task.projectId).toBe('work');
    });

    ['gone', 'old', undefined].forEach((projectId) => {
      it(`should use the default project for capture project ${projectId}`, async () => {
        const { task } = await build('Call Anna', PICKED, {
          projectId,
          defaultProjectId: 'work',
        });

        expect(task.projectId).toBe('work');
        // the picked day is kept
        expect(task.dueWithTime).toBe(at(20, 15));
      });
    });

    [undefined, 'gone', 'old'].forEach((defaultProjectId) => {
      it(`should fall back to the Inbox for default project ${defaultProjectId}`, async () => {
        const { task } = await build('Call Anna', {}, { defaultProjectId });

        expect(task.projectId).toBe(INBOX_PROJECT.id);
      });
    });

    it('should drop a typed project that is gone since the parse', () => {
      const { task } = buildQuickAddTask(
        {
          title: 'Call Anna +Gone',
          createdAt: CREATED_AT,
          projectId: 'home',
          parsed: {
            taskChanges: { title: 'Call Anna' },
            newTagTitles: [],
            remindAt: null,
            projectId: 'gone',
            attachments: [],
            repeat: null,
            parsedRanges: [],
          },
        },
        {
          reminderCfg: DEFAULT_GLOBAL_CONFIG.reminder,
          defaultEstimate: 0,
          startOfNextDayDiffMs: 0,
          projects: PROJECTS,
          tags: TAGS,
        },
      );

      expect(task.projectId).toBe('home');
    });
  });

  describe('tags', () => {
    it('should combine picked and typed tags, each once', async () => {
      const { task, newTagTitles } = await build('Call Anna #phone #errand', {
        tagIds: ['t1', 't1'],
      });

      expect(task.title).toBe('Call Anna');
      expect(task.tagIds).toEqual(['t1', 't2']);
      expect(newTagTitles).toEqual([]);
    });

    it('should drop gone tags and never add TODAY', async () => {
      const { task } = await build('Call Anna #today', {
        tagIds: ['gone', TODAY_TAG.id, 't2'],
      });

      expect(task.tagIds).toEqual(['t2']);
    });

    it('should have no tags when none is picked or typed', async () => {
      const { task } = await build('Call Anna');

      expect(task.tagIds).toEqual([]);
    });

    it('should return only the unknown typed tags as new', async () => {
      const { task, newTagTitles } = await build('Call Anna #errand #urgent');

      expect(task.tagIds).toEqual(['t1']);
      expect(newTagTitles).toEqual(['urgent']);
    });

    it('should use a tag created since the parse instead of adding it again', () => {
      const { task, newTagTitles } = buildQuickAddTask(
        {
          title: 'Call Anna #Errand',
          createdAt: CREATED_AT,
          parsed: {
            taskChanges: { title: 'Call Anna' },
            newTagTitles: ['Errand'],
            remindAt: null,
            projectId: undefined,
            attachments: [],
            repeat: null,
            parsedRanges: [],
          },
        },
        {
          reminderCfg: DEFAULT_GLOBAL_CONFIG.reminder,
          defaultEstimate: 0,
          startOfNextDayDiffMs: 0,
          projects: PROJECTS,
          tags: TAGS,
        },
      );

      expect(task.tagIds).toEqual(['t1']);
      expect(newTagTitles).toEqual([]);
    });
  });

  describe('priority', () => {
    it('should use the picked priority', async () => {
      const { task } = await build('Call Anna', { priority: 1 });

      expect(task.priority).toBe(1);
    });

    it('should let a typed priority win over the picked one', async () => {
      const { task } = await build('Call Anna p1', { priority: 1 });

      expect(task.title).toBe('Call Anna');
      expect(task.priority).toBe(3);
    });

    it('should leave priority out when none is typed or picked', async () => {
      const { task } = await build('Call Anna');

      expect('priority' in task).toBeFalse();
    });
  });
});
