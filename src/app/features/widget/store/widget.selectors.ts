import { createSelector } from '@ngrx/store';
import { Dictionary } from '@ngrx/entity';
import { selectTodayTaskIds } from '../../work-context/store/work-context.selectors';
import {
  selectCurrentTaskId,
  selectLaterTodayStructure,
  selectOverdueTasks,
  selectTaskEntities,
  SnapshotStructureEntry,
} from '../../tasks/store/task.selectors';
import {
  selectProjectFeatureState,
  selectUnarchivedVisibleProjects,
} from '../../project/store/project.selectors';
import { INBOX_PROJECT } from '../../project/project.const';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../../root-store/app-state/app-state.selectors';
import {
  WidgetCurrentTask,
  WidgetData,
  WidgetDay,
  WidgetProject,
  WidgetTask,
} from '../widget-data.model';
import { Task } from '../../tasks/task.model';
import { sortDoneTasksByDoneDate } from '../../work-context/work-context.util';
import {
  getEndOfTodayTime,
  isInLaterTodayWindow,
} from '../../tasks/util/later-today-window';
import { selectSectionsByContextIdMap } from '../../section/store/section.selectors';
import { groupTasksBySection } from '../../section/section.util';
import { Section } from '../../section/section.model';
import { TODAY_TAG } from '../../tag/tag.const';
import { getDeviceLabel } from '../../tracking-presence/get-device-label.util';
import {
  PRESENCE_STALE_AFTER_MS,
  RemoteSessionView,
} from '../../tracking-presence/tracking-presence.model';
import { getRepeatableTaskId } from '../../task-repeat-cfg/get-repeatable-task-id.util';
import { selectWidgetNextDayPlans } from './widget-next-days.selectors';
import { selectAllTagsWithoutMyDay } from '../../tag/store/tag.reducer';
import { isTodayWithOffset } from '../../../util/is-today.util';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import { getRepeatDueWithTime } from '../../task-repeat-cfg/store/get-repeat-due-with-time.util';
import { getNestTarget } from '../../../util/nested-task';

/**
 * The instant the logical day `dayStr` stops being "today": local midnight after it,
 * plus the user's start-of-next-day offset. This is the whole of what native needs to
 * judge staleness (`now >= validUntil`), so the app's day rules never get mirrored
 * into Kotlin/Swift — see WidgetData.validUntil.
 *
 * Pure in its arguments — deliberately no Date.now(), so the day boundary stays
 * deterministic (only the task order below reads the clock). `new Date(y, m, d)`
 * normalizes month/year overflow and lands on LOCAL midnight, which keeps the
 * boundary right across DST where a naive +24h would drift by an hour.
 */
export const getWidgetValidUntil = (
  dayStr: string,
  startOfNextDayDiffMs: number,
): number => {
  const [year, month, day] = dayStr.split('-').map(Number);
  return new Date(year, month - 1, day + 1).getTime() + startOfNextDayDiffMs;
};

/**
 * The local device's own current task, in widget-blob shape, or null when nothing
 * is being tracked locally. Exported and pure so the local half of the
 * `currentTask` contract is unit-testable without a store.
 */
export const buildLocalCurrentTask = (
  currentTaskId: string | null,
  taskEntities: Dictionary<Task>,
): WidgetCurrentTask | null => {
  if (!currentTaskId) {
    return null;
  }
  const task = taskEntities[currentTaskId];
  if (!task) {
    return null;
  }
  const currentTask: WidgetCurrentTask = {
    id: task.id,
    title: task.title,
    deviceLabel: getDeviceLabel(),
    isLocal: true,
  };
  if (task.projectId) {
    currentTask.projectId = task.projectId;
  }
  return currentTask;
};

/**
 * Fallback for when nothing is tracked locally: the last-known remote
 * tracking-presence session (SuperSync only), resolved against known task
 * entities. `view` is read from TrackingPresenceService — a service signal, not
 * store state — so this is called from WidgetDataService rather than composed
 * into the createSelector below. Degrades to null (never a title-less stub) when
 * the remote task isn't known locally, is stale, or nothing is tracking.
 */
export const resolveRemoteCurrentTask = (
  view: RemoteSessionView | null,
  taskEntities: Dictionary<Task>,
): WidgetCurrentTask | null => {
  if (!view || view.isStale || view.session.payload.state !== 'tracking') {
    return null;
  }
  const remoteTaskId = view.session.payload.taskId;
  const task = remoteTaskId ? taskEntities[remoteTaskId] : undefined;
  if (!task) {
    return null;
  }
  const currentTask: WidgetCurrentTask = {
    id: task.id,
    title: task.title,
    deviceLabel: view.session.payload.deviceLabel,
    isLocal: false,
    expiresAt: view.session.receivedAt + PRESENCE_STALE_AFTER_MS,
  };
  if (task.projectId) {
    currentTask.projectId = task.projectId;
  }
  return currentTask;
};

