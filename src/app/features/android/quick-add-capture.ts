import { DroidLog } from '../../core/log';
import { DateInputLocale } from '../../core/date-time-format/date-input-locale';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { getDbDateStr, isValidDBDateStr } from '../../util/get-db-date-str';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { ReminderConfig, ShortSyntaxConfig } from '../config/global-config.model';
import { INBOX_PROJECT } from '../project/project.const';
import { Project } from '../project/project.model';
import { TODAY_TAG } from '../tag/tag.const';
import { Tag } from '../tag/tag.model';
import {
  getLogicalDayForClockTime,
  getLogicalDayOfTimestamp,
  getRepeatDueWithTime,
} from '../task-repeat-cfg/store/get-repeat-due-with-time.util';
import { toPersistableRemindOption } from '../planner/dialog-schedule-task/task-reminder-options.const';
import { getDefaultSkipOverdue } from '../task-repeat-cfg/dialog-edit-task-repeat-cfg/get-default-skip-overdue';
import { getIntervalRepeatUpdates } from '../task-repeat-cfg/dialog-edit-task-repeat-cfg/get-interval-repeat-updates';
import { getQuickSettingUpdates } from '../task-repeat-cfg/dialog-edit-task-repeat-cfg/get-quick-setting-updates';
import {
  DEFAULT_TASK_REPEAT_CFG,
  RepeatQuickSetting,
  TaskRepeatCfgCopy,
} from '../task-repeat-cfg/task-repeat-cfg.model';
import { rollWeekendDateForRepeat } from '../tasks/add-task-bar/roll-weekend-date-for-repeat';
import { shortSyntax, ShortSyntaxRepeat } from '../tasks/short-syntax';
import { Task, TaskPriority, TaskReminderOptionId } from '../tasks/task.model';
import { getRemindAtForPickedTime } from '../tasks/util/remind-option-to-milliseconds';

type QuickAddRepeat = Exclude<RepeatQuickSetting, 'CUSTOM'>;

/** What the widget's quick add sheet picked (see QuickAddPicks.kt). */
export interface QuickAddPicks {
  /** 'YYYY-MM-DD' logical day; absent = No date */
  day?: string;
  /** 'HH:MM' clock time on that logical day */
  time?: string;
  remindOption?: TaskReminderOptionId;
  repeat?: QuickAddRepeat;
  tagIds?: string[];
  priority?: TaskPriority;
}

export type ParsedTitle = NonNullable<Awaited<ReturnType<typeof shortSyntax>>>;

// a record, so that a preset added upstream fails to compile here
const REPEAT_PRESETS: Record<QuickAddRepeat, true> = {
  DAILY: true,
  WEEKLY_CURRENT_WEEKDAY: true,
  MONTHLY_CURRENT_DATE: true,
  MONTHLY_FIRST_DAY: true,
  MONTHLY_LAST_DAY: true,
  MONTHLY_NTH_WEEKDAY: true,
  MONDAY_TO_FRIDAY: true,
  YEARLY_CURRENT_DATE: true,
};
const TIME_REG_EX = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Reads the capture's `picks`, dropping each invalid field on its own. */
export const parseQuickAddPicks = (raw: unknown): QuickAddPicks => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const input = raw as Record<string, unknown>;
  const picks: QuickAddPicks = {};
  const read = <K extends keyof QuickAddPicks>(
    field: K,
    isValid: (value: unknown) => boolean,
  ): void => {
    const value = input[field];
    if (value === undefined) {
      return;
    }
    if (isValid(value)) {
      picks[field] = value as QuickAddPicks[K];
    } else {
      // the field name only: values can be user content
      DroidLog.warn('Quick add: dropped an invalid pick', { pick: String(field) });
    }
  };

  read('day', (v) => typeof v === 'string' && isValidDBDateStr(v));
  // a time means nothing without its day
  if (picks.day) {
    read('time', (v) => typeof v === 'string' && TIME_REG_EX.test(v));
  }
  read('remindOption', (v) =>
    (Object.values(TaskReminderOptionId) as unknown[]).includes(v),
  );
  read(
    'repeat',
    (v) =>
      typeof v === 'string' && Object.prototype.hasOwnProperty.call(REPEAT_PRESETS, v),
  );
  read('priority', (v) => v === 1 || v === 2 || v === 3);
  read('tagIds', Array.isArray);
  if (picks.tagIds) {
    picks.tagIds = picks.tagIds.filter((id) => typeof id === 'string');
  }
  return picks;
};

/**
 * Parses a quick add's title as the add bar does, with relative dates resolved
 * against the time the task was typed and typed time spent booked on the app's
 * day then. Undefined only if parsing failed.
 */
