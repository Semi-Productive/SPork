/**
 * Contract for the `widget_data` blob consumed by the native home screen
 * widgets. The native readers are
 * `android/app/src/main/java/com/superproductivity/superproductivity/widget/WidgetData.kt`
 * (blob stored in the Android KeyValStore) and
 * `ios/App/SupWidget/WidgetData.swift` (blob stored in the App Group
 * UserDefaults) — keep all ends in sync. Bump `v` on breaking changes; the
 * native sides render unknown versions as an empty widget instead of
 * mis-parsing them.
 *
 * Angular is the ONLY writer of this blob. Pending widget done-taps are overlaid
 * natively at render time from the platform's done queue, never written into
 * the blob.
 */
export const WIDGET_DATA_KEY = 'widget_data';

export interface WidgetTask {
  id: string;
  title: string;
  isDone: boolean;
  // omitted (not null) when the task has no project — org.json's optString maps
  // JSON null to the literal string "null"
  projectId?: string;
  /**
   * Only in `nextDays`: a recurring task due that day that does not exist yet — the
   * app creates it on its first run that day. The `id` is the one a task linked to
   * its series gets and only keys the row. Native lists it like a pending quick
   * add: there is no task to toggle, so its checkbox opens the app.
   */
  isPending?: true;
  /**
   * Epoch ms: the task's own `dueWithTime`, set only when it falls on this list's
   * day. Only on the `tasks` and `timedSubTasks` of Today and of each next day;
   * native treats a row without it as untimed.
   */
  startsAt?: number;
  /**
   * The time estimate in ms, when set; only next to `startsAt`. Native uses it to
   * tell when a timed row is late. A parent sends the sum of its subtasks' estimates,
   * done ones included, a pending row its repeat's default estimate.
   */
  durationMs?: number;
  /**
   * SPork. On a subtask row that has `startsAt`: the title of the row it sits under
   * (the middle task for a sub-subtask), shown natively as "Parent › Subtask".
   */
  parentTitle?: string;
}

/**
 * One calendar event as a Today widget lists it, Android only. Upstream's #12237 names
 * this type without fields; these are SPork's. Never put events into `tasks`: an old
 * reader would draw them as tasks with a checkbox.
 */
export interface WidgetEvent {
  /** Provider id plus the app's event id. Keys rows and tests only. */
  id: string;
  title: string;
  /** Epoch ms. */
  startsAt: number;
  /** ms; the row hides at startsAt + durationMs. Ignored for all-day events. */
  durationMs: number;
  /**
   * SPork. Listed for the whole logical day, at the top. Set for all-day events and
   * for timed events of 24 h or more, which native can't infer.
   */
  isAllDay?: true;
  /** #rrggbb; omitted when the calendar's colour has no such form. */
  color?: string;
  /** SPork. The event's http(s) link, opened on a row tap. */
  url?: string;
}

/** One habit as a widget lists it. */
export interface WidgetHabit {
  id: string;
  title: string;
  /** countOnDay[dayStr] > 0 for the day of the list this habit is in. */
  isDone: boolean;
}

/** What the device already knows about one day after the snapshot's own. */
export interface WidgetDay {
  /**
   * Like WidgetData.dayStr: a label, and the day a habit tick on this entry's rows
   * names. Native picks the entry by `validUntil`, never by this.
   */
  dayStr: string;
  /** The end of this day; same rule as WidgetData.validUntil. */
  validUntil: number;
  tasks: WidgetTask[];
  /** Same as WidgetProject.hasMore. */
  hasMore?: true;
  /**
   * SPork, Android only. That day's timed subtasks, at any depth, whose parent is on
   * the day's list: they have no row of their own in `tasks`. Done ones are included
   * for the tap grace. Each carries `startsAt` and `parentTitle`.
   */
  timedSubTasks?: WidgetTask[];
  /** #12237, Android only. That day's events, sorted by start, at most 50. */
  events?: WidgetEvent[];
  /** Habits listed on this day; same rules as WidgetData.habits. */
  habits?: WidgetHabit[];
  /**
   * Android only. Open tasks due before this day (the app's overdue rule with the
   * start-of-next-day offset), oldest first, at most 20: the day-change twin of the
   * root's `overdue`, but with no recently done tasks for the tap grace, and without
   * the instances the app's first run that day would delete ("skip overdue" repeats).
   * Missing in snapshots from older apps; native then falls back to the root's list.
   */
  overdue?: WidgetTask[];
  /** WidgetProject.hasMore for this day's `overdue`. */
  overdueHasMore?: true;
}

