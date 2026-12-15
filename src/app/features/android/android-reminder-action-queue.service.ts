import { inject, Injectable, Injector } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { androidInterface } from './android-interface';
import { ReminderQueueAckDeps, ReminderQueueAcks } from './android-reminder-action-queue';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { OperationCaptureService } from '../../op-log/capture/operation-capture.service';
import { getDeferredActions } from '../../op-log/capture/operation-capture.meta-reducer';
import { OperationLogEffects } from '../../op-log/capture/operation-log.effects';

/**
 * Runs the handlers for queued Android reminder Done/Snooze taps and removes
 * each tap from its native queue once its op is written ({@link ReminderQueueAcks}).
 * The op-log services are resolved on first use only.
 */
@Injectable({ providedIn: 'root' })
export class AndroidReminderActionQueueService {
  private readonly _injector = inject(Injector);
  private readonly _ackDeps: ReminderQueueAckDeps = {
    flushPendingWrites: () =>
      this._injector.get(OperationWriteFlushService).flushPendingWrites(),
    hasUnrecoveredPersistFailure: () =>
      this._injector.get(OperationCaptureService).hasUnrecoveredPersistFailure(),
    hasDeferredWrites: () => getDeferredActions().length > 0,
    nextDeferredDrain: () =>
      firstValueFrom(this._injector.get(OperationLogEffects).deferredDrainSettled$),
  };
  private readonly _doneAcks = new ReminderQueueAcks(this._ackDeps, (id) =>
    androidInterface.ackReminderDoneQueue?.(id),
  );
  private readonly _snoozeAcks = new ReminderQueueAcks(this._ackDeps, (id) =>
    androidInterface.ackReminderSnoozeQueue?.(id),
  );

  handleDone(id: string | undefined, handle: () => Promise<void>): Promise<void> {
    return this._doneAcks.run(id, handle);
  }

  handleSnooze(id: string | undefined, handle: () => Promise<void>): Promise<void> {
    return this._snoozeAcks.run(id, handle);
  }
}