export const parseQuickAddTitle = async (
  title: string,
  createdAt: number,
  cfg: ShortSyntaxConfig,
  tags: Tag[],
  projects: Project[],
  dateLocale: DateInputLocale,
  startOfNextDayDiffMs: number,
): Promise<ParsedTitle | undefined> => {
  try {
    const result = await shortSyntax(
      { title, tagIds: [] },
      cfg,
      tags,
      projects,
      new Date(createdAt),
      'replace',
      true,
      dateLocale,
      getLogicalDayOfTimestamp(createdAt, startOfNextDayDiffMs),
    );
    // shortSyntax returns nothing for a title without syntax
    return (
      result ?? {
        taskChanges: {},
        newTagTitles: [],
        remindAt: null,
        projectId: undefined,
        attachments: [],
        repeat: null,
        parsedRanges: [],
      }
    );
  } catch (e) {
    // the error's name only: its message can quote the title
    DroidLog.warn('Quick add: could not parse the title', {
      reason: e instanceof Error ? e.name : typeof e,
    });
    return undefined;
  }
};

export interface QuickAddCapture {
  title: string;
  createdAt: number;
  /** The widget's project, or the one picked in the sheet. */
  projectId?: string | null;
  picks?: unknown;
  /** From parseQuickAddTitle; absent if parsing failed. */
  parsed?: ParsedTitle;
  /** When the widget rang the reminder before the import (epoch ms); absent if it did not arm one. */
  earlyReminderAt?: number;
}

/**
 * Whether the reminder the widget rang early stays armed at import: the task's own
 * reminder is the same, still future time and nothing repeats. Any other case
 * cancels the early ring, and the task's reminder comes from the app as usual.
 */
export const keepsEarlyReminder = (
  earlyReminderAt: number,
  task: { remindAt?: number },
  hasRepeat: boolean,
  nowMs: number,
): boolean => !hasRepeat && task.remindAt === earlyReminderAt && earlyReminderAt > nowMs;

export interface QuickAddContext {
  reminderCfg: ReminderConfig;
  defaultEstimate: number;
  startOfNextDayDiffMs: number;
  projects: Project[];
  tags: Tag[];
  /** tasks.defaultProjectId */
  defaultProjectId?: string | null | false;
}

interface Schedule {
  day?: string;
  time?: string;
}

/**
 * The typed date and time, converted to a logical day as the add bar does
 * (AddTaskBarParserService). Undefined if neither was typed.
 */
const typedSchedule = (
  { parsed, createdAt }: QuickAddCapture,
  pickedDay: string | undefined,
  offsetMs: number,
): Schedule | undefined => {
  const changes = parsed?.taskChanges;
  if (!changes?.dueWithTime) {
    return undefined;
  }
  const due = new Date(changes.dueWithTime);
  // A bare time belongs to a picked day that was still ahead when typed. Judged
  // then, not at import, which would move the task once that day has come.
  const isForPickedDay =
    !!changes.isDueTimeOnly &&
    !!pickedDay &&
    pickedDay > getLogicalDayOfTimestamp(createdAt, offsetMs);
  const day = isForPickedDay ? pickedDay : getDbDateStr(due);
  const time =
    changes.dueTimeStr ??
    `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`;
  if (changes.hasPlannedTime === false) {
    return { day };
  }
  return {
    day: isForPickedDay ? day : getLogicalDayForClockTime(time, due, offsetMs),
    time,
  };
};

const scheduleFields = (
  { day, time }: Schedule,
  remindOption: TaskReminderOptionId,
  offsetMs: number,
  isRepeating: boolean,
  createdAt: number,
): Partial<Task> => {
  if (!day || !time) {
    // an own key even for No date, so that no Today context fills it in
    return { dueDay: day };
  }
  const dueWithTime = getRepeatDueWithTime(time, dateStrToUtcDate(day), offsetMs);
  // a repeating task is scheduled, with its reminder, by the repeat effect. Judged
  // when captured: a time that passed before the import still reminds, late.
  const remindAt = isRepeating
    ? undefined
    : getRemindAtForPickedTime(dueWithTime, remindOption, createdAt);
  return {
    dueDay: undefined,
    dueWithTime,
    hasPlannedTime: true,
    ...(remindAt === undefined ? {} : { remindAt }),
  };
};

/**
 * The repeat config as the add bar's submit builds it (add-task-bar.component,
 * addTask). Its first occurrence is the task's day.
 */
const buildRepeatCfg = (
  repeat: ShortSyntaxRepeat,
  startDay: string,
  time: string | undefined,
  remindOption: TaskReminderOptionId,
  task: Partial<Task>,
  timeEstimate: number | undefined,
): Omit<TaskRepeatCfgCopy, 'id'> => {
  const referenceDate = dateStrToUtcDate(startDay);
  const repeatUpdates =
    repeat.type === 'INTERVAL'
      ? getIntervalRepeatUpdates(repeat.repeatCycle, repeat.repeatEvery, referenceDate)
      : {
          quickSetting: repeat.quickSetting,
          ...getQuickSettingUpdates(repeat.quickSetting, referenceDate),
        };
  const cfg = {
    ...DEFAULT_TASK_REPEAT_CFG,
    startDate: startDay,
    ...repeatUpdates,
    title: task.title ?? null,
    notes: task.notes,
    // later instances take their priority from the config
    priority: task.priority,
    tagIds: task.tagIds ?? [],
    defaultEstimate: timeEstimate || 0,
    startTime: time,
    // a repeat config holds at most a 1h lead (#11816)
    remindAt: time ? toPersistableRemindOption(remindOption) : undefined,
  };
  return { ...cfg, skipOverdue: getDefaultSkipOverdue(cfg) };
};

