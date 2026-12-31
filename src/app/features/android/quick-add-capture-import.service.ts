import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { nanoid } from 'nanoid';
import { DateService } from '../../core/date/date.service';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { Log } from '../../core/log';
import { CapacitorReminderService } from '../../core/platform/capacitor-reminder.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { GlobalConfigService } from '../config/global-config.service';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectAllTags } from '../tag/store/tag.reducer';
import { addTaskRepeatCfgToTask } from '../task-repeat-cfg/store/task-repeat-cfg.actions';
import { addNewTagsFromShortSyntax } from '../tasks/store/task.actions';
import { TaskService } from '../tasks/task.service';
import { getDeadlineAutoPlanFields } from '../tasks/util/get-deadline-auto-plan-fields';
import { WorkContextType } from '../work-context/work-context.model';
import { generateNotificationId } from './android-notification-id.util';
import {
  buildQuickAddTask,
  keepsEarlyReminder,
  parseQuickAddTitle,
  QuickAddCapture,
} from './quick-add-capture';

/** Written by the quick add sheet, possibly empty; older captures lack it. */
export const hasQuickAddPicks = (capture: { picks?: unknown }): boolean =>
  !!capture.picks && typeof capture.picks === 'object';

/**
 * Imports the captures of the widget's quick add sheet, those with picks, as the
 * add bar's submit would. AndroidCaptureImportService, an upstream file, only
 * routes them here, so upstream changes to it rarely meet this code.
 */
@Injectable({ providedIn: 'root' })
export class QuickAddCaptureImportService {
  private _store = inject(Store);
  private _taskService = inject(TaskService);
  private _globalConfig = inject(GlobalConfigService);
  private _dateService = inject(DateService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _reminderService = inject(CapacitorReminderService);
  private _projects = this._store.selectSignal(selectAllProjects);
  private _tags = this._store.selectSignal(selectAllTags);

  /** Adds the parsed title to a capture with picks; returns any other one unchanged. */
  async withParsedTitle<C extends QuickAddCapture>(capture: C): Promise<C> {
    if (!hasQuickAddPicks(capture)) {
      return capture;
    }
    const parsed = await parseQuickAddTitle(
      capture.title,
      capture.createdAt,
      this._globalConfig.cfg()?.shortSyntax ?? DEFAULT_GLOBAL_CONFIG.shortSyntax,
      this._tags(),
      this._projects(),
      this._dateTimeFormatService.dateInputLocale(),
      this._dateService.getStartOfNextDayDiffMs(),
    );
    return { ...capture, parsed };
  }

  /**
   * Adds the task of a capture with picks. Projects and tags are read again here:
   * remote ops may have deleted some since the title was parsed.
   */
  createTask(capture: QuickAddCapture & { id: string }): void {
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
    // The widget rang this reminder early (QuickAddReminder). Unless the task keeps
    // the same reminder, cancel it now: the dispatches below can schedule the task's
    // own reminder under this same id, and a cancel after them would remove it.
    if (
      typeof capture.earlyReminderAt === 'number' &&
      !keepsEarlyReminder(capture.earlyReminderAt, newTask, !!repeatCfg, Date.now())
    ) {
      this._reminderService
        .cancelReminder(generateNotificationId(capture.id))
        .catch(() =>
          Log.err('Quick add: could not cancel the early reminder', { id: capture.id }),
        );
    }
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
    if (newTask.dueWithTime && !repeatCfg) {
      // As the add bar's submit: the task is already scheduled, so the reducer
      // changes nothing, but a calendar's auto time block and the scheduling snack
      // follow this action, not addTask. A timed repeat is scheduled by the repeat
      // effect instead.
      this._store.dispatch(
        TaskSharedActions.scheduleTaskWithTime({
          task: newTask,
          dueWithTime: newTask.dueWithTime,
          remindAt: newTask.remindAt,
          isMoveToBacklog: false,
        }),
      );
    }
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
}
