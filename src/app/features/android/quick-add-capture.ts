import { DroidLog } from '../../core/log';
import { DateInputLocale } from '../../core/date-time-format/date-input-locale';
import { isValidDBDateStr } from '../../util/get-db-date-str';
import { ShortSyntaxConfig } from '../config/global-config.model';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { RepeatQuickSetting } from '../task-repeat-cfg/task-repeat-cfg.model';
import { shortSyntax } from '../tasks/short-syntax';
import { TaskPriority, TaskReminderOptionId } from '../tasks/task.model';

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