/**
 * Time spent and deadline, as the add bar's submit sets them. Time spent belongs
 * to the app's day when the title was typed, not the day of the import.
 */
const typedExtras = (
  { parsed, createdAt }: QuickAddCapture,
  offsetMs: number,
): Partial<Task> => {
  const { timeSpentOnDay, deadlineDay, deadlineWithTime, hasDeadlineTime } =
    parsed?.taskChanges ?? {};
  const spent = Object.values(timeSpentOnDay ?? {}).reduce((sum, ms) => sum + ms, 0);
  return {
    ...(spent
      ? {
          timeSpentOnDay: { [getLogicalDayOfTimestamp(createdAt, offsetMs)]: spent },
          timeSpent: spent,
        }
      : {}),
    ...(deadlineWithTime
      ? hasDeadlineTime === false
        ? { deadlineDay: getDbDateStr(deadlineWithTime) }
        : { deadlineWithTime }
      : deadlineDay
        ? { deadlineDay }
        : {}),
  };
};

/** The typed project, else the capture's, else the default; gone ones skipped. */
const resolveProjectId = (
  { parsed, projectId }: QuickAddCapture,
  { projects, defaultProjectId }: QuickAddContext,
): string =>
  [parsed?.projectId, projectId, defaultProjectId].find(
    (id): id is string => !!id && projects.some((p) => p.id === id && !p.isArchived),
  ) ?? INBOX_PROJECT.id;

/**
 * Picked and typed tags that exist, plus the typed titles still to be created.
 * TODAY is virtual and never a task's tag.
 */
const resolveTags = (
  parsed: ParsedTitle | undefined,
  pickedTagIds: string[],
  tags: Tag[],
): { tagIds: string[]; newTagTitles: string[] } => {
  const newTagTitles: string[] = [];
  const ids = [...pickedTagIds, ...(parsed?.taskChanges.tagIds ?? [])];
  // a title unknown at parse time may have been created since
  (parsed?.newTagTitles ?? []).forEach((title) => {
    const tag = tags.find((t) => t.title.toLowerCase() === title.toLowerCase());
    if (tag) {
      ids.push(tag.id);
    } else {
      newTagTitles.push(title);
    }
  });
  const tagIds = [...new Set(ids)].filter(
    (id) => id !== TODAY_TAG.id && tags.some((t) => t.id === id),
  );
  return { tagIds, newTagTitles };
};

/**
 * Builds a quick add's task as the add bar's submit would. Typed syntax wins
 * over the picks. `isIgnoreShortSyntax` is false if the title was not parsed,
 * so that the short syntax effect still gets to parse it.
 */
export const buildQuickAddTask = (
  capture: QuickAddCapture,
  ctx: QuickAddContext,
): {
  task: Partial<Task>;
  repeatCfg?: Omit<TaskRepeatCfgCopy, 'id'>;
  newTagTitles: string[];
  isIgnoreShortSyntax: boolean;
} => {
  const { parsed } = capture;
  const picks = parseQuickAddPicks(capture.picks);
  const offsetMs = ctx.startOfNextDayDiffMs;
  const remindOption =
    picks.remindOption ??
    ctx.reminderCfg.defaultTaskRemindOption ??
    DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!;
  const { tagIds, newTagTitles } = resolveTags(parsed, picks.tagIds ?? [], ctx.tags);
  const priority = parsed?.taskChanges.priority ?? picks.priority;

  // a typed repeat wins over the picked preset
  const repeat: ShortSyntaxRepeat | null =
    parsed?.repeat ??
    (picks.repeat ? { type: 'PRESET', quickSetting: picks.repeat } : null);
  const schedule = typedSchedule(capture, picks.day, offsetMs) ?? picks;
  // a repeat always has a day: with none, the day the title was typed, as the
  // add bar puts such a task on Today
  const day =
    schedule.day ??
    (repeat ? getLogicalDayOfTimestamp(capture.createdAt, offsetMs) : undefined);
  // the day the recurrence really starts on, for the task and its config
  const startDay = day && rollWeekendDateForRepeat(day, repeat);
  const time = schedule.day ? schedule.time : undefined;

  const task: Partial<Task> = {
    title: parsed?.taskChanges.title || capture.title,
    created: capture.createdAt,
    timeEstimate: parsed?.taskChanges.timeEstimate || ctx.defaultEstimate,
    attachments: parsed?.attachments ?? [],
    ...scheduleFields(
      { day: startDay, time },
      remindOption,
      offsetMs,
      !!repeat,
      capture.createdAt,
    ),
    ...typedExtras(capture, offsetMs),
    projectId: resolveProjectId(capture, ctx),
    tagIds,
    ...(priority ? { priority } : {}),
  };

  return {
    task,
    ...(repeat && startDay
      ? {
          repeatCfg: buildRepeatCfg(
            repeat,
            startDay,
            time,
            remindOption,
            task,
            parsed?.taskChanges.timeEstimate,
          ),
        }
      : {}),
    newTagTitles,
    isIgnoreShortSyntax: !!parsed,
  };
};
