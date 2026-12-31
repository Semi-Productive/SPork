# Android home-screen widget

> **Status:** Maintained
>
> **Last verified:** 2026-12-31

The widget lists tasks from the app's last snapshot of Today (up to 30 rows),
or of Overdue, Inbox, one selected active project, or one tag (up to 20 rows),
and lets the user check them off. When open tasks are left out, a last row says so and opens
the list in the app.
It is a native projection of Angular state, not an independent task or calendar
engine.

Android's configuration screen opens when adding a widget. It can select Today
(the default), Overdue, Inbox, an unarchived, visible project, or a tag
(shown as `#title`) for each widget. On
launchers that support reconfiguration, the selection can be changed later
from the launcher's widget settings. These selections do not change the app's
default start page. The other choices come from the most recent Angular
snapshot, so the picker can show only Today until the app has been opened once.
A selection is one string per widget (`WidgetSource`): a bare id is a project,
as stored before tags existed, `tag:<id>` a tag, `view:overdue` Overdue.

A Today widget's setup has a second step, "Tapping an event": open the event (the
default), Today or Schedule (see the event taps below). Leaving the step keeps
what the widget had. Other sources save and close on the first tap, and
reconfiguring shows both steps again.

Selections are device-local and excluded from Android backup and device
transfer because launcher widget IDs are not stable across restoration. A
widget whose selected project is deleted, archived, or hidden falls back to
Today; so does a deleted tag, or a tag or Overdue selection on a snapshot
pushed before those lists existed. The stored selection is retained, so making an archived or hidden
project available again restores it.

A screen reader announces each row's checkbox with the task title and what a
tap does (mark done, mark not done, or, for a recurring task the app has yet to
create, open the app), decided by `WidgetData.checkboxActionFor`, which also
picks the tap's intent. Rows are at least 48dp high, so the checkbox and the
header's "+" are 48×48dp touch targets. Such a recurring task (a row of a coming
day, see [Day and freshness semantics](#day-and-freshness-semantics)) shows an
open-in-app icon instead of the checkbox, because there is nothing to check off
yet. A quick add the app has not imported yet has a checkbox like any task.

While a task is tracked, a row above the list names it. A widget too low for that
row and one whole task row (about 152dp, more with larger text) leaves it out. The
height is the launcher's portrait height, so in landscape the row can still crowd
out the list.

Tapping a widget's header or a row opens its list in the app: the project or
tag, or Today. An Overdue widget opens Today, whose overdue panel lists the same
tasks (plus missed deadlines). A Today widget opens Today through the `com.super-productivity.app://today`
URL, like the launcher shortcut, so it does not depend on the configured start
page. A recurring task's open-in-app icon opens the same list, where the app
creates the task.

Every widget lists open tasks only. Project widgets list the project list
followed by the backlog, up to the 20-row limit. Tag widgets list the tag's open
tasks in its order. Overdue widgets list open tasks whose `dueDay`/`dueWithTime`
is before the logical today (`selectOverdueTasks`, start-of-next-day offset
included), oldest first. Like everything else in the snapshot it is computed at
push time; on Android the next days carry their own overdue lists (see below), so
a task that becomes overdue at a day boundary is listed with the app closed, and
on iOS it is listed after the next push. A task checked on the widget stays listed, checked, for
five seconds, so the tap is confirmed and a second tap undoes it; then the row
goes, whether or not the app is running. The five seconds count from the local
tap time in `WidgetDoneQueue`, never from a synced `doneOn`, which carries
another device's clock. Tasks completed elsewhere are not listed.
`WidgetData.isListed` applies this rule to every list. For the five seconds,
Angular adds the five most recently done tasks of each project, tag and the
snapshot's own Overdue list in their place (the next days' overdue lists hold
open tasks only); they do not count against the open rows. Today's
list, and each next day's, has its done tasks after the open ones, and the widget
keeps no row positions of its own. So on a Today widget, when the app is running
it applies the tap and pushes within about half a second, and the checked row
moves below the open tasks for the rest of its five seconds; it drops out of the
widget's rows when pending quick adds and open tasks fill them. An alarm (or, without
exact-alarm access, an in-process timer backed by an inexact alarm) re-renders
the widget when the five seconds end.

