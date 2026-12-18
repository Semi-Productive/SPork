import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { DialogSimpleCounterEditSettingsComponent } from './dialog-simple-counter-edit-settings.component';
import { SimpleCounterService } from '../simple-counter.service';
import { DateService } from '../../../core/date/date.service';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { GlobalConfigService } from '../../config/global-config.service';
import { FormlyFieldConfig } from '@ngx-formly/core';
import {
  SimpleCounter,
  SimpleCounterCopy,
  SimpleCounterType,
} from '../simple-counter.model';

describe('DialogSimpleCounterEditSettingsComponent avoid start marker', () => {
  const TODAY = '2026-01-29';
  const PAST_DAY = '2026-01-20';
  let simpleCounterService: jasmine.SpyObj<SimpleCounterService>;

  const createAndSave = (
    simpleCounter: Partial<SimpleCounterCopy>,
    edit?: Partial<SimpleCounterCopy>,
  ): void => {
    TestBed.configureTestingModule({
      providers: [
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: false },
        {
          provide: GlobalConfigService,
          useValue: { appFeatures: () => ({ isHabitsEnabled: true }) },
        },
        { provide: MAT_DIALOG_DATA, useValue: { simpleCounter } },
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close']),
        },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: SimpleCounterService, useValue: simpleCounterService },
        { provide: DateService, useValue: { todayStr: () => TODAY } },
      ],
    });
    const component = TestBed.runInInjectionContext(
      () => new DialogSimpleCounterEditSettingsComponent(),
    );
    Object.assign(component.model, edit);
    component.save();
  };

  const avoidCounter = (
    extra: Partial<SimpleCounterCopy>,
  ): Partial<SimpleCounterCopy> => ({
    title: 'No smoking',
    type: SimpleCounterType.ClickCounter,
    isEnabled: true,
    isTrackStreaks: true,
    streakDirection: 'avoid',
    streakMinValue: 1,
    countOnDay: {},
    ...extra,
  });

  beforeEach(() => {
    simpleCounterService = jasmine.createSpyObj('SimpleCounterService', [
      'addSimpleCounter',
      'updateSimpleCounter',
      'markAvoidStartIfEmpty',
    ]);
  });

  it('should add a new avoid habit with a 0 for today', () => {
    createAndSave(avoidCounter({}));
    const added = simpleCounterService.addSimpleCounter.calls.mostRecent().args[0];
    expect(added.countOnDay).toEqual({ [TODAY]: 0 });
  });

  it('should let the service check the live counter when an existing habit is avoid', () => {
    // the dialog's copy may be stale (opened before a slip), so the decision about
    // the start marker is left to the service, whatever the copy says
    createAndSave(avoidCounter({ id: 'sc1', countOnDay: { [PAST_DAY]: 2 } }));
    expect(simpleCounterService.updateSimpleCounter).toHaveBeenCalled();
    expect(simpleCounterService.markAvoidStartIfEmpty).toHaveBeenCalledWith('sc1');
  });

  it('should not add a marker for a build habit', () => {
    createAndSave(avoidCounter({ streakDirection: undefined }));
    const added = simpleCounterService.addSimpleCounter.calls.mostRecent().args[0];
    expect(added.countOnDay).toEqual({});
  });

  it('should save build explicitly when switching back from avoid', () => {
    createAndSave(avoidCounter({ id: 'sc1' }), { streakDirection: 'build' });
    const changes = simpleCounterService.updateSimpleCounter.calls.mostRecent().args[1];
    expect(changes.streakDirection).toBe('build');
    expect(simpleCounterService.markAvoidStartIfEmpty).not.toHaveBeenCalled();
  });
});

