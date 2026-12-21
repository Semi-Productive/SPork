import { DroidLog } from '../../core/log';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DEFAULT_DATE_INPUT_LOCALE } from '../../core/date-time-format/date-input-locale';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { ShortSyntaxConfig } from '../config/global-config.model';
import { TaskReminderOptionId } from '../tasks/task.model';
import {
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

  it('should not parse repeats', async () => {
    const result = await parse('Water plants @every friday');

    expect(result?.repeat).toBeNull();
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
