import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, firstValueFrom, timer } from 'rxjs';
import { distinctUntilChanged, map, switchMap, timeout } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { T } from '../../t.const';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { GlobalConfigService } from '../../features/config/global-config.service';
import { isNewerVersion } from '../../../../electron/shared-with-frontend/is-newer-version';
import { BannerService } from '../banner/banner.service';
import { Banner, BannerAction, BannerId } from '../banner/banner.model';
import { SnackService } from '../snack/snack.service';
import { LS } from '../persistence/storage-keys.const';
import { ipcSelfUpdateProgress$ } from '../ipc-events';
import { Log } from '../log';
import { isUpdateCheckPossible } from './is-update-check-possible.util';

const RELEASES_API_URL =
  'https://api.github.com/repos/Semi-Productive/SPork/releases/latest';
// Fixed instead of the response's html_url: openExternalUrl only checks the
// scheme, so a forged response could otherwise point "Download" at an
// arbitrary https host.
const DOWNLOAD_PAGE_URL = 'https://github.com/Semi-Productive/SPork/releases/latest';
const INITIAL_CHECK_DELAY = 30 * 1000;
const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT = 15 * 1000;

// Strict (anchored) on purpose, unlike the lenient parser in is-newer-version.ts:
// the tag is remote input that ends up in a banner, so anything that isn't
// exactly a SPork release tag (spork-v20.3.2-spork.1) is treated as malformed.
const RELEASE_TAG_REGEX = /^spork-v(\d+\.\d+\.\d+-spork\.\d+)$/;

/**
 * Desktop-only "new version available" check (#5463). Fetches the latest
 * published GitHub release and shows a once-per-version banner linking to the
 * download page. Upstream's Windows installer build can also update itself
 * (#11932), but SPork's can't: electron/self-update.ts finds only an
 * installation of upstream's app ID, so this offers SPork's download page.
 *
 * Privacy: a bare unauthenticated GET with no identifiers or user data; the
 * automatic check can be disabled via `misc.isCheckForUpdates` and is skipped
 * entirely on self-updating channels (see is-update-check-possible.util.ts).
 */
@Injectable({ providedIn: 'root' })
export class UpdateCheckService {
  private _http = inject(HttpClient);
  private _globalConfigService = inject(GlobalConfigService);
  private _bannerService = inject(BannerService);
  private _snackService = inject(SnackService);

  private _isCheckInFlight = false;
  private _isDownloading = false;

  init(): void {
    if (!isUpdateCheckPossible()) {
      return;
    }
    this._globalConfigService.misc$
      .pipe(
        // Hydration merges defaults per-key (global-config.reducer loadAllData),
        // but the pre-hydration initial state and partial section updates can
        // still lack the key — treat missing as the default ON either way.
        map((misc) => misc?.isCheckForUpdates !== false),
        distinctUntilChanged(),
        switchMap((isEnabled) =>
          isEnabled ? timer(INITIAL_CHECK_DELAY, CHECK_INTERVAL) : EMPTY,
        ),
      )
      .subscribe(() => this.checkForUpdate());
  }

