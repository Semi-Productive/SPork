# SPork releases

Pushing a `spork-v*` tag runs [`spork-release.yml`](../.github/workflows/spork-release.yml). It checks the code, builds every package and publishes them to [GitHub Releases](https://github.com/Semi-Productive/SPork/releases):

| Platform    | File                                        | Signed                         |
| ----------- | ------------------------------------------- | ------------------------------ |
| Linux x64   | `spork-x86_64.AppImage`, `spork-x86_64.rpm` | No                             |
| Windows x64 | `SPork-Setup.exe`                           | No, so Windows shows a warning |
| Android     | `spork.apk`                                 | Yes, with SPork's own key      |

There are no macOS or iOS releases. Both need a paid Apple developer account, and iOS still uses upstream's app IDs. Pull requests don't check that the iOS app builds either: that check is off, see [Turn off upstream's workflows](#turn-off-upstreams-workflows).

## Set up once

### Create the Android signing key

Android only installs an update that is signed with the same key as the installed app. **If you lose this key, everyone has to uninstall SPork and lose its local data to get the next version**, so back up the file and its password, for example in a password manager. GitHub never shows a secret again, so the copy there isn't a backup.

Create the key outside this repository. Git doesn't ignore key files here, so one created in the repository could end up in a commit.

```bash
mkdir -p ~/spork-signing && cd ~/spork-signing
keytool -genkeypair -keystore spork.jks -storetype PKCS12 -alias spork \
  -keyalg RSA -keysize 4096 -validity 10000
```

Then, in the same folder, store it as repository secrets. The commands ask for the two passwords; a PKCS12 key uses the same one for both.

```bash
base64 -w0 spork.jks | gh secret set SPORK_ANDROID_KEYSTORE_BASE64 -R Semi-Productive/SPork
gh secret set SPORK_ANDROID_KEY_ALIAS -R Semi-Productive/SPork --body spork
gh secret set SPORK_ANDROID_KEYSTORE_PASSWORD -R Semi-Productive/SPork
gh secret set SPORK_ANDROID_KEY_PASSWORD -R Semi-Productive/SPork
```

Don't use the secret names in upstream's workflows, such as `DROID_KEYSTORE_PASSWORD`: those workflows would then start working.

### Turn off upstream's workflows

SPork inherits workflows that publish to upstream's stores and servers, or that answer issues. Without upstream's secrets they should only fail, but they use up build time. Turn them off on GitHub rather than deleting the files, which would conflict when upstream changes them:

```bash
for workflow in auto-publish-google-play-on-release build build-android \
  build-create-windows-store-on-release build-ios build-ios-testflight \
  build-publish-to-mac-store-on-release build-publish-to-snap-on-release \
  build-update-web-app-on-release cancel-closed-pr-runs \
  cancel-conflicting-pr-runs claude \
  community-plugins docs-suggest flathub-update-on-release issue-reproduce \
  issue-triage master-web-deploy pr-preview-build pr-preview-deploy \
  publish-ios-testflight publish-mcp-registry publish-plugin-api \
  publish-to-hub-docker stale stale-discussions supersync-docker \
  welcome-first-time-contributors wiki-sync; do
  gh workflow disable "$workflow.yml" -R Semi-Productive/SPork
done
```

After an upstream merge, check for new workflows that publish something.

`cancel-closed-pr-runs` is on the list because it can't start here: GitHub [blocks its trigger, `pull_request_target`, on public repositories by default](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target), so every closed pull request left a failed run. Without it, the checks of a pull request that you close early run to their end.

`ios-pr` is off too, though it publishes nothing. GitHub's macOS arm64 runners rarely picked up its job: between 2026-12-15 and 2026-12-22, 16 of 22 runs waited 15 minutes for a runner and failed. SPork has no iOS release for it to protect. YouTrack task SPORK-3 tracks turning it back on, with `gh workflow enable ios-pr.yml -R Semi-Productive/SPork`. While it's off, it can't be started by hand either.

## Make a release

1. Merge upstream at the commit of its latest release, or at its latest commit to get changes it hasn't released yet. Those have had less testing: upstream's testers get them first.
2. Push `spork`, then [run the checks](#run-the-checks-by-hand) and wait for them to pass.
3. Tag the commit with upstream's version and a SPork number, then push the tag. The number starts at 1 for each upstream version:

   ```bash
   git tag spork-v20.4.0-spork.1
   git push origin spork-v20.4.0-spork.1
   ```

The version in `package.json` stays upstream's, and upstream changes it only when it releases. After a merge at a later commit, the tag therefore still names upstream's last release, and the release notes link the last upstream commit that SPork contains. The workflow writes SPork's version into the build, and stops if the tag names a different upstream version.

The workflow publishes the release itself. Don't publish or re-publish one by hand: that would start upstream's release workflows if they are still on.

Desktop apps check for a new release once a day. The Android app doesn't; [Obtainium](https://github.com/ImranR98/Obtainium) can install and update it from GitHub Releases.

## Run the checks by hand

Most checks run only on pull requests, so pushing straight to `spork` skips them. To start them yourself, open **Actions** on GitHub, pick a workflow and choose **Run workflow**, or use:

```bash
gh workflow run ci.yml -R Semi-Productive/SPork --ref spork              # lint, unit and E2E tests
gh workflow run spork-release.yml -R Semi-Productive/SPork --ref spork   # Linux, Windows and Android builds
```

A manual run of `spork-release.yml` never publishes and doesn't use the signing key. You can download its packages from the run's page to try them. Only the APK is a separate test build: the Linux and Windows packages install over SPork and open its data, like a release. If a real release fails halfway, use **Re-run failed jobs** on that run instead.

The APK of a manual run, or of a pull request that changes the packaging, is a test build. It installs as **SPork Test**, next to SPork and with its own data, so you can try a branch without uninstalling SPork:

- Each run signs it with a new temporary key, so uninstall the previous SPork Test before installing a newer one. That deletes only the test build's data.
- Don't sign SPork Test into the sync you use for real data: the branch's code would read and write it. Use a separate sync account or folder.
- SPork Test answers the same links as SPork, so a plugin sign-in or a `com.super-productivity.app://` link can ask which app to open.
- Obtainium can't install it, because it isn't a GitHub Release.

The other checks you can start this way are `android-tests`, `docs-links`, `e2e-sync-pr`, `electron-smoke`, `plugin-tests` and `supersync-server-tests`.

## Move your data from the official app

SPork starts empty, because it doesn't share data with the official app. If you use sync, set up the same sync in SPork. Otherwise, on each device:

1. In the official app, open **Settings → Sync & Backup → Import/Export** and choose **Export Data**.
2. In SPork, open the same page and choose **Import from File**. This replaces everything in SPork.

**Don't copy the data folder instead.** Both apps would then sync under the same device ID, which can corrupt synced data.

## What SPork shares with the official app

SPork has its own name, icon, app ID (`io.github.semiproductive.spork`) and data folder. These are still upstream's, because changing them would break sign-in or conflict on most merges:

- **Links:** both apps open `superproductivity://` links on desktop and `com.super-productivity.app://` links on Android. On desktop, the app you opened last gets them. Android asks.
- **Sign-in:** Dropbox and Google Calendar use upstream's registrations, so their sign-in pages say Super Productivity, and upstream could revoke them. Register SPork's own before offering it to many people.
- **Sync server:** SuperSync uses upstream's server by default.
- **Synced data:** the format must stay compatible. Follow the [sync rules](sync-and-op-log/contributor-sync-model.md).

## Change the icon

`build/spork-icon.png` is the icon: the artwork's rounded tile, a square of at least 1024px, transparent outside its corners. The current one was cut from a 2048px original: cropped to the tile's outer edge, made transparent outside the tile's light border, scaled to 1024px and saved with 256 colours. Replace it and run `node tools/generate-spork-icons.js`, which makes the desktop, web and Android icons from it.

Desktop and web icons and Android's legacy square icon are the tile. Android's adaptive icon and the iOS bookmark icon get their shape from the system, so the script cuts them, and Android's legacy round icon, from the inside of the tile, centred on the glyph. For new artwork, measure two things at the top of the script first, in pixels of the 1024px PNG. `INSIDE` is a rounded square just inside the tile's border: its distance from the edge and its corner radius. `GLYPH` is the smallest circle round the glyph's bright strokes: its centre and radius. The script stops if the glyph would reach past the circle that Android never cuts off. Then check the results at 16px, on a light and a dark background, and Android's in a round and a squircle mask.

The script's header comment lists the icons it doesn't cover. One is the macOS icon, until SPork has a Mac build: `build/icon-mac.svg` still holds the old orange spork.
