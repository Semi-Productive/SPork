import { DroidLog } from '../../core/log';
import { DateInputLocale } from '../../core/date-time-format/date-input-locale';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { getDbDateStr, isValidDBDateStr } from '../../util/get-db-date-str';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { ReminderConfig, ShortSyntaxConfig } from '../config/global-config.model';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import {
  getLogicalDayForClockTime,
  getLogicalDayOfTimestamp,
  getRepeatDueWithTime,
} from '../task-repeat-cfg/store/get-repeat-due-with-time.util';
import { RepeatQuickSetting } from '../task-repeat-cfg/task-repeat-cfg.model';
import { shortSyntax } from '../tasks/short-syntax';
import { Task, TaskPriority, TaskReminderOptionId } from '../tasks/task.model';
import { remindOptionToMilliseconds } from '../tasks/util/remind-option-to-milliseconds';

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
 * against the time the task was typed. Undefined only if parsing failed.
 */
export const parseQuickAddTitle = async (
  title: string,
  createdAt: number,
  cfg: ShortSyntaxConfig,
  tags: Tag[],
  projects: Project[],
  dateLocale: DateInputLocale,
): Promise<ParsedTitle | undefined> => {
  try {
    const result = await shortSyntax(
      { title, tagIds: [] },
      cfg,
      tags,
      projects,
      new Date(createdAt),
      'replace',
      false,
      dateLocale,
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
  picks?: unknown;
  /** From parseQuickAddTitle; absent if parsing failed. */
  parsed?: ParsedTitle;
}

export interface QuickAddContext {
  reminderCfg: ReminderConfig;
  defaultEstimate: number;
  startOfNextDayDiffMs: number;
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
  // as in the add bar, midnight means no time
  if (changes.hasPlannedTime === false || time === '00:00') {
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
): Partial<Task> => {
  if (!day || !time) {
    // an own key even for No date, so that no Today context fills it in
    return { dueDay: day };
  }
  const dueWithTime = getRepeatDueWithTime(time, dateStrToUtcDate(day), offsetMs);
  const remindAt = remindOptionToMilliseconds(dueWithTime, remindOption);
  return {
    dueDay: undefined,
    dueWithTime,
    hasPlannedTime: true,
    ...(remindAt === undefined ? {} : { remindAt }),
  };
};

/**
 * Time spent and deadline, as the add bar's submit sets them. The parser keys
 * time spent by the current day; it belongs to the day the title was typed.
 */
const typedExtras = ({ parsed, createdAt }: QuickAddCapture): Partial<Task> => {
  const { timeSpentOnDay, deadlineDay, deadlineWithTime, hasDeadlineTime } =
    parsed?.taskChanges ?? {};
  const spent = Object.values(timeSpentOnDay ?? {}).reduce((sum, ms) => sum + ms, 0);
  return {
    ...(spent
      ? { timeSpentOnDay: { [getDbDateStr(createdAt)]: spent }, timeSpent: spent }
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

/**
 * Builds a quick add's task as the add bar's submit would. Typed syntax wins
 * over the picks. `isIgnoreShortSyntax` is false if the title was not parsed,
 * so that the short syntax effect still gets to parse it.
 */
export const buildQuickAddTask = (
  capture: QuickAddCapture,
  ctx: QuickAddContext,
): { task: Partial<Task>; newTagTitles: string[]; isIgnoreShortSyntax: boolean } => {
  const { parsed } = capture;
  const picks = parseQuickAddPicks(capture.picks);
  const offsetMs = ctx.startOfNextDayDiffMs;
  const remindOption =
    picks.remindOption ??
    ctx.reminderCfg.defaultTaskRemindOption ??
    DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!;

  return {
    task: {
      title: parsed?.taskChanges.title || capture.title,
      created: capture.createdAt,
      timeEstimate: parsed?.taskChanges.timeEstimate || ctx.defaultEstimate,
      attachments: parsed?.attachments ?? [],
      ...scheduleFields(
        typedSchedule(capture, picks.day, offsetMs) ?? picks,
        remindOption,
        offsetMs,
      ),
      ...typedExtras(capture),
    },
    newTagTitles: parsed?.newTagTitles ?? [],
    isIgnoreShortSyntax: !!parsed,
  };
};
