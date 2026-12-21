import { inject, Injectable, InjectionToken } from '@angular/core';
import { Store } from '@ngrx/store';
import { TaskService } from '../tasks/task.service';
import {
  CAPTURE_IMPORT_ERR,
  NativeCaptureImporter,
  NativeCaptureSource,
} from '../tasks/native-capture/native-capture-importer.service';
import { IS_ANDROID_WEB_VIEW } from '../../util/is-android-web-view';
import { androidInterface } from './android-interface';
import {
  addCaptureTaskAction,
  AgentCapture,
  toCaptureTask,
} from '../tasks/agent-capture/super-sync-capture-source';
import { GlobalConfigService } from '../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { INBOX_PROJECT } from '../project/project.const';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { TODAY_TAG } from '../tag/tag.const';
import { WorkContextType } from '../work-context/work-context.model';
import {
  selectAllProjects,
  selectProjectFeatureState,
} from '../project/store/project.selectors';
import { selectAllTags } from '../tag/store/tag.reducer';
import { addNewTagsFromShortSyntax } from '../tasks/store/task.actions';
import { DateService } from '../../core/date/date.service';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { getDeadlineAutoPlanFields } from '../tasks/util/get-deadline-auto-plan-fields';
import { nanoid } from 'nanoid';
import { addTaskRepeatCfgToTask } from '../task-repeat-cfg/store/task-repeat-cfg.actions';
import { buildQuickAddTask, ParsedTitle, parseQuickAddTitle } from './quick-add-capture';

/** One entry of the native `CaptureInbox` (see CaptureInbox.kt). */
export interface AndroidCapture {
  id: string;
  title: string;
  createdAt: number;
  /** Set by the quick add of a project widget (QuickAddActivity.EXTRA_PROJECT_ID). */
  projectId?: string | null;
  /** Set by the quick add sheet; see quick-add-capture.ts. */
  picks?: unknown;
  /** Added in memory for a capture with picks; absent if parsing failed. */
  parsed?: ParsedTitle;
}

/** The native bridge methods backed by CaptureInbox.kt. */
export interface AndroidCaptureInbox {
  /** Title-only captures; share entries are left out natively. */
  getPendingCaptures(): string | null;
  /**
   * Share entries (ShareReceiverActivity) as v1 capture payloads plus `id`,
   * after taking over those still waiting to upload. Absent on older APKs.
   */
  getPendingShares?(): string | null;
  acknowledgeCapture(id: string): boolean;
}

export const ANDROID_CAPTURE_INBOX = new InjectionToken<AndroidCaptureInbox | null>(
  'ANDROID_CAPTURE_INBOX',
  {
    providedIn: 'root',
    factory: () =>
      IS_ANDROID_WEB_VIEW && androidInterface.getPendingCaptures
        ? (androidInterface as AndroidCaptureInbox)
        : null,
  },
);

export const ANDROID_CAPTURE_RECEIPTS_KEY = 'sp-android-capture-receipts';
/** Never rename: installs keep their receipts under it. */
export const ANDROID_SHARE_RECEIPTS_KEY = 'sp-android-share-receipts';
/** As for iOS shares; the share never left this device, so the server's 8 KiB does not apply. */
const SHARE_NOTES_MAX_CHARS = 100_000;

const parseShares = (json: string): AgentCapture[] => {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    throw new Error(CAPTURE_IMPORT_ERR.INVALID_INBOX);
  }
  return parsed
    .filter((entry): entry is { id: string } => typeof entry?.id === 'string')
    .map((entry) => ({
      id: entry.id,
      task: toCaptureTask(entry, SHARE_NOTES_MAX_CHARS),
    }));
};

const parseCaptures = (json: string): AndroidCapture[] => {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    throw new Error(CAPTURE_IMPORT_ERR.INVALID_INBOX);
  }
  return parsed.filter(
    (c): c is AndroidCapture =>
      typeof c?.id === 'string' && typeof c?.title === 'string' && !!c.title.trim(),
  );
};