  async checkForUpdate({ isUserTriggered = false } = {}): Promise<void> {
    if (this._isCheckInFlight) {
      return;
    }
    this._isCheckInFlight = true;
    try {
      const release = await firstValueFrom(
        this._http
          .get<{ tag_name?: string }>(RELEASES_API_URL, {
            headers: { Accept: 'application/vnd.github+json' },
          })
          .pipe(timeout(REQUEST_TIMEOUT)),
      );
      const version = release.tag_name?.match(RELEASE_TAG_REGEX)?.[1];
      if (!version) {
        throw new Error('Malformed release data');
      }

      if (!isNewerVersion(version, environment.version)) {
        if (isUserTriggered) {
          this._snackService.open({
            type: 'SUCCESS',
            msg: T.APP.UPDATE_CHECK.UP_TO_DATE,
            translateParams: { version: environment.version },
          });
        }
        return;
      }
      if (
        !isUserTriggered &&
        localStorage.getItem(LS.UPDATE_CHECK_DISMISSED_VERSION) === version
      ) {
        return;
      }
      await this._showUpdateBanner(version);
    } catch (err) {
      // being offline is a normal state for the automatic check → info log only
      Log.log('Update check failed', { error: (err as Error)?.message });
      if (isUserTriggered) {
        this._snackService.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.ERROR });
      }
    } finally {
      this._isCheckInFlight = false;
    }
  }

  private async _showUpdateBanner(versionTag: string): Promise<void> {
    if (this._isDownloading) {
      this._showDownloadingBanner(versionTag);
      return;
    }
    const isSelfUpdateSupported = await window.ea?.isSelfUpdateSupported?.();
    const download: BannerAction = {
      label: T.APP.B_UPDATE_AVAILABLE.DOWNLOAD,
      fn: () => this._openDownloadPage(versionTag),
    };
    const dismiss: BannerAction = {
      label: T.G.DISMISS,
      fn: () => this._rememberVersion(versionTag),
    };
    this._openBanner({
      msg: T.APP.B_UPDATE_AVAILABLE.MSG,
      translateParams: { version: versionTag },
      // the plain X would not persist the dismissal → the banner would nag
      // again on the next check; the explicit actions below do persist
      isHideDismissBtn: true,
      ...(isSelfUpdateSupported
        ? {
            action: {
              label: T.APP.B_UPDATE_AVAILABLE.UPDATE,
              fn: () => this._downloadUpdate(versionTag),
            },
            action2: download,
            action3: dismiss,
          }
        : { action: download, action2: dismiss }),
    });
  }

  private async _downloadUpdate(versionTag: string): Promise<void> {
    this._isDownloading = true;
    this._showDownloadingBanner(versionTag);
    const readyVersion = await window.ea.downloadUpdate().catch(() => null);
    this._isDownloading = false;
    if (!readyVersion) {
      this._showFailedBanner(versionTag);
      return;
    }
    this._openBanner({
      msg: T.APP.B_UPDATE_AVAILABLE.READY,
      translateParams: { version: readyVersion },
      isHideDismissBtn: true,
      // The quit can still be canceled in the finish-day question.
      isKeepVisibleAfterAction: true,
      action: {
        label: T.APP.B_UPDATE_AVAILABLE.RESTART,
        fn: async () => {
          if (!(await window.ea.installUpdate())) {
            this._showFailedBanner(versionTag);
          }
        },
      },
      // Not remembered: the next check offers it again, without a new download.
      action2: {
        label: T.APP.B_UPDATE_AVAILABLE.LATER,
        fn: () => this._bannerService.dismiss(BannerId.UpdateAvailable),
      },
    });
  }

  private _showDownloadingBanner(versionTag: string): void {
    // Hiding it keeps the download going.
    this._openBanner({
      msg: T.APP.B_UPDATE_AVAILABLE.DOWNLOADING,
      translateParams: { version: versionTag.replace(/^v/, '') },
      progress$: ipcSelfUpdateProgress$,
    });
  }

  private _showFailedBanner(versionTag: string): void {
    this._openBanner({
      msg: T.APP.B_UPDATE_AVAILABLE.FAILED,
      action: {
        label: T.APP.B_UPDATE_AVAILABLE.DOWNLOAD,
        fn: () => this._openDownloadPage(versionTag),
      },
    });
  }

  private _openBanner(banner: Omit<Banner, 'id' | 'ico'>): void {
    // open() merges into a shown banner, which would keep its old buttons
    this._bannerService.dismiss(BannerId.UpdateAvailable);
    this._bannerService.open({
      id: BannerId.UpdateAvailable,
      ico: 'file_download',
      ...banner,
    });
  }

  private _openDownloadPage(versionTag: string): void {
    this._rememberVersion(versionTag);
    window.ea.openExternalUrl(DOWNLOAD_PAGE_URL);
  }

  private _rememberVersion(versionTag: string): void {
    localStorage.setItem(LS.UPDATE_CHECK_DISMISSED_VERSION, versionTag);
  }
}
