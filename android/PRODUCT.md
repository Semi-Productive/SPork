# Product

<!-- impeccable:product-schema 1 -->

Product facts for SPork's native Android screens. Impeccable reads this file instead of the [root PRODUCT.md](../PRODUCT.md) for everything under `android/`, so the facts that matter here are repeated. If the two differ, the root file wins.

## Platform

android

This covers the screens written in Kotlin and XML: the home-screen widget, its list picker, the quick add sheet, and the screen shown when the phone's WebView can't run the app. The app itself is the Angular UI in a web view, so use the root file for that.

## Users

- **Primary:** SPork's maintainer, on their own Android phone.
- **Secondary:** other people who run SPork. Labels and defaults should make sense to a stranger.

## Product Purpose

The widget shows what needs doing, and lets you tick it off or add a task, without opening the app.

When things compete for space, SPork's three main jobs come first: **planning the day**, **not forgetting things** and **organizing bigger work**. Time tracking gives way to them.

## Operating Context

- **Use:** by touch, at a glance, on a home screen with any wallpaper.
- **App closed:** the widget often runs while the app doesn't. It then shows the last lists the app saved, and the app applies ticked and added tasks when it next runs.
- **Upstream:** the layouts and Kotlin code are upstream files, so editing them can cause conflicts on the next merge. Colors, strings and drawables can be replaced from [`app/src/spork/res/`](app/src/spork/res/) without touching upstream's files.

## Capabilities and Constraints

**Today:** a widget shows Today, or up to 20 tasks from Overdue, Inbox, a project or a tag. A Today widget lists up to 30 rows, with timed tasks in time order and the day's calendar events, and lets you choose what tapping an event opens. A widget can tick tasks off, add one with a title and a date, project, tags and priority, show the task being tracked, and (Today widgets) tick off habits and show up to three overdue tasks. A quick add with a time and a reminder rings at that time, even before the app imports it.

**Better widget:** the Today widget's agenda (the day's timed tasks and calendar events) is its first part. Don't design around further parts until the maintainer confirms what they should do.

**Constraints:**

- **RemoteViews only:** the widget is drawn by the launcher, which supports a limited set of views. It doesn't use Jetpack Glance.
- **Android 7.0 and later** (`minSdkVersion 24`), so features from newer versions need a fallback.
- **The widget never edits task data.** It queues what you tap and the app applies it. See the [contract](../docs/android-home-screen-widget.md#contract-and-ownership).
- **Some limits are deliberate,** such as English-only text and fixed styling. Check the [full list](../docs/android-home-screen-widget.md#deliberate-limitations) before reporting one as a bug.

## Quality Bar

Widget changes should meet the **Standard** tier of Google's [widget quality guide](https://developer.android.com/design/ui/mobile/guides/widgets/widget_quality_guide), summarized here as of December 2026:

| ID           | Requirement                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| WL-1, WL-1.2 | Lines up with its neighbors on the home screen and reaches at least two opposite edges of its grid space     |
| WL-4, WL-4.1 | Has a minimum and maximum size. Extra space shows more content, not larger text or blank space               |
| WL-4.2       | Stays useful at its minimum size, with touch targets of at least 48×48dp                                     |
| WD-4         | Has an accurate preview in the widget picker                                                                 |
| WT-1         | Empty states suit larger sizes. Before the app is set up, the widget shows what it is for or what to do next |
| WT-2         | Can be refreshed by hand if its data is expected to change more often than the widget updates                |
| WC-3         | Has enough color contrast                                                                                    |

The **Differentiated** tier is optional. It adds dynamic color, the system's corner radius, more sizes, and errors shown on the widget itself. Adopt a part of it when it helps one of the three main jobs or costs little to maintain.

## Brand Commitments

The app is called **SPork**. The widget's header still shows Super Productivity's tick in upstream's purple.

## Evidence on Hand

- **Upstream user reports:** the circle's purpose is unclear ([#9486](https://github.com/super-productivity/super-productivity/issues/9486), [#12097](https://github.com/super-productivity/super-productivity/issues/12097)), and the "(outdated)" title and rows without a dot look like bugs ([#12326](https://github.com/super-productivity/super-productivity/issues/12326)).
- **How it works:** [Android home-screen widget](../docs/android-home-screen-widget.md).

SPork has no user research of its own. Don't invent any.

## Product Principles

From the [root file](../PRODUCT.md#product-principles):

1. **Privacy and offline use are not negotiable.** No tracking, no account, and data stays on the device unless the user turns on something that sends it.
2. **Planning, remembering and organizing come first** when features compete.
3. **Make the smallest change that does the job.** Go bigger only for a documented reason.
4. **A stranger should understand it.** Build for the maintainer, but label and default it for anyone.

## Accessibility & Inclusion

No formal standard has been chosen beyond the quality bar above. Keep what the widget already does:

- Each checkbox tells screen readers which task it changes and how.
- Each quick add chip tells screen readers its field and value, such as "Date: none".
- Text follows the phone's font size, and colors follow its light or dark theme.
