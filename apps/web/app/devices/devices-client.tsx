'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  deviceDotState,
  formatDeviceDetail,
  formatFleetSummary,
  isReachable,
  MAX_DEVICE_NAME_LENGTH,
  capabilitiesFor,
  type Device,
  type Fleet,
} from '@dossier/contract';
import styles from './devices.module.css';

/**
 * The fleet list — `Your machines` in the web mock.
 *
 * Every string on a row comes from `@dossier/contract`, not from this file:
 * the detail line, the dot state and the header count are the same functions
 * the macOS and iOS surfaces call. Three hand-written copies of a design
 * contract is how three surfaces come to disagree about the same machine.
 */
export function DevicesClient({ fleet }: { fleet: Fleet }): React.ReactElement {
  const router = useRouter();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  async function submitRename(id: string, name: string): Promise<void> {
    setError(null);
    const response = await fetch(`/api/devices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) {
      setError('That name could not be saved. It needs to be 1 to 60 characters.');
      return;
    }
    setRenaming(null);
    // One write to the registry; the new name arrives everywhere on the next
    // read, so re-reading is all any client has to do.
    startTransition(() => router.refresh());
  }

  async function unpair(id: string, name: string): Promise<void> {
    setError(null);
    const response = await fetch(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok) {
      setError(`${name} could not be unpaired.`);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <>
      {error !== null && (
        <div className={styles.notice} role="alert">
          <span className={`${styles.chip} ${styles.chipError}`}>Not saved</span>
          <p className={styles.noticeBody} style={{ marginTop: 7 }}>
            {error}
          </p>
        </div>
      )}

      <div className={styles.listHead}>
        <h1 className={styles.label}>Your machines</h1>
        <span className={styles.count}>{formatFleetSummary(fleet)}</span>
      </div>

      <ul className={styles.rows}>
        {fleet.devices.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            now={fleet.now}
            renaming={renaming === device.id}
            busy={pending}
            onStartRename={() => setRenaming(device.id)}
            onCancelRename={() => setRenaming(null)}
            onRename={(name) => void submitRename(device.id, name)}
            onUnpair={() => void unpair(device.id, device.name)}
          />
        ))}
      </ul>

      <p className={styles.listFoot}>
        A machine that stops answering is dimmed and kept. It reappears on its own when it wakes —
        there is nothing to re-pair.
      </p>
    </>
  );
}

function DeviceRow({
  device,
  now,
  renaming,
  busy,
  onStartRename,
  onCancelRename,
  onRename,
  onUnpair,
}: {
  device: Device;
  now: number;
  renaming: boolean;
  busy: boolean;
  onStartRename: () => void;
  onCancelRename: () => void;
  onRename: (name: string) => void;
  onUnpair: () => void;
}): React.ReactElement {
  const reachable = isReachable(device.lastSeenAt, now);
  const dot = deviceDotState(device, now);
  const detail = formatDeviceDetail(device, now, 'full');
  // A phone is not a lesser Mac: it dispatches and holds no keys, so it has no
  // name of ours to change and offers only Unpair, exactly as the mock draws it.
  const renameable = capabilitiesFor(device.kind).acceptsWork;

  if (renaming) {
    return (
      <li className={styles.row}>
        <span className={`${styles.dot} ${dotClass(dot)}`} aria-hidden="true" />
        <RenameForm
          device={device}
          busy={busy}
          onCancel={onCancelRename}
          onSubmit={onRename}
        />
      </li>
    );
  }

  return (
    <li className={reachable ? styles.row : `${styles.row} ${styles.rowUnreachable}`}>
      <span className={`${styles.dot} ${dotClass(dot)}`} aria-hidden="true" />
      <span className={styles.rowBody}>
        <span className={styles.rowName}>
          {device.name}
          {device.isSelf && <span className={styles.rowSelf}> — this browser</span>}
        </span>
        {/* The state is stated in words as well as by the dot: colour alone is
            never the carrier (DESIGN.md §2). */}
        <span className={styles.rowDetail}>{detail}</span>
      </span>
      <span className={styles.rowActions}>
        {renameable && (
          <button type="button" className={styles.btnText} onClick={onStartRename} disabled={busy}>
            Rename
            <span className={styles.visuallyHidden}> {device.name}</span>
          </button>
        )}
        <button type="button" className={styles.btnText} onClick={onUnpair} disabled={busy}>
          Unpair
          <span className={styles.visuallyHidden}> {device.name}</span>
        </button>
      </span>
    </li>
  );
}

/**
 * Rename in place: the row becomes the field, the list does not move, and
 * nothing overlays it. Return saves, Escape cancels.
 *
 * The label is bound to the input rather than implied by position, so the name
 * is announced instead of inferred.
 */
function RenameForm({
  device,
  busy,
  onCancel,
  onSubmit,
}: {
  device: Device;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}): React.ReactElement {
  const [value, setValue] = useState(device.name);
  const fieldId = `rename-${device.id}`;

  return (
    <form
      className={styles.rowBody}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(value.trim());
      }}
    >
      <label className={styles.label} htmlFor={fieldId} style={{ display: 'block', marginBottom: 5 }}>
        Name — {device.name}
      </label>
      <div className={styles.rowActions}>
        <input
          id={fieldId}
          className={styles.renameField}
          type="text"
          value={value}
          maxLength={MAX_DEVICE_NAME_LENGTH}
          autoFocus
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onCancel();
          }}
        />
        <button type="button" className={styles.btnText} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className={`${styles.btn} ${styles.btnPrimary}`}
          disabled={busy || value.trim().length === 0}
        >
          Save
        </button>
      </div>
      <p className={styles.renameHint}>
        Return saves · Escape cancels. The name is what your phone and your other Macs will call
        this machine.
      </p>
    </form>
  );
}

function dotClass(state: 'live' | 'ok' | 'off'): string {
  switch (state) {
    case 'live':
      return styles.dotLive ?? '';
    case 'ok':
      return styles.dotOk ?? '';
    case 'off':
      return styles.dotOff ?? '';
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}