describe('DialogSimpleCounterEditSettingsComponent widgetMode', () => {
  let service: jasmine.SpyObj<SimpleCounterService>;

  const habit = (extra: Partial<SimpleCounterCopy> = {}): Partial<SimpleCounterCopy> => ({
    id: 'sc1',
    title: 'Read',
    type: SimpleCounterType.ClickCounter,
    isEnabled: true,
    isTrackStreaks: true,
    streakMinValue: 1,
    streakMode: 'specific-days',
    ...extra,
  });

  const create = (
    counter: Partial<SimpleCounterCopy>,
    opts: { android?: boolean; features?: Record<string, boolean> } = {},
  ): DialogSimpleCounterEditSettingsComponent => {
    TestBed.configureTestingModule({
      providers: [
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: opts.android ?? true },
        {
          provide: GlobalConfigService,
          useValue: {
            appFeatures: () => ({ isHabitsEnabled: true, ...opts.features }),
          },
        },
        { provide: MAT_DIALOG_DATA, useValue: { simpleCounter: counter } },
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close']),
        },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: SimpleCounterService, useValue: service },
        { provide: DateService, useValue: { todayStr: () => '2026-01-29' } },
      ],
    });
    return TestBed.runInInjectionContext(
      () => new DialogSimpleCounterEditSettingsComponent(),
    );
  };

  const fieldOf = (c: DialogSimpleCounterEditSettingsComponent): FormlyFieldConfig =>
    c.fields.find((f) => f.key === 'widgetMode') as FormlyFieldConfig;
  const expr = (f: FormlyFieldConfig, key: string, model: object): unknown =>
    (f.expressions as Record<string, (field: FormlyFieldConfig) => unknown>)[key]({
      model,
    });

  beforeEach(() => {
    service = jasmine.createSpyObj('SimpleCounterService', [
      'addSimpleCounter',
      'updateSimpleCounter',
      'markAvoidStartIfEmpty',
    ]);
  });

  describe('visibility', () => {
    it('shows on Android with Habits on and the switch missing', () => {
      expect(fieldOf(create(habit()))).toBeDefined();
    });

    it('is left out off Android', () => {
      expect(fieldOf(create(habit(), { android: false }))).toBeUndefined();
    });

    it('is left out while Habits is off', () => {
      expect(
        fieldOf(create(habit(), { features: { isHabitsEnabled: false } })),
      ).toBeUndefined();
    });

    it('is left out while the widget switch is off', () => {
      expect(
        fieldOf(create(habit(), { features: { isHabitsOnWidgetEnabled: false } })),
      ).toBeUndefined();
    });

    it('is hidden for a habit that is not a simple completion', () => {
      const f = fieldOf(create(habit()));
      expect(expr(f, 'hide', { streakMinValue: 3 })).toBe(true);
      expect(expr(f, 'hide', { isTrackStreaks: false })).toBe(true);
      expect(expr(f, 'hide', { streakMinValue: 1 })).toBe(false);
    });
  });

  describe('options and displayed value', () => {
    const values = (opts: unknown): string[] =>
      (opts as { value: string }[]).map((o) => o.value);

    it('offers the week goal only for weekly habits', () => {
      const f = fieldOf(create(habit()));
      expect(values(expr(f, 'props.options', { streakMode: 'specific-days' }))).toEqual([
        'hide-when-done',
        'hidden',
      ]);
      expect(
        values(expr(f, 'props.options', { streakMode: 'weekly-frequency' })),
      ).toEqual(['hide-when-done', 'hide-when-week-met', 'hidden']);
    });

    it('shows the stored value resolved against the live model', () => {
      const c = create(
        habit({
          streakMode: 'weekly-frequency',
          streakWeeklyFrequency: 3,
          widgetMode: 'hide-when-week-met',
        }),
      );
      const f = fieldOf(c);
      const weekly = { streakMode: 'weekly-frequency', streakWeeklyFrequency: 3 };
      expect(expr(f, 'model.widgetMode', weekly)).toBe('hide-when-week-met');
      expect(expr(f, 'model.widgetMode', { streakMode: 'specific-days' })).toBe(
        'hide-when-done',
      );
      expect(expr(f, 'model.widgetMode', weekly)).toBe('hide-when-week-met');
    });

    // Formly writes each result back into the same live model, which the next
    // evaluation reads again.
    const roundTrip = (
      c: DialogSimpleCounterEditSettingsComponent,
      model: Record<string, unknown>,
    ): string[] => {
      const f = fieldOf(c);
      const show = (): string =>
        (model.widgetMode = expr(f, 'model.widgetMode', model)) as string;
      const shown = [show()];
      model.streakMode = 'specific-days';
      shown.push(show());
      model.streakMode = 'weekly-frequency';
      shown.push(show());
      return shown;
    };

    it('shows the stored week goal again after weekly -> weekdays -> weekly', () => {
      const c = create(
        habit({
          streakMode: 'weekly-frequency',
          streakWeeklyFrequency: 3,
          widgetMode: 'hide-when-week-met',
        }),
      );
      expect(
        roundTrip(c, { streakMode: 'weekly-frequency', streakWeeklyFrequency: 3 }),
      ).toEqual(['hide-when-week-met', 'hide-when-done', 'hide-when-week-met']);
    });

    it('shows a picked week goal resolved the same way', () => {
      const c = create(
        habit({ streakMode: 'weekly-frequency', streakWeeklyFrequency: 3 }),
      );
      const f = fieldOf(c);
      f.props!.change!(f, { value: 'hide-when-week-met' });
      expect(
        roundTrip(c, { streakMode: 'weekly-frequency', streakWeeklyFrequency: 3 }),
      ).toEqual(['hide-when-week-met', 'hide-when-done', 'hide-when-week-met']);
      c.save();
      expect(service.updateSimpleCounter.calls.mostRecent().args[1].widgetMode).toBe(
        'hide-when-week-met',
      );
    });
  });

  describe('saving', () => {
    const changes = (): Partial<SimpleCounter> =>
      service.updateSimpleCounter.calls.mostRecent().args[1];

    it('leaves an untouched stored value out, including an unknown string', () => {
      const c = create(habit({ widgetMode: 'from-the-future' }));
      c.save();
      expect('widgetMode' in changes()).toBe(false);
    });

    it('is not dirty for an untouched habit', () => {
      expect(create(habit()).isDirty()).toBe(false);
    });

    it('writes a picked value explicitly and is dirty', () => {
      const c = create(habit({ widgetMode: 'hidden' }));
      fieldOf(c).props!.change!(fieldOf(c), { value: 'hide-when-done' });
      expect(c.isDirty()).toBe(true);
      c.save();
      expect(changes().widgetMode).toBe('hide-when-done');
    });
  });
});
