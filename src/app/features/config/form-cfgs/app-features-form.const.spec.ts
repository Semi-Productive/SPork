import { FormlyFieldConfig } from '@ngx-formly/core';
import { HABITS_ON_WIDGET_FORM_ITEM } from './app-features-form.const';

describe('HABITS_ON_WIDGET_FORM_ITEM', () => {
  const hide = (model: Record<string, unknown>): boolean =>
    !!(
      HABITS_ON_WIDGET_FORM_ITEM.expressions as {
        hide: (f: FormlyFieldConfig) => boolean;
      }
    ).hide({ model } as FormlyFieldConfig);

  it('is a slide toggle for isHabitsOnWidgetEnabled that defaults to on', () => {
    expect(HABITS_ON_WIDGET_FORM_ITEM.key).toBe('isHabitsOnWidgetEnabled');
    expect(HABITS_ON_WIDGET_FORM_ITEM.type).toBe('slide-toggle');
    expect(HABITS_ON_WIDGET_FORM_ITEM.defaultValue).toBe(true);
  });

  it('keeps its value while hidden', () => {
    expect(HABITS_ON_WIDGET_FORM_ITEM.resetOnHide).toBe(false);
  });

  it('hides while Habits is off', () => {
    expect(hide({ isHabitsEnabled: false })).toBe(true);
    expect(hide({})).toBe(true);
  });

  it('shows while Habits is on, also when its own key is missing', () => {
    expect(hide({ isHabitsEnabled: true })).toBe(false);
  });
});
