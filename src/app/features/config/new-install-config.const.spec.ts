import { LS } from '../../core/persistence/storage-keys.const';
import { loadAllData } from '../../root-store/meta/load-all-data.action';
import { AppDataComplete } from '../../op-log/model/model-config';
import { DEFAULT_GLOBAL_CONFIG } from './default-global-config.const';
import {
  AppFeaturesConfig,
  GlobalConfigState,
  GlobalSectionConfig,
} from './global-config.model';
import {
  getInitialNewInstallSections,
  NEW_INSTALL_APP_FEATURES,
  NEW_INSTALL_CONFIG_SECTIONS,
  NEW_INSTALL_FOCUS_MODE_CONFIG,
  NEW_INSTALL_IDLE_CONFIG,
  NEW_INSTALL_TAKE_A_BREAK_CONFIG,
} from './new-install-config.const';
import { updateGlobalConfigSection } from './store/global-config.actions';
import {
  globalConfigReducer,
  initialGlobalConfigState,
} from './store/global-config.reducer';

const loadStoredConfig = (globalConfig: Partial<GlobalConfigState>): GlobalConfigState =>
  globalConfigReducer(
    initialGlobalConfigState,
    loadAllData({ appDataComplete: { globalConfig } as AppDataComplete }),
  );

describe('NEW_INSTALL_CONFIG_SECTIONS', () => {
  it('starts calm: tasks, planner and time tracking, without the extras', () => {
    expect(NEW_INSTALL_APP_FEATURES).toEqual({
      ...DEFAULT_GLOBAL_CONFIG.appFeatures,
      isTimeTrackingEnabled: true,
      isPlannerEnabled: true,
      isProjectNotesEnabled: true,
      isSearchEnabled: true,
      isSyncIconEnabled: true,
      isSchedulerEnabled: false,
      isScheduleDayPanelEnabled: false,
      isBoardsEnabled: false,
      isHabitsEnabled: false,
      isIssuesPanelEnabled: false,
      isFinishDayEnabled: false,
      isFocusModeEnabled: false,
      isDonatePageEnabled: false,
    });
  });

  it('only opens the idle dialog while a task is tracked', () => {
    expect(NEW_INSTALL_IDLE_CONFIG).toEqual({
      ...DEFAULT_GLOBAL_CONFIG.idle,
      isOnlyOpenIdleWhenCurrentTask: true,
    });
  });

  it('starts with break reminders off', () => {
    expect(NEW_INSTALL_TAKE_A_BREAK_CONFIG).toEqual({
      ...DEFAULT_GLOBAL_CONFIG.takeABreak,
      isTakeABreakEnabled: false,
    });
  });

  it('keeps a Pomodoro session running until the user starts the break', () => {
    expect(NEW_INSTALL_FOCUS_MODE_CONFIG).toEqual({
      ...DEFAULT_GLOBAL_CONFIG.focusMode,
      isManualBreakStart: true,
    });
  });

  it('keeps the full defaults for filling missing keys of existing data', () => {
    // Existing users must not lose features or reminders they never touched.
    expect(Object.values(DEFAULT_GLOBAL_CONFIG.appFeatures).every(Boolean)).toBeTrue();
    expect(DEFAULT_GLOBAL_CONFIG.idle.isOnlyOpenIdleWhenCurrentTask).toBeFalse();
    expect(DEFAULT_GLOBAL_CONFIG.takeABreak.isTakeABreakEnabled).toBeTrue();
    expect(DEFAULT_GLOBAL_CONFIG.focusMode.isManualBreakStart).toBeFalse();
  });

  it('is the initial store state outside of E2E runs', () => {
    expect(initialGlobalConfigState.appFeatures).toEqual(NEW_INSTALL_APP_FEATURES);
    expect(initialGlobalConfigState.idle).toEqual(NEW_INSTALL_IDLE_CONFIG);
    expect(initialGlobalConfigState.takeABreak).toEqual(NEW_INSTALL_TAKE_A_BREAK_CONFIG);
    expect(initialGlobalConfigState.focusMode).toEqual(NEW_INSTALL_FOCUS_MODE_CONFIG);
  });

  describe('loading stored config', () => {
    it('keeps the new-install sections on a fresh install without stored config', () => {
      const result = globalConfigReducer(
        initialGlobalConfigState,
        loadAllData({ appDataComplete: {} as AppDataComplete }),
      );
      expect(result.idle).toEqual(NEW_INSTALL_IDLE_CONFIG);
      expect(result.takeABreak).toEqual(NEW_INSTALL_TAKE_A_BREAK_CONFIG);
      expect(result.focusMode).toEqual(NEW_INSTALL_FOCUS_MODE_CONFIG);
    });

    it('keeps the stored values of an existing install', () => {
      const result = loadStoredConfig({
        ...DEFAULT_GLOBAL_CONFIG,
        idle: { ...DEFAULT_GLOBAL_CONFIG.idle, isOnlyOpenIdleWhenCurrentTask: false },
        takeABreak: { ...DEFAULT_GLOBAL_CONFIG.takeABreak, isTakeABreakEnabled: true },
        focusMode: { ...DEFAULT_GLOBAL_CONFIG.focusMode, isManualBreakStart: false },
      });
      expect(result.idle.isOnlyOpenIdleWhenCurrentTask).toBeFalse();
      expect(result.takeABreak.isTakeABreakEnabled).toBeTrue();
      expect(result.focusMode.isManualBreakStart).toBeFalse();
    });

    it('fills keys or sections an existing install lacks from the old defaults', () => {
      const { isOnlyOpenIdleWhenCurrentTask, ...idleWithoutKey } =
        DEFAULT_GLOBAL_CONFIG.idle;
      const { isManualBreakStart, ...focusModeWithoutKey } =
        DEFAULT_GLOBAL_CONFIG.focusMode;
      const { takeABreak, ...configWithoutTakeABreak } = DEFAULT_GLOBAL_CONFIG;
      const result = loadStoredConfig({
        ...configWithoutTakeABreak,
        idle: idleWithoutKey as GlobalConfigState['idle'],
        focusMode: focusModeWithoutKey,
      });
      expect(result.focusMode.isManualBreakStart).toBe(isManualBreakStart);
      expect(result.idle.isOnlyOpenIdleWhenCurrentTask).toBe(
        isOnlyOpenIdleWhenCurrentTask,
      );
      expect(result.takeABreak).toEqual(takeABreak);
    });
  });

  describe('donate page', () => {
    it('is off on a new install', () => {
      expect(initialGlobalConfigState.appFeatures.isDonatePageEnabled).toBeFalse();
    });

    it('turns on when the user switches it on', () => {
      const result = globalConfigReducer(
        initialGlobalConfigState,
        updateGlobalConfigSection({
          sectionKey: 'appFeatures',
          // GlobalSectionConfig does not list AppFeaturesConfig; the settings
          // page passes the same partial through GlobalConfigService.updateSection.
          sectionCfg: {
            isDonatePageEnabled: true,
          } as Partial<AppFeaturesConfig> as Partial<GlobalSectionConfig>,
        }),
      );
      expect(result.appFeatures.isDonatePageEnabled).toBeTrue();
    });

    it('keeps the stored switch of an existing install', () => {
      for (const isDonatePageEnabled of [true, false]) {
        const result = loadStoredConfig({
          ...DEFAULT_GLOBAL_CONFIG,
          appFeatures: { ...NEW_INSTALL_APP_FEATURES, isDonatePageEnabled },
        });
        expect(result.appFeatures.isDonatePageEnabled).toBe(isDonatePageEnabled);
      }
    });

    it('stays on for an existing install whose stored features predate the switch', () => {
      const { isDonatePageEnabled, ...featuresWithoutKey } =
        DEFAULT_GLOBAL_CONFIG.appFeatures;
      const result = loadStoredConfig({
        ...DEFAULT_GLOBAL_CONFIG,
        appFeatures: featuresWithoutKey as GlobalConfigState['appFeatures'],
      });
      expect(result.appFeatures.isDonatePageEnabled).toBe(isDonatePageEnabled);
      expect(isDonatePageEnabled).toBeTrue();
    });
  });

  describe('getInitialNewInstallSections', () => {
    let savedSkipTour: string | null;

    beforeEach(() => {
      savedSkipTour = localStorage.getItem(LS.IS_SKIP_TOUR);
    });

    afterEach(() => {
      if (savedSkipTour === null) {
        localStorage.removeItem(LS.IS_SKIP_TOUR);
      } else {
        localStorage.setItem(LS.IS_SKIP_TOUR, savedSkipTour);
      }
    });

    it('ignores the skip-tour flag outside of Playwright', () => {
      localStorage.setItem(LS.IS_SKIP_TOUR, 'true');
      expect(getInitialNewInstallSections()).toEqual(NEW_INSTALL_CONFIG_SECTIONS);
    });
  });
});