/**
 * Today's tasks in the order the Today screen shows them (#11109): the main list
 * (unsectioned tasks, then each Today section), then the "Later Today" panel's
 * entries in the panel's order (by start time), then the done ones newest-first
 * like the Done list. Membership stays today's task ids; only the order follows
 * the screen. Reusing the panel's selector and the work view's section grouping
 * keeps the two from drifting apart. Not mirrored: the per-device customizer
 * sort/group (localStorage, not store state) and collapsed sections — the widget
 * cannot collapse, so their tasks stay listed.
 *
 * Like the main list, only a task's OWN upcoming start moves it to the later
 * block. A parent the panel lists for a scheduled subtask shows in both lists on
 * screen; the widget has one row per task and keeps its manual main-list place.
 *
 * shortcut: the order is a snapshot. Memoization freezes `now` until an input
 * changes, and nothing pushes while the app is in the background, so an
 * appointment whose start passes stays in the later block (still in time order)
 * until a selector input changes — a push alone (pause, sync end) re-sends the
 * memoized order. Following the clock needs start times in the blob and native
 * ordering.
 */
const orderTodayTasksLikeTodayScreen = (
  todayTaskIds: string[],
  taskEntities: Dictionary<Task>,
  screen: {
    laterTodayStructure: readonly SnapshotStructureEntry[];
    todaySections: readonly Section[];
    endOfTodayTime: number;
  },
): Task[] => {
  const now = Date.now();
  const laterTodayRank = new Map(
    screen.laterTodayStructure.map((entry, i) => [entry.id, i]),
  );
  const mainList: Task[] = [];
  const laterToday: Task[] = [];
  const done: Task[] = [];
  for (const task of todayTaskIds.map((id) => taskEntities[id])) {
    if (!task) {
      continue;
    }
    if (task.isDone) {
      done.push(task);
    } else if (
      laterTodayRank.has(task.id) &&
      isInLaterTodayWindow(task.dueWithTime, now, screen.endOfTodayTime)
    ) {
      laterToday.push(task);
    } else {
      mainList.push(task);
    }
  }
  laterToday.sort(
    (a, b) => (laterTodayRank.get(a.id) ?? 0) - (laterTodayRank.get(b.id) ?? 0),
  );
  const { dict, noSection } = groupTasksBySection(mainList, screen.todaySections);
  return [
    ...noSection,
    ...screen.todaySections.flatMap((section) => dict[section.id]),
    ...laterToday,
    ...sortDoneTasksByDoneDate(done),
  ];
};

/**
 * Rows a widget can show for a project, tag or overdue list; the native list's
 * MAX_TASKS.
 */
export const MAX_WIDGET_PROJECT_TASKS = 20;

/** Rows a Today widget can show, so how many tasks each next day sends. */
export const MAX_WIDGET_TODAY_TASKS = 30;

/**
 * Done tasks per project kept for the native tap grace (see selectWidgetData).
 * Covers several checkbox taps within the five seconds; more would only be
 * filtered out natively on every push.
 */
const MAX_WIDGET_PROJECT_DONE_TASKS = 5;

/**
 * A project's or tag's widget list: up to 20 open tasks in stored order, plus
 * the few most recently done in their place (see selectWidgetData). `hasMore` is
 * set only when open tasks were left out.
 */
const toWidgetList = (
  tasks: readonly Task[],
  toWidgetTask: (task: Task) => WidgetTask,
): Pick<WidgetProject, 'tasks' | 'hasMore'> => {
  const listed: Task[] = [];
  const done: Task[] = [];
  let openCount = 0;
  for (const task of tasks) {
    if (task.isDone) {
      done.push(task);
      listed.push(task);
    } else if (++openCount <= MAX_WIDGET_PROJECT_TASKS) {
      listed.push(task);
    }
  }
  const recentlyDone = new Set(
    sortDoneTasksByDoneDate(done).slice(0, MAX_WIDGET_PROJECT_DONE_TASKS),
  );
  return {
    tasks: listed
      .filter((task) => !task.isDone || recentlyDone.has(task))
      .map(toWidgetTask),
    ...(openCount > MAX_WIDGET_PROJECT_TASKS && { hasMore: true as const }),
  };
};

const toTasks = (taskIds: readonly string[], taskEntities: Dictionary<Task>): Task[] =>
  taskIds.flatMap((id) => {
    const task = taskEntities[id];
    return task ? [task] : [];
  });