A project or tag tap (a tag as `tag:<id>`) is handed to Angular through a pending entry in
`task_list_widget`. It expires after a minute, because Android can block a row
tap's background activity launch without reporting it; the entry must not make
a much later app start jump into the project. Reopening the app from recents, or
the relaunch after a package update, does not repeat the navigation.

A tap on an event opens its page (the event's `url`, http or https only) in the
calendar app where one takes it, else in the browser, and opens Today for an
event without a link or when no app opens it. A widget can instead open Today or
Schedule for every event: the choice is stored per widget as
`event_tap_<appWidgetId>` in `task_list_widget` (`event`, `today` or `schedule`;
`event` when missing), outside sync and backup. Schedule opens on today, or stays
on the day it shows when it is already open. Where the scheduler is off, Today
opens instead.

The widget's events are the app's last push. Opening the app fetches them again
when a poll is overdue. After a cold start the app keeps a calendar's last pushed
events of each day until that calendar's first fetch has come back, or for at most
two minutes in the foreground. When the fetch fails, the widget lists the events
the app has cached for that calendar, as the app itself does. A fetch that changes
nothing doesn't rewrite the snapshot.

A Today widget says "Events as of 18:40" under its header once its calendar
events are more than 12 hours old, with the weekday when that wasn't today, or
the date from an hour short of six days on (a week with a clock change can be an
hour short). A widget too low for the line and one whole task row leaves the line
out. The age is that of the calendar whose last successful fetch is the oldest
(`eventsAsOf` in the snapshot). Tapping the line opens the app, which refreshes.
The line is gone once the snapshot has expired, and without a calendar.

## Contract and ownership

- Angular's `WidgetDataService` is the only writer of the `widget_data` JSON
  snapshot, including the projected task lists for selectable projects. The
  TypeScript contract is
  `src/app/features/widget/widget-data.model.ts`.
- Kotlin parses the versioned `v: 1` shape in
  `android/app/src/main/java/com/superproductivity/superproductivity/widget/WidgetData.kt`.
  Unknown versions fail closed to an empty list. Until there is a snapshot it can
  read, the widget asks to open the app instead of saying "No tasks".
- Angular cuts every list except the snapshot's own Today to 20 open tasks (30
  for a next day's Today list, its timed tasks kept first) and then sets `hasMore`
  on it (`overdueHasMore` for Overdue). Native cannot derive
  this from the length: tasks checked while the app is closed shorten the list.
- Native checkbox taps write only to `WidgetDoneQueue`. The renderer overlays
  queued target states immediately; Angular later drains, deduplicates, and
  applies those intents. Native code must never rewrite the snapshot.
- A tap to done also silences the task's reminders until Angular applies it:
  the tap dismisses the task's posted reminder notifications
  (`dismissReminderNotificationsForTask`), and `ReminderAlarmReceiver` drops
  any alarm of the task (reminder, deadline or due date) that fires while the
  queue holds the task as done (`isReminderForWidgetDoneTask`, in
  `WidgetTickReminders.kt`). The tap cancels no alarm, so after an undo within
  the five seconds later reminders still ring. A dismissed notification does
  not come back, nor does an alarm that fired within those five seconds.
- Changes from other devices are a second overlay (see
  [Changes from other devices](#changes-from-other-devices)). They too never
  touch the snapshot, the op log, or app state.
- Per-widget project selections and pending project navigation live in
  `task_list_widget` SharedPreferences. This file must remain excluded from
  Android backup and device transfer unless widget-ID remapping is implemented.
- Keep the explicit-component PendingIntents and the receiver's
  `BIND_APPWIDGET` permission; external apps must not be able to complete
  tasks. Leaving the click actions out of the intent filter is not enough: a
  filter does not stop an explicit intent.
- The header's "+" opens `QuickAddSheetActivity`, a sheet docked above the
  keyboard (600 dp wide at most) with the title field and four chips: Date,
  Project, Tags and Priority. Add writes the title and the chosen `picks` to
  `CaptureInbox` (like a share) and finishes. Angular imports it on its next
  start or resume as one `addTask` with short syntax applied, and what the title
  types wins over a chip. The chips start from the widget that opened the sheet
  (`QuickAddSheetRules.startingPicks`, using the snapshot's lists): Today widget,
  Today; project widget, that project with no date; tag widget, that tag with
  no date; Overdue widget, Today. A widget not listed falls back to Today, and
  so does a snapshot without lists (the Project chip then says "Default
  project"). The Project list includes the hidden default project. A picked
  project deleted or archived before the import falls back to the default
  project (see the import below). Like checkbox
  taps, it never touches the snapshot: the renderer lists not-yet-imported
  captures above the snapshot rows (`WidgetData.withPendingCaptures`, raw
  title), each only on widgets showing its target (see the routing below). The
  Date dialog offers Today, Tomorrow, Next week, Next month, a calendar, a
  time, a reminder and a repeat, and No date. Changes apply as they are made.
  A time or a repeat picked without a day sets today; No date clears the day,
  time, reminder and repeat. While a repeat is picked the reminder lists no
  lead over 1 hour (#11816), and a longer one becomes 1 hour. The rules are
  `QuickAddDateRules`; they write the `time`, `remindOption` and `repeat`
  picks. `QuickAddActivity`, the old title-only dialog, stays in the manifest
  for widgets drawn before the update.
- The capture id becomes the task id, so a not-yet-imported quick add's
  checkbox works like any other: the tap goes to `WidgetDoneQueue`, and the row
  is overlaid, kept and dropped by the same rules as a snapshot row. Angular's
  drain holds a target whose task does not exist while the inbox still lists
  its capture, neither applying nor acknowledging it
  (`getDeliverableDoneTargets` in `widget.effects.ts`). Every import run ends
  with a drain request, which applies the tap as its own `setDone`: checking
  off a quick add before the import writes two ops, the `addTask` and the
  `setDone`, and checking it and unchecking it again writes only the `addTask`.
  If the app stops before that drain, the next start's drain applies the tap.
  Once neither the capture nor its task exists (the task was deleted first), the
  target is acknowledged and dropped like a tap on any deleted task.
- A capture may carry a `picks` object next to `projectId`: `day`
  (`YYYY-MM-DD`), `time` (`HH:MM`), `remindOption`, `repeat` (one of the
  app's eight presets, never custom), `tagIds` and `priority` (1 Low, 2
  Medium, 3 High). The new sheet writes it on every capture, possibly
  as `{}` (No date, nothing picked); a capture without it is an old title-only
  capture and is imported as before. Unset fields are left out, never written
  as null. `day` is a logical day and `time` its clock time; the import converts
  them with the offset in force at import, not the one at capture.
- The import applies picks like the add bar's submit, through
  `src/app/features/android/quick-add-capture.ts`. What the title types wins for
  date and time (a time alone keeps a picked day after the day it was
  typed, otherwise it takes the next such time), project and priority. Typed and picked tags are
  combined, never `TODAY`. No date is honoured, also in the Today context. The
  picked reminder option, else the default, goes on the final time, whether
  picked or typed; a task without a time gets none, nor does one whose time had
  already passed when it was captured. A timed task that does not
  repeat is then scheduled with `scheduleTaskWithTime`, as the add bar does. That
  changes nothing in the task, but a calendar's auto time block and the
  "Scheduled" snack follow that action, not `addTask`. A picked project that is
  gone or archived falls back to the default project, or the Inbox when that is
  gone too, and keeps the picked day; a picked tag that is gone is dropped. Picks that fail to parse are dropped
  one by one. A repeat comes from what the title types (a preset or an
  interval such as `@every 3 days`), else from the pick. The import builds the
  repeat config as the add bar does, anchored on the final day, and dispatches
  it with the task in the same import. A repeating task gets no reminder of its
  own: the config carries it. A timed repeat whose day has already passed is
  imported on that day unchanged; the app's own repeat rule then moves it to
  today at its time. An untimed one stays overdue on its day. When an upstream
  merge touches the add bar's submit code, compare it with that file.
- A rotation keeps the sheet open as it was, an open picker included. A
  dark-mode switch keeps the title and the picks, but closes an open picker.
  Leaving it without Add or Cancel (another app, back, a tap outside) keeps the
  typed title, the project and every pick in
  `QuickAddDraft` (`quick-add-draft.json`, a file outside backups, written
  atomically), and the next "+" restores them in place of that widget's starting
  picks. Picks alone are kept when they differ from the starting picks of the
  widget it was opened from. There is one draft for all widgets, and it goes
  where that "+" goes. On restore, tags the snapshot no longer lists are dropped
  and an unlisted project is reset to the default project; a day that has
  passed becomes today (no earlier day can be picked), except with a repeat,
  whose weekday or date is anchored on it. Add with an empty title leaves the
  sheet like Home, so only Cancel discards a draft. A draft file that cannot be
  read counts as no draft. A text-only
  `quick-add-draft.txt` from an older build reads as a draft without picks and is
  deleted on the next save. The old text-only dialog keeps writing text-only
  drafts.
- Android only: the snapshot may carry `habits` (and `habits` on each `nextDays`
  entry): `{ id, title, isDone }` for the habits a Today widget lists that day.
  The field is missing when habits are off for the widget (Habits or "Habits on
  the widget" switched off) and in snapshots from older apps; older APKs ignore
  it. iOS pushes the plain widget data without it.
- Android only: the snapshot may carry `quickAdd`
  (`WidgetQuickAddConfig`): `firstDayOfWeek` (0 is Sunday), `defaultRemindOption`
  (a `TaskReminderOptionId`) and `defaultProject` (`{ id, title }`, sent with its
  title because a hidden default project is not among the listed projects).
  `QuickAddConfig` reads it with defaults: Monday, `AtStart`, also for an
  unknown option id, and no default project. It is missing in a snapshot from
  an older app, and older APKs ignore it. The start-of-day offset is not part of
  it; see [Day and freshness semantics](#day-and-freshness-semantics).
- A not-yet-imported quick add with `picks` is listed by those picks
  (`PendingQuickAddRouting`), following where the import files the task: a Today
  widget lists it when a day is picked and that day is on or before the widget's
  day, a project widget when its `projectId` is the widget's project, a tag
  widget when the picked `tagIds` include the tag, an Overdue widget never. A
  capture without `picks` keeps the old routing.
- A Today widget lists its rows in this order: pending quick adds, habits, the
  overdue block, all-day events, the timed events, tasks and subtasks, the
  untimed tasks, then the "more tasks" row. Project, tag and Overdue widgets
  list no habits, no overdue block and no events. A snapshot past its last pushed
  day shows no habit rows.
- A timed task carries `startsAt` (epoch ms) and, when it has a time estimate,
  `durationMs`; both are optional, and a snapshot from an older app has neither.
  A parent's `durationMs` is the sum of its subtasks' estimates, done ones
  included, as its own estimate is only the work they have left.
  A Today widget lists timed tasks by start, then end (the start without a
  duration), then title, then id, and keeps the snapshot's order for the others
  (`WidgetAgenda.agendaRows`). Only these timed rows show a time, on a second
  line under the title in the phone's 12 or 24-hour format. Quick add, habit and
  overdue rows, and project, tag and Overdue widgets, show none.
- Android only: the snapshot may carry `timedSubTasks` (and `timedSubTasks` on
  each `nextDays` entry): the day's timed subtasks, at any depth, whose parent is
  on that day's list, done ones included. A Today widget gives each its own row
  among the timed tasks, "Parent › Subtask", from the row's `parentTitle` (the
  middle task for a sub-subtask). A timed subtask whose parent is not listed is
  in `tasks`, with `parentTitle` too. They tick through the done queue like any
  task row, with the same five-second grace.
- Android only: the snapshot may carry `events` (and `events` on each
  `nextDays` entry): that day's calendar events as the app shows them, so hiding
  a calendar in Schedule's legend also hides it on the widget, on this device.
  Each has `id`, `title`, `startsAt` (epoch ms) and `durationMs`, and optionally
  `isAllDay`, `color` (`#rrggbb`) and `url`; the app sends at most 50 a day. An event
  row has the calendar colour as a bar, no checkbox, and "All day", "09:00–09:30"
  ("09:00" for one without a length) or "Now · until 09:30". All-day events come
  first; the others are merged with timed tasks by start, events first at the
  same start. An event leaves at its
  end. A tap follows the widget's choice (above). An expired snapshot lists no
  events. They are as fresh as the app's last push.
- A timed task is late after its start plus `durationMs`, or at its start without
  one. A late row's time line reads "09:00 · late" in the warning colour, and the
  row has an edge on its left (`WidgetAgenda.isLate`). Done tasks and the tracked
  task (`currentTask`) are never late, and nothing is once the snapshot has
  expired; it lists no timed subtasks then either. The mark changes when the
  widget redraws.
- While a Today widget exists, the provider redraws at its next boundary without
  the app (`WidgetAgenda.nextRenderAt`): an event starting or ending, a timed
  task turning late, the "Events as of" line appearing or getting its weekday or
  date, the end of the logical day, or the tracking row's `expiresAt`. It keeps one
  non-waking `RTC` alarm, re-armed after every redraw: exact when exact alarms are allowed,
  otherwise within a 10-minute window. While the app process lives, a timer also
  covers a boundary less than 15 minutes away. A clock or time zone change
  redraws and re-arms too.
- Quick adds, habits, overdue rows, events and tasks share a cap of 30 rows on a
  Today widget. The "Overdue" label and the "more" rows do not count.
- The overdue block is an "Overdue" label, up to three overdue tasks of the
  active day (the same per-day list an Overdue widget reads, so a task left open
  at midnight shows up with the app closed) and, when more are open, "More
  overdue in the app". A past-last-day Today widget reads the root's overdue
  list, like its tasks. The label shows only when at least one overdue row fits
  in the 30-row cap shared with quick adds, habits and tasks; when they use
  it up, the block is left out and "More tasks in the app" covers it. Overdue
  rows tick through the task done queue like any task row, with the same
  five-second grace, and tapping the label or the "more" row opens Today.
- Habit taps never touch the snapshot either. A tap writes
  `{habitId|dayStr: isDone}` to `WidgetHabitQueue` (its own prefs file,
  excluded from backup and device transfer) and the renderer overlays it. A
  ticked row leaves the list after the same five-second grace; a second tap
  within it undoes the tick. Each row carries the day it was drawn for: a tap
  whose day is no longer the snapshot's current day (the widget sat unrefreshed
  past midnight) queues nothing and only redraws. The check is a string
  comparison; native does no date math.
- Angular applies queued habit ticks (`widget-habit.effects.ts`) at cold start
  after the first sync and on resume, once the sync window is closed; never on
  the "drain now" signal, which can arrive late and would beat edits made
  elsewhere. It peeks the queue, applies one `setSimpleCounterCounterForDate`
  per change (deleted, disabled, non-qualifying and no-op entries are skipped),
  flushes the op writes, pushes the snapshot, then acknowledges the read, so
  skipped entries clear from the widget too. A read applied but not
  acknowledged is remembered in memory and not applied twice.

The serializer and Kotlin parser are locked to the same golden shape by
`widget.selectors.spec.ts` and `WidgetDataTest.kt`. Update both ends and
both tests when the contract changes.

## Day and freshness semantics

Angular supplies `dayStr` and `validUntil`. Native code judges staleness only as
`now >= validUntil`; it must not reproduce logical-day offsets, recurring-task
materialization, overdue carry-over, or virtual `TODAY_TAG` membership. `dayStr`
is a label and, on Android, the day a habit tick names; native compares it as a
string and never uses it for staleness. The one other use is the pending quick
adds a Today widget lists: a capture whose picked day is "on or before" the
widget's day is listed, by comparing `YYYY-MM-DD` strings, which is still no
date math.

One named exception to "native does no date math": for quick add picks, native
applies the start-of-day offset it already mirrors for the
reminder worker to find the widget's day (`QuickAddDays.today`), to tell
whether the next full hour is still on it, the date dialog's default time
(`QuickAddDateRules.defaultTime`), and to turn a picked day into a time
(`QuickAddDays.dueAtMs`). It never uses it to judge the snapshot's list or
staleness.

So that a Today widget survives a day change without the app (#11944), Angular
also supplies `nextDays`: the Today list of each of the next seven days as far as
the device knows it at push time, each with its own `dayStr` and `validUntil`
(`selectAndroidWidgetNextDayPlans`). A day holds the tasks already due then
(Today's own membership rule, in the planner's order, timed tasks after them by
start time) and one row per recurring task due that day whose task is not among
them (the planner's rule for its projections). Such a row carries
`isPending` and the id the task will get; it does not exist yet, so its checkbox
opens the app, which creates it. Once the snapshot's `validUntil` has passed,
`WidgetData.activeDay` picks the first entry that has not ended, and header and
rows come from it; the header says "Today". Native still only compares `now`
with boundaries Angular wrote. Past the last entry the widget shows the
snapshot's own list again, labelled outdated. Project and Inbox widgets do not
depend on the day and ignore `nextDays`; neither do tag widgets.

An Overdue widget follows the day too. Each `nextDays` entry carries `overdue`
(and `overdueHasMore`): the tasks overdue as of that day, so a task due today is
listed from tomorrow's boundary on, with the app closed
(`selectWidgetOverdueIdsByNextDay`). Like the app's first run that day, a day's
list leaves out an open instance of a "skip overdue" recurring task once that
task is due again on a next day up to it, unless the instance has time spent or
subtask progress (`selectWidgetSnapshot`); the app's cleanup also keeps an
instance the user edited, which the forecast cannot tell and hides until the app
runs. `WidgetData.overdueDay` picks the entry like
`activeDay`; an entry without the field (a snapshot from an older app) falls back
to the root's list, and once outdated the widget keeps the last entry that has
one. `WidgetDay.dayStr` still never decides staleness.

The next days are a forecast of each day's first run, not a replay of it:
recurring tasks set to wait for completion are left out, a recurring task missed
on a day the app did not run is not carried to the next, and the order can
differ from what the app settles on. The app's next push replaces it.

The widget reflects the last state produced while the app was able to run. When
the process is dead it cannot create a new day's recurring tasks. Its 30-minute platform refresh is inexact and may be
deferred by Doze, so the move to a new day can lag its boundary by that much. A
pre-`validUntil` snapshot cannot be classified as stale until the widget
re-renders.

## Reminder before the import

A quick add with a time and a reminder can ring before the app imports it. The
sheet decides when it saves the capture (`QuickAddSheetActivity.save`, with the
pure rules in `QuickAddReminder`):

- It arms only when reminders are on, notifications are allowed and the trigger
  is still in the future. The capture then stores the time as `earlyReminderAt`.
- The alarm is a `QUICK_ADD` reminder under the capture's notification id
  (`generateNotificationId(captureId)`), so the app can find it again.
- A `QUICK_ADD` notification has no Done or Snooze action, and a tap only opens
  the app. Alarm style keeps its insistent sound and the 10-minute cap.
- With a repeat it arms only when the first instance is the picked day, and a
  lead longer than an hour is capped at an hour.
- At import, the ring stays when the task has the same future reminder and no
  repeat: the app's own reminder for the task then replaces it under the same
  id. Otherwise `createTask` cancels it before the task is added, so a new task
  reminder is never removed.
- The receiver and the alarm store are unchanged, so the ring is re-armed after a
  reboot like any other reminder.

Check these on a phone, since the JVM and E2E tests cover the decisions and not
the alarm: it rings at the picked time with the screen off, in both normal and
alarm style; a tap opens the app; with reminders off or notifications blocked
it does not ring.

## Changes from other devices

With SuperSync, `SyncReminderWorker` downloads new ops about every 15 minutes
while the app is closed, to keep reminders right. It also keeps what those ops
mean for the widget (`RemoteTaskChangeFold`), stores it in
`RemoteTaskChangeStore` in the same step as its server cursor, and redraws the
widget. `WidgetData.parse` lays it over the snapshot:

- done and not done, in every list; a done task leaves the list
- deleted and archived: the row goes
- a new due date: the row leaves Today or Overdue when it no longer belongs
  there, judged by the `dayStr` and `validUntil` Angular wrote for that list. The
  same goes for the overdue block and the timed subtasks of a Today widget, and a
  new time moves the row and its late mark
- a new title, in every list; the title in the copy of the task that other ops
  carry may be outdated, so it only names a task the snapshot lacks
- new tasks and tasks planned for the listed day, on Today only: open ones, newest
  first, below the pending quick adds; one with a time takes its place in the agenda

A pending tap on the widget wins over the done state. A row whose done state or
whole task comes from another device opens the app instead of taking a tap: the
app applies queued taps before it syncs, finds the task missing or already in the
tapped state and would drop the tap.

The worker's cursor is not the app's: it says nothing about what the snapshot
contains. So Angular writes its own position into each snapshot as `syncedSeq`,
read before the state, and native applies only ops after it. An app opened
offline therefore does not make the widget forget what the worker found, and the
overlay goes by itself once the app has synced. Without the field (no SuperSync,
or a snapshot from before it existed) nothing is laid over. A server reset and a
new login clear the store.

The fold reads only facts an op states outright. It never replays reducers, so
these wait for the app: deadlines that plan a task for today, a task dropped before
one of another day (`moveBeforeTask` names only the two tasks), archived projects,
batch changes by plugins, and full-state imports. An action type missing in
`RemoteTaskChangeFold` is ignored in the same way. `background-widget-ops.spec.ts`
pins the payloads it reads to the ones the app produces.

`planTasksForToday` carries ids only, so a planned task is left out when neither
an op nor any list of the snapshot has its title. Project and tag lists do not
get new tasks, and keep one that moved to another project or lost the tag. The app's own order returns with its next snapshot.

## Deliberate limitations

- No undo or per-task deep link.
- A widget lists open tasks only; a task checked there disappears after five
  seconds. Undo it later from the app's done list. A list whose tasks are all
  done says "No tasks"; a Today widget with nothing left says "Nothing left
  today".
- Archived projects and projects hidden from the menu are not selectable.
- Native widget chrome is English-only and uses fixed styling.
- The quick add sheet's repeat offers the app's eight presets, not Custom: set
  a custom repeat in the app afterwards. Its labels are English, with weekday
  and date names in the device language.
- Without exact-alarm access, a boundary redraw can lag by 10 minutes, longer
  under Doze. The alarm doesn't wake a sleeping device.
- A reboot drops the alarm. Launchers usually update widgets after boot, which
  re-arms it; otherwise `updatePeriodMillis` bounds the gap at 30 minutes.
- A parent whose subtask is tracked can show late: the snapshot has no parent
  ids, so only the tracked task itself is spared.
- A Today widget renders at most 30 rows, other widgets 20 tasks. The row for
  left-out tasks gives no count.
- Only the first 50 events of a day, by start, reach the widget.
- A calendar that keeps failing, or whose plugin is switched off, keeps its last
  successful fetch as the oldest, so "Events as of" stays on although the other
  calendars are fresh. The line doesn't say which calendar it is.
- The boundary redraw runs only while a Today widget exists. With only project,
  tag or Overdue widgets, a tracking row from another device can stay past its
  expiry until the next update, at most 30 minutes.
- After more than seven days without the app running, a Today widget shows the
  last snapshot's list labelled outdated.
- A reminder notification's "Done" (`ReminderDoneQueue`) is not shown on the
  widget until the app has applied it.
- Only a picked time rings before the import: native does not parse the title,
  so a time typed there (`@10:44pm`) rings only once the app has imported the
  task (YouTrack SPORK-8).
- A quick add's early reminder only opens the app and shows the raw title. It
  rings at the picked time even when typed syntax moves the time, and the import
  then cancels it. With a repeat it is cancelled at import, and the app arms the
  instance's reminder.
- With SuperSync on, the early reminder waits for one server check before it
  rings.
- Restoring a phone backup can bring back an early reminder whose capture is
  gone. It rings once and opens the app.
- Changes from other devices reach a closed app's widget with SuperSync only, and
  as late as Android runs the worker (at best every 15 minutes, less often in
  Doze). See [Android background sync improvements](long-term-plans/android-background-sync-improvements.md).

Changes should preserve the single-writer snapshot, queued-intent delivery,
logical-day boundary, and post-sync refresh invariants.