export interface WidgetCurrentTask {
  id: string;
  title: string;
  // omitted (not null) when the task has no project — see WidgetTask.projectId
  projectId?: string;
  /** Human-readable device currently tracking this task, e.g. 'Desktop', 'Android'. */
  deviceLabel: string;
  /** True when tracked on this device; false when tracked remotely (SuperSync presence). */
  isLocal: boolean;
  /**
   * Epoch ms after which native must stop showing this as live. Set only for remote
   * sessions (`receivedAt + PRESENCE_STALE_AFTER_MS`): the JS staleness ticker cannot
   * run once Android reclaims the process, so the native widget enforces it itself.
   */
  expiresAt?: number;
}

/** A project or tag that can be selected by an individual home-screen widget. */
export interface WidgetProject {
  id: string;
  title: string;
  /**
   * Up to 20 open tasks (a project's list, then its backlog; a tag's list) plus
   * the 5 most recently done, all in stored order. The done ones serve only the native
   * five-second grace after a widget checkbox tap.
   */
  tasks: WidgetTask[];
  /**
   * Open tasks were left out of `tasks`, so the widget says that the list goes on. A
   * marker rather than something native derives from the length: tasks checked while
   * the app is closed shorten the list, but the left-out ones are still there.
   */
  hasMore?: true;
}

/**
 * Android only. What the widget's quick add sheet needs from the app's settings, and
 * missing in a blob from an older app (native then falls back to Monday, AtStart and
 * no default project). The start-of-day offset is not here: native has its own copy.
 */
export interface WidgetQuickAddConfig {
  /** `Date.getDay()` numbering: 0 is Sunday. */
  firstDayOfWeek: number;
  /** A `TaskReminderOptionId`: the reminder a quick add with a time gets by default. */
  defaultRemindOption: string;
  /** Sent with its title: a hidden default project is not among `projects`. */
  defaultProject: { id: string; title: string };
}