/** When a task became due, for listing overdue tasks oldest first. */
export const getDueSortKey = (task: Pick<Task, 'dueDay' | 'dueWithTime'>): number => {
  if (task.dueWithTime) {
    return task.dueWithTime;
  }
  if (!task.dueDay) {
    return 0;
  }
  // Local midnight without dateStrToUtcDate: that one reports a calendar-invalid
  // dueDay (2024-02-30 passes selectOverdueTasks' lexical check) as an error on
  // every recompute of this frequently recomputed selector; the Date constructor
  // rolls it over to a real day instead.
  const [year, month, day] = task.dueDay.split('-').map(Number);
  return new Date(year, month - 1, day).getTime() || 0;
};

/**
 * How long a task's slot is. A parent's own `timeEstimate` is only the work its
 * subtasks have left (sumSubTaskTimeLeft), so it shrinks as they are worked on.
 */
const getSlotDuration = (task: Task, taskEntities: Dictionary<Task>): number =>
  (task.subTaskIds ?? []).reduce(
    (sum, id) => sum + (taskEntities[id]?.timeEstimate ?? 0),
    0,
  ) || task.timeEstimate;

/**
 * The fields a Today list adds to a timed task's row (#12237): its own time when that
 * is on the list's day, its estimate, and for a subtask the title of the row it sits
 * under. Undefined for an untimed row. The `> 0` test keeps a corrupt time from
 * throwing.
 */
export const getTimedRowFields = (
  task: Task,
  listDayStr: string,
  startOfNextDayDiffMs: number,
  taskEntities: Dictionary<Task>,
): Pick<WidgetTask, 'startsAt' | 'durationMs' | 'parentTitle'> | undefined => {
  const { dueWithTime, parentId } = task;
  if (
    !dueWithTime ||
    !(new Date(dueWithTime).getTime() > 0) ||
    !isTodayWithOffset(dueWithTime, listDayStr, startOfNextDayDiffMs)
  ) {
    return undefined;
  }
  const rowAboveId = parentId && (getNestTarget(task, taskEntities) ?? parentId);
  const parentTitle = rowAboveId ? taskEntities[rowAboveId]?.title : undefined;
  const durationMs = getSlotDuration(task, taskEntities);
  return {
    startsAt: dueWithTime,
    ...(durationMs > 0 && { durationMs }),
    ...(parentTitle !== undefined && { parentTitle }),
  };
};

/**
 * Projects today's tasks, plus the tasks of every project (#9518) and tag a
 * widget can be pointed at and the overdue tasks (#12368), into the exact `widget_data` blob shape, so downstream
 * consumers get referential stability from the selector memoization and cheap
 * change detection via JSON comparison in WidgetDataService.
 *
 * A project list holds up to 20 open tasks in the project's own order (list, then
 * backlog), plus its few most recently done tasks in their place. Native shows a
 * done task only for five seconds after the widget's own checkbox tap on it, by
 * local tap time (WidgetData.PROJECT_DONE_TASK_GRACE_MS). Such a task is among the
 * newest done, so keeping those lets the row stay checked through the push that
 * applies the tap. Done tasks never count against the 20 open rows.
 */
