# SPork

**SPork - A do it all fork** a personal fork of [Super Productivity](https://github.com/super-productivity/super-productivity), the open source to-do list, time tracker and daily planner.

SPork follows upstream closely and adds changes that suit one person's workflow. It is not affiliated with or endorsed by the Super Productivity project. If you want a supported app with installers, get the [official version](https://super-productivity.com/download/).

<p align="center">
  <img src="docs/screens/reel.gif" alt="Capturing a task, planning it on the schedule, then focusing on it" width="480"/>
</p>

## What it does

Everything Super Productivity does, including:

- **Quick capture:** type `Call Anna @tomorrow 3pm` and the date is set.
- **Planning:** projects, tags, sub-tasks, boards, a day planner and a schedule next to your calendar events.
- **Focus and time tracking:** Pomodoro, Flowtime and countdown sessions, break reminders and timesheet export.
- **Integrations:** Jira, GitHub, GitLab, CalDAV and more.
- **Private and offline-first:** no account and no tracking. Data stays on your device unless you turn on sync.
- **Extensible:** plugins and custom themes.

## Branches and upstream updates

- **`spork`** is the development branch. Feature branches start here.
- **`master`** mirrors upstream and never gets SPork commits. Changes meant for upstream start here.

One-time setup in a new clone:

```bash
git remote add upstream https://github.com/super-productivity/super-productivity.git
git config remote.upstream.tagOpt --no-tags   # upstream's v* tags trigger release workflows
git branch master origin/master               # a new clone only has spork
```

To bring in upstream changes:

```bash
git fetch upstream
git switch master && git merge --ff-only upstream/master && git push
git switch spork && git -c merge.ours.driver=true merge master
```

The `merge.ours.driver` setting keeps SPork's README and contributor guides. Use it only for this merge: set permanently, it would silently drop edits to those files when you merge SPork branches.

SPork releases are tagged `spork-v*`, never `v*`. See [how to make one](docs/spork-releases.md).

## Documentation

Upstream's documentation applies to SPork:

- [User documentation](https://super-productivity.com/docs/), including [keyboard shortcuts](https://super-productivity.com/docs/reference/keyboard-shortcuts/) and [short syntax](https://super-productivity.com/docs/reference/short-syntax/)
- [Repository map](docs/repository-map.md) for finding your way around the code
- [Plugin development](docs/plugin-development.md) and [theming](docs/theming-contract.md)
- [Architecture decisions](ARCHITECTURE-DECISIONS.md) and [sync internals](docs/sync-and-op-log/README.md)

Please don't report SPork problems upstream unless they also happen in the official app.

## Credits and license

Super Productivity is created by [Johannes Millan](https://github.com/johannesjo) and its [contributors](https://github.com/super-productivity/super-productivity/graphs/contributors). If SPork is useful to you, consider [supporting the original project](https://github.com/sponsors/johannesjo).

SPork is released under the same [MIT License](LICENSE).