/** Written by the quick add sheet, possibly empty; older captures lack it. */
const hasPicks = (capture: AndroidCapture): boolean =>
  !!capture.picks && typeof capture.picks === 'object';

/**
 * Ids of the title captures waiting to be imported, each the id its task will
 * get. The widget lists these (WidgetData.withPendingCaptures), so a done tap
 * can name one before its task exists. Null if the inbox cannot be read.
 */
export const readPendingCaptureIds = (
  inbox: AndroidCaptureInbox | null,
): ReadonlySet<string> | null => {
  if (!inbox) {
    return new Set();
  }
  try {
    const json = inbox.getPendingCaptures();
    return json === null ? null : new Set(parseCaptures(json).map((c) => c.id));
  } catch {
    return null;
  }
};

/**
 * Imports CaptureInbox.kt: Android shares, and title-only tasks typed into the
 * widget's quick add (or left by the removed startup quick-add overlay of an
 * older app version).
 */
@Injectable({ providedIn: 'root' })
export class AndroidCaptureImportService {
  private _inbox = inject(ANDROID_CAPTURE_INBOX);
  private _taskService = inject(TaskService);
  private _importer = inject(NativeCaptureImporter);
  private _store = inject(Store);
  private _globalConfig = inject(GlobalConfigService);
  private _projectState = this._store.selectSignal(selectProjectFeatureState);
  private _projects = this._store.selectSignal(selectAllProjects);
  private _tags = this._store.selectSignal(selectAllTags);
  private _dateService = inject(DateService);
  private _dateTimeFormatService = inject(DateTimeFormatService);

  /**
   * Must be called serially (startup and resume).
   * @returns the number of tasks created in this run
   */
  async importPending(): Promise<number> {
    const inbox = this._inbox;
    if (!inbox) {
      return 0;
    }
    const source: NativeCaptureSource<AndroidCapture> = {
      receiptsKey: ANDROID_CAPTURE_RECEIPTS_KEY,
      getPending: async () => {
        const json = inbox.getPendingCaptures();
        if (json === null) {
          throw new Error(CAPTURE_IMPORT_ERR.READ);
        }
        return Promise.all(parseCaptures(json).map((c) => this._withParsedTitle(c)));
      },
      isValid: () => true,
      // As if typed into the add bar of the widget's context (short syntax
      // on), only the id is fixed: the project of a project widget, else
      // Today. That is where the widget showed it as pending until now
      // (WidgetData.withPendingCaptures). Not the active work context: the
      // import runs on whatever screen the app resumes on, which the user did
      // not pick for the capture. A project deleted or archived since the
      // capture falls back to Today, so the title is never lost.
      createTask: (capture) => {
        if (hasPicks(capture)) {
          this._createQuickAddTask(capture);
          return;
        }
        const projectId = this._usableProjectId(capture.projectId);
        const workContextType = projectId ? WorkContextType.PROJECT : WorkContextType.TAG;
        const workContextId = projectId ?? TODAY_TAG.id;
        const task = this._taskService.createNewTaskWithDefaults({
          title: capture.title,
          id: capture.id,
          workContextType,
          workContextId,
        });
        this._store.dispatch(
          TaskSharedActions.addTask({
            task,
            workContextId,
            workContextType,
            isAddToBacklog: false,
            isAddToBottom: false,
          }),
        );
      },
      acknowledge: async (id) => {
        if (!inbox.acknowledgeCapture(id)) {
          throw new Error(CAPTURE_IMPORT_ERR.ACK);
        }
      },
    };
    const created = (await this._importer.importPending(source)).created;
    return created + (await this._importShares(inbox));
  }