export interface WidgetData {
  v: 1;
  /**
   * The logical day (YYYY-MM-DD) this snapshot was computed for, shown in the header
   * once the snapshot expires. On Android it is also the day a habit tick on this
   * snapshot's rows names (`habitId|dayStr` in the queue); native compares that key
   * as a string only. It also bounds the pending quick adds a Today widget lists
   * (a picked day on or before it, again a string comparison). Never compare it natively to derive staleness; that is
   * `validUntil`'s job. Parsing it wrong yields a wrong label; the verdict stays
   * correct.
   */
  dayStr: string;
  /**
   * THE VERDICT — epoch ms at which this snapshot stops describing "today", i.e. the
   * end of `dayStr` including the user's start-of-next-day offset. Native's whole
   * staleness check is `now >= validUntil`; no platform re-derives the app's calendar
   * rules.
   *
   * Why the app ships the decision rather than its inputs: native cannot recompute
   * today's list anyway — it only exists once Angular has run its day-change effects
   * (repeat instances get materialized, overdue carried over), so with the process
   * dead across midnight the blob is simply yesterday's, and the widget's only honest
   * move is to say so. Shipping the boundary instant keeps that judgement in one
   * language instead of mirroring `getDbDateStr` semantics into Kotlin, then Swift.
   * `nextDays` now covers the days right after it the same way: lists and boundaries
   * computed here, so "say so" is left for when those run out.
   *
   * Tradeoff: this freezes the writer's timezone, because the boundary is resolved in
   * whatever zone the device was in at push time. Fly west and the snapshot expires
   * early — a false "outdated", the fail-safe direction; fly east and it expires late,
   * briefly reproducing #9098 for the delta. Note the device timezone is NOT a selector
   * input, so a bare push after landing reuses the memoized boundary: it is recomputed
   * only when one of the selector's own inputs changes (today's task ids, a task, a
   * project, todayStr, or the offset) — or on a restart. Travelling alone does not do
   * it, and neither does unrelated state churn. (#9098)
   */
  validUntil: number;
  tasks: WidgetTask[];
  /** SPork, Android only. Today's timed subtasks; same rules as on WidgetDay. */
  timedSubTasks?: WidgetTask[];
  /** #12237, Android only. Today's events, sorted by start, at most 50. */
  events?: WidgetEvent[];
  /**
   * SPork, Android only. Epoch ms of the oldest of the calendars' last successful
   * fetches, so native can say how old `events` are. Missing without a calendar. It
   * alone doesn't cause a write, except on pause.
   */
  eventsAsOf?: number;
  projectColors: { [projectId: string]: string };
  /**
   * The task currently being tracked — on this device, or (SuperSync only) on a
   * remote one via tracking-presence — or null when nothing is tracked. Not
   * necessarily one of `tasks`: a remote device may track a task not scheduled
   * for today.
   */
  currentTask: WidgetCurrentTask | null;
  /**
   * Projects a widget instance can be pointed at. An old persisted v:1 snapshot may
   * lack this additive field. Native treats a missing project selection or
   * unavailable project as the `tasks` list.
   */
  projects: WidgetProject[];
  /**
   * The Today list of each of the next days, in order, as far as this device knows
   * it now: tasks already planned for that day plus the recurring tasks due then.
   * Once `validUntil` has passed, a Today widget shows the entry covering the
   * current time instead of calling the snapshot outdated — the app does not have
   * to run for a day change (#11944). Still nothing native computes: each entry
   * carries its own boundary. Past the last entry the snapshot is outdated as
   * before. An old persisted v:1 snapshot may lack this additive field.
   */
  nextDays: WidgetDay[];
  /**
   * Tags a widget instance can be pointed at, same list rules as `projects`. An old
   * persisted v:1 snapshot may lack this additive field; native then treats a tag
   * selection like an unavailable project.
   */
  tags: WidgetProject[];
  /**
   * Tasks due before the logical today (the app's overdue rule, start-of-next-day
   * offset included), oldest first, with `projects`' open/done rules. Computed at
   * push time like everything else. On Android each next day carries its own list
   * (`WidgetDay.overdue`), so a task that becomes overdue at a day boundary is listed
   * with the app closed; elsewhere it appears after the app's next push. May be
   * missing like `tags`.
   */
  overdue: WidgetTask[];
  /** WidgetProject.hasMore for `overdue`. */
  overdueHasMore?: true;
  /**
   * Android only. The habits a Today widget lists for `dayStr`, in the Habits page
   * order. Missing when habits are off for the widget (Habits or "Habits on the widget"
   * switched off), and in snapshots from older apps. Done habits stay in the list;
   * native hides them (except during the grace after a widget tap).
   */
  habits?: WidgetHabit[];
  /** Android only. See WidgetQuickAddConfig. */
  quickAdd?: WidgetQuickAddConfig;
  /**
   * Android with SuperSync only: the server sequence number up to which this
   * snapshot contains other devices' changes. The background worker keeps the later
   * ones and native lays them over the lists until a newer snapshot arrives
   * (RemoteTaskChanges.kt). Without the field nothing is laid over them.
   */
  syncedSeq?: number;
}