export const selectWidgetData = createSelector(
  selectTodayTaskIds,
  selectTaskEntities,
  selectProjectFeatureState,
  selectUnarchivedVisibleProjects,
  selectTodayStr,
  selectStartOfNextDayDiffMs,
  selectCurrentTaskId,
  selectLaterTodayStructure,
  selectSectionsByContextIdMap,
  selectWidgetNextDayPlans,
  selectAllTagsWithoutMyDay,
  selectOverdueTasks,
  (
    todayTaskIds,
    taskEntities,
    projectState,
    visibleProjects,
    dayStr,
    startOfNextDayDiffMs,
    currentTaskId,
    laterTodayStructure,
    sectionsByContextId,
    nextDayPlans,
    tags,
    overdueTasks,
  ): WidgetData => {
    const tasks: WidgetTask[] = [];
    const projectColors: { [projectId: string]: string } = {};
    const withProject = (
      widgetTask: WidgetTask,
      projectId?: string | null,
    ): WidgetTask => {
      if (projectId) {
        widgetTask.projectId = projectId;
        const color = projectState.entities[projectId]?.theme?.primary;
        if (color) {
          projectColors[projectId] = color;
        }
      }
      return widgetTask;
    };
    const toWidgetTask = (task: Task): WidgetTask =>
      withProject(
        { id: task.id, title: task.title, isDone: task.isDone },
        task.projectId,
      );
    // For the Today lists only (#12237).
    const toDayWidgetTask = (task: Task, listDayStr: string): WidgetTask =>
      Object.assign(
        toWidgetTask(task),
        getTimedRowFields(task, listDayStr, startOfNextDayDiffMs, taskEntities),
      );

    for (const task of orderTodayTasksLikeTodayScreen(todayTaskIds, taskEntities, {
      laterTodayStructure,
      todaySections: sectionsByContextId.get(TODAY_TAG.id) ?? [],
      endOfTodayTime: getEndOfTodayTime(dayStr, startOfNextDayDiffMs),
    })) {
      tasks.push(toDayWidgetTask(task, dayStr));
    }

    const inbox = projectState.entities[INBOX_PROJECT.id];
    const selectableProjects =
      inbox && !inbox.isArchived && !inbox.isHiddenFromMenu
        ? [inbox, ...visibleProjects]
        : visibleProjects;
    const projects: WidgetProject[] = selectableProjects.map((project) => ({
      id: project.id,
      title: project.title,
      ...toWidgetList(
        toTasks(
          [...(project.taskIds || []), ...(project.backlogTaskIds || [])],
          taskEntities,
        ),
        toWidgetTask,
      ),
    }));
    const widgetTags: WidgetProject[] = tags.map((tag) => ({
      id: tag.id,
      title: tag.title,
      ...toWidgetList(toTasks(tag.taskIds, taskEntities), toWidgetTask),
    }));
    // The app's own overdue rule (logical day incl. start-of-next-day offset);
    // the sort is stable, so equal due keys keep the selector's order.
    const overdue = toWidgetList(
      [...overdueTasks].sort((a, b) => getDueSortKey(a) - getDueSortKey(b)),
      toWidgetTask,
    );

    const nextDays: WidgetDay[] = nextDayPlans.map((plan) => {
      const dayTasks = plan.taskIds.flatMap((id) => {
        const task = taskEntities[id];
        return task ? [task] : [];
      });
      // The planner's rule (#8220): a config whose task is already due that day is
      // not listed again; its lastTaskCreationDay can lag behind the task (#7923).
      const coveredRepeatCfgIds = new Set(dayTasks.map((task) => task.repeatCfgId));
      const toPlanDayTask = (task: Task): WidgetTask =>
        toDayWidgetTask(task, plan.dayStr);
      const [year, month, day] = plan.dayStr.split('-').map(Number);
      // Noon: getRepeatDueWithTime only reads the date, and no DST shift moves it.
      const planDayNoon = new Date(year, month - 1, day, 12);
      const open: WidgetTask[] = [
        ...dayTasks.filter((task) => !task.isDone).map(toPlanDayTask),
        ...plan.repeatCfgs
          .filter((cfg) => !coveredRepeatCfgIds.has(cfg.id))
          .map((cfg) => {
            const pending = withProject(
              {
                id: getRepeatableTaskId(cfg.id, plan.dayStr),
                title: cfg.title as string,
                isDone: false,
                isPending: true,
              },
              cfg.projectId,
            );
            if (isValidSplitTime(cfg.startTime)) {
              pending.startsAt = getRepeatDueWithTime(
                cfg.startTime,
                planDayNoon,
                startOfNextDayDiffMs,
              );
              // The repeat's own estimate, so it doesn't turn late before the created task.
              if (cfg.defaultEstimate && cfg.defaultEstimate > 0) {
                pending.durationMs = cfg.defaultEstimate;
              }
            }
            return pending;
          }),
      ];
      return {
        dayStr: plan.dayStr,
        validUntil: getWidgetValidUntil(plan.dayStr, startOfNextDayDiffMs),
        tasks: [
          // As on Today, open tasks (including upcoming repeats) get the first rows,
          // the timed ones before the others: native lists them on top, so the cut
          // must not take them first.
          ...open.filter((task) => task.startsAt !== undefined),
          ...open.filter((task) => task.startsAt === undefined),
          ...sortDoneTasksByDoneDate(dayTasks.filter((task) => task.isDone)).map(
            toPlanDayTask,
          ),
        ].slice(0, MAX_WIDGET_TODAY_TASKS),
        ...(open.length > MAX_WIDGET_TODAY_TASKS && { hasMore: true as const }),
      };
    });

    return {
      v: 1,
      dayStr,
      validUntil: getWidgetValidUntil(dayStr, startOfNextDayDiffMs),
      tasks,
      projectColors,
      currentTask: buildLocalCurrentTask(currentTaskId, taskEntities),
      projects,
      nextDays,
      tags: widgetTags,
      overdue: overdue.tasks,
      ...(overdue.hasMore && { overdueHasMore: true as const }),
    };
  },
);