  private async _withParsedTitle(capture: AndroidCapture): Promise<AndroidCapture> {
    if (!hasPicks(capture)) {
      return capture;
    }
    const parsed = await parseQuickAddTitle(
      capture.title,
      capture.createdAt,
      this._globalConfig.cfg()?.shortSyntax ?? DEFAULT_GLOBAL_CONFIG.shortSyntax,
      this._tags(),
      this._projects(),
      this._dateTimeFormatService.dateInputLocale(),
    );
    return { ...capture, parsed };
  }

  /**
   * A capture from the quick add sheet, added as the add bar's submit would.
   * Projects and tags are read again here: remote ops may have deleted some
   * since the title was parsed.
   */
  private _createQuickAddTask(capture: AndroidCapture): void {
    const cfg = this._globalConfig.cfg();
    const { task, repeatCfg, newTagTitles, isIgnoreShortSyntax } = buildQuickAddTask(
      capture,
      {
        reminderCfg: cfg?.reminder ?? DEFAULT_GLOBAL_CONFIG.reminder,
        defaultEstimate: cfg?.timeTracking.defaultEstimate || 0,
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        projects: this._projects(),
        tags: this._tags(),
        defaultProjectId: cfg?.tasks?.defaultProjectId,
      },
    );
    const workContextType = WorkContextType.PROJECT;
    // buildQuickAddTask always resolves one
    const workContextId = task.projectId as string;
    const newTask = this._taskService.createNewTaskWithDefaults({
      title: task.title as string,
      id: capture.id,
      additional: task,
      workContextType,
      workContextId,
    });
    this._store.dispatch(
      TaskSharedActions.addTask({
        task: newTask,
        workContextId,
        workContextType,
        isAddToBacklog: false,
        isAddToBottom: false,
        isIgnoreShortSyntax,
        ...getDeadlineAutoPlanFields(
          this._dateService,
          newTask.deadlineDay,
          newTask.deadlineWithTime,
        ),
      }),
    );
    if (repeatCfg) {
      // as TaskRepeatCfgService.addTaskRepeatCfgToTask; the repeat effect then
      // sets the first occurrence (#5594)
      this._store.dispatch(
        addTaskRepeatCfgToTask({
          taskRepeatCfg: { ...repeatCfg, projectId: workContextId, id: nanoid() },
          taskId: capture.id,
          startTime: repeatCfg.startTime,
          remindAt: repeatCfg.remindAt,
        }),
      );
    }
    if (newTagTitles.length) {
      this._store.dispatch(
        addNewTagsFromShortSyntax({ taskId: capture.id, newTitles: newTagTitles }),
      );
    }
  }

  /**
   * Same task as a share that went through SuperSync capture: one Inbox
   * addTask, short syntax kept literal, the link as its attachment.
   */
  private async _importShares(inbox: AndroidCaptureInbox): Promise<number> {
    const getPendingShares = inbox.getPendingShares?.bind(inbox);
    if (!getPendingShares) {
      return 0;
    }
    const source: NativeCaptureSource<AgentCapture> = {
      receiptsKey: ANDROID_SHARE_RECEIPTS_KEY,
      getPending: async () => {
        const json = getPendingShares();
        if (json === null) {
          throw new Error(CAPTURE_IMPORT_ERR.READ);
        }
        return parseShares(json);
      },
      isValid: (share) => share.task !== null,
      createTask: (share) => {
        const cfg = this._globalConfig.cfg();
        this._store.dispatch(
          addCaptureTaskAction(
            share,
            cfg?.timeTracking.defaultEstimate || 0,
            cfg?.reminder.defaultTaskRemindOption ??
              DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
            INBOX_PROJECT.id,
          ),
        );
      },
      acknowledge: async (id) => {
        if (!inbox.acknowledgeCapture(id)) {
          throw new Error(CAPTURE_IMPORT_ERR.ACK);
        }
      },
    };
    return (await this._importer.importPending(source)).created;
  }

  private _usableProjectId(projectId: string | null | undefined): string | null {
    if (!projectId) {
      return null;
    }
    const project = this._projectState().entities[projectId];
    return project && !project.isArchived ? project.id : null;
  }
}
