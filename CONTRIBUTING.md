# Contributing to SPork

SPork is a personal fork of [Super Productivity](https://github.com/super-productivity/super-productivity), so most contributions help more people upstream.

## Where to send it

- **Upstream:** bugs that also happen in the official app, general features, translations and documentation. See [upstream's contributing guide](https://github.com/super-productivity/super-productivity/blob/master/CONTRIBUTING.md).
- **Here:** bugs and ideas that only concern [what SPork changes](README.md#whats-different). [Open an issue](https://github.com/Semi-Productive/SPork/issues) first, since changes that don't fit the maintainer's own workflow may be declined.

## Making a change

1. Branch from `spork` and open the pull request against `spork`. For a change meant for upstream, branch from `master` instead.
2. Prefer new files or a plugin to editing upstream code. Every edited upstream file can conflict on the next merge.
3. Run `npm run checkFile <files...>` on the `.ts` and `.scss` files you changed.
4. Run `npm run test:affected -- --base origin/spork` to test only your own changes. Without `--base`, it compares against `master` and includes everything SPork has changed.

If your change touches synced state (effects, reducers or bulk dispatches), read the [contributor sync model](docs/sync-and-op-log/contributor-sync-model.md) first.

## Commit messages

Use the Angular format, `type(scope): description`, the same as upstream.

**Types:** `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`

- `feat(tasks): add recurring task support`
- `fix(sync): handle network timeout gracefully`
- `test(e2e): fix flaky sync tests`

Use `test:`, not `fix(test):`, for test changes. If the commit fixes an issue, include its number.
