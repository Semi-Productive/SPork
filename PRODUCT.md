# Product

<!-- impeccable:product-schema 1 -->

Product facts for SPork design work, confirmed with the maintainer in December 2026. It covers the app at the repository root, not the sync server or the other packages.

## Platform

web

One Angular app runs inside Electron on desktop and Capacitor on mobile. The Android home-screen widget is the exception: it is native code, covered by [android/PRODUCT.md](android/PRODUCT.md).

## Users

- **Primary:** SPork's maintainer, organizing their own work and life. Their daily use decides what gets built and how.
- **Secondary:** other people who run SPork from source. Nothing is built just for them, but every change should make sense to a stranger: clear labels, sane defaults, and a setting where one is needed.

## Product Purpose

SPork is a personal fork of Super Productivity, an open source to-do list, time tracker and daily planner. It exists to add what suits its maintainer's workflow while still receiving upstream's updates.

When things compete for space or attention, these three jobs come first, in no particular order:

- **Planning the day:** deciding what to do today, moving unfinished tasks, and fitting tasks around calendar events.
- **Not forgetting things:** quick capture, deadlines, reminders and recurring tasks.
- **Organizing bigger work:** projects, sub-tasks and boards, and seeing how the parts add up.

Focus sessions and time tracking still work as they do upstream, but they give way to these three. Upstream's [market position](docs/market/README.md#target) puts them at the top, so don't take its priorities as SPork's.

SPork succeeds when it handles these jobs better than upstream does for its maintainer, and upstream updates stay practical to merge.

## Positioning

SPork is all of Super Productivity, private and offline, plus changes made for one person's workflow. It can add things upstream has decided against, because it doesn't have to suit every Super Productivity user.

## Operating Context

- **Used daily on:** the Linux desktop app, the Windows desktop app and an Android phone. Check designs there first. The web version matters less.
- **Input:** keyboard and mouse on desktop, touch on the phone.
- **Distribution:** GitHub Releases for Linux, Windows and Android, built from [`spork-v*` tags](docs/spork-releases.md). None is published yet, so for now everyone builds from source. iOS comes later.
- **Upstream:** SPork follows Super Productivity closely, and every upstream file it edits can conflict on the next merge.

## Capabilities and Constraints

**Today:** SPork works the same as upstream, except:

- It has its own identity, and its feedback links and update check point to SPork. Its Windows app doesn't update itself.
- A new install starts on the Korea theme, in dark mode, with the donate page off.
- The Android widget hides completed tasks, and a task added with its "+" (title, date, time, reminder, repeat, project, tags and priority) can be ticked off before the app runs.
- Ticking a task on the Android widget stops its reminders, even before the app runs.
- Today widgets on Android list once-a-day habits, which can be ticked off and hidden per habit or globally.
- Today widgets on Android also list up to three overdue tasks, which can be ticked off like any task.

**Ideas, not commitments.** Don't design around these until the maintainer confirms them:

| Idea                          | What the app does now                                                                                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roll unfinished tasks over    | Today lists them under **From previous days**, with an **Add to Today** button ([details](docs/wiki/4.01-The-Today-View.md))                                                                                                              |
| Make urgent deadlines obvious | A deadline is separate from the planned date. Until the day it is due, the Planner and Schedule only show a flag ([details](docs/wiki/4.12-Scheduled-Tasks.md))                                                                           |
| Better Android widget         | Shows up to 20 tasks from Today, Overdue, Inbox, a project or a tag, which can be ticked off, and adds tasks with a date, time, reminder, repeat, project, tags and priority from its "+" ([details](docs/android-home-screen-widget.md)) |
| Habit tracking                | A Habits page with simple counters, and habits on Android Today widgets. Upstream [won't go further](docs/market/README.md#target)                                                                                                        |

**Constraints:**

- **Small, targeted changes are the default.** Prefer new files, plugins and theme tokens to editing upstream's screens. A larger change is allowed when a small one can't achieve what's wanted, and the reason must be documented.
- **Themes must keep working.** The app ships with many themes and accepts custom ones, so new UI follows the [theming contract](docs/theming-contract.md).
- **Sub-tasks go one level deep.** Project folders can nest, but only for navigation.
- **Synced data is shared.** Changes to it must follow the [sync rules](docs/sync-and-op-log/contributor-sync-model.md).

**Terminology:** keep upstream's words. A _scheduled_ or _planned_ date is when you intend to work on a task; a _deadline_ is when it must be finished.

## Brand Commitments

- The fork is called **SPork** ("SP + fork").
- The app has its own name, icon (a glowing red-to-blue check mark that ends in a spork, on a dark navy tile) and app ID, so it can be installed next to the official app. Many texts inside the app, and the iOS project, still say Super Productivity.
- SPork is not affiliated with or endorsed by Super Productivity, and must not suggest otherwise. Credit to the original project stays.

## Evidence on Hand

- **Demo data:** [`e2e/store-screenshots/seed/`](e2e/store-screenshots/seed/) holds realistic tasks and projects for screenshots and mockups.
- **Product footage:** [`docs/screens/reel.gif`](docs/screens/reel.gif) shows capture, planning and focus.
- **Icons:** [`build/spork-icon.png`](build/spork-icon.png) is SPork's icon. [`src/assets/icons/`](src/assets/icons/) holds the sizes made from it, Super Productivity's tick, which the app still shows in places, and the integration logos.
- **Competitors:** upstream's [market scorecard](docs/market/scorecard.md) compares Super Productivity with other apps. It is a dated snapshot and doesn't cover SPork.

SPork has no user research, usage data, testimonials or press. Don't invent any, and don't present Super Productivity's as SPork's.

## Product Principles

1. **Privacy and offline use are not negotiable.** No tracking, no account, and data stays on the device unless the user turns on something that sends it.
2. **Planning, remembering and organizing come first** when features compete.
3. **Make the smallest change that does the job.** Go bigger only for a documented reason.
4. **Upstream's other principles are defaults, not rules.** Avoiding feature creep, less noise, keyboard-first and one calm default ([full list](AGENTS.md#product-principles)) apply unless the maintainer's needs call for something else.
5. **A stranger should understand it.** Build for the maintainer, but label and default it for anyone.

## Accessibility & Inclusion

No formal standard has been chosen. Keep what the app already does:

- Frequent actions can be reached by keyboard, with a [visible focus ring](docs/styling-guide.md#focus-ring).
- Animations can be switched off in the settings, and the system's reduced-motion preference is respected in several places.
- The widget's checkboxes are labelled for screen readers and 48×48dp.
