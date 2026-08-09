'use client';

import { useState } from 'react';
import type { ProviderId, VaultStatusResponse } from '@dossier/contract';
import {
  VAULT_DISCLOSURE,
  VAULT_DISCLOSURE_VERSION,
  VAULT_REVOKE_NOTE,
  VAULT_VS_SYNC,
} from '@dossier/contract';
import type { toKeyStorageCard, KeyStorageAction } from './key-storage';
import styles from './budgets.module.css';

/**
 * Where this key lives, and what can be done about it.
 *
 * The one screen in the product where the difference between "sealed, we cannot
 * read it" and "held for cloud runs, we can" has to be unmissable. Both
 * sentences come from `@dossier/contract` rather than being written here, so
 * this component cannot drift from the funding rule that acts on them.
 *
 * **No filled proof-red moment is declared here.** The budgets viewport never
 * had one — every control on it is a hairline or a text button — and a deposit
 * button is not where that changes.
 */
export function KeyStorageSection({
  provider,
  providerLabel,
  card,
  onChanged,
}: {
  provider: ProviderId;
  /** `Google Gemini`, not `gemini`. The field asks a person for their key. */
  providerLabel: string;
  card: ReturnType<typeof toKeyStorageCard>;
  onChanged: (next: VaultStatusResponse) => void;
}): React.ReactElement {
  const [sheet, setSheet] = useState(false);

  return (
    <div className={styles.keyStorage}>
      <div className={styles.keyStorageTop}>
        <span className={styles.keyLocation}>{card.locationLabel}</span>
        <div className={styles.actions}>
          {card.actions.map((action) => (
            <KeyStorageButton
              key={action.kind}
              provider={provider}
              action={action}
              onOpenSheet={() => setSheet(true)}
              onChanged={onChanged}
            />
          ))}
        </div>
      </div>

      <p className={styles.keyDetail}>{card.detail}</p>

      {/* Provenance, never run status (DESIGN.md §2): this says where a fact
          came from — a run read the key, and when. */}
      {card.lastUsedLabel !== null ? <p className={styles.keyUsed}>{card.lastUsedLabel}</p> : null}

      {card.revokedLabel !== null ? (
        <p className={styles.keyRevoked}>{card.revokedLabel}</p>
      ) : null}
      {card.revokeNote !== null ? <p className={styles.keyNote}>{card.revokeNote}</p> : null}

      {/* Stated, never drawn as a disabled control — the gated credits frame
          set that precedent and it is the same argument. */}
      {card.unavailableReason !== null ? (
        <p className={styles.keyUnavailable}>{card.unavailableReason}</p>
      ) : null}

      {sheet ? (
        <DepositSheet
          provider={provider}
          providerLabel={providerLabel}
          onDone={(next) => {
            setSheet(false);
            if (next !== null) onChanged(next);
          }}
        />
      ) : null}
    </div>
  );
}

function KeyStorageButton({
  provider,
  action,
  onOpenSheet,
  onChanged,
}: {
  provider: ProviderId;
  action: KeyStorageAction;
  onOpenSheet: () => void;
  onChanged: (next: VaultStatusResponse) => void;
}): React.ReactElement {
  const [pending, setPending] = useState(false);

  if (action.kind === 'deposit') {
    return (
      <button type="button" className={styles.btn} onClick={onOpenSheet}>
        {action.label}
      </button>
    );
  }

  // Revoke and forget are both `DELETE`. The first destroys the key and leaves
  // a tombstone; the second, on an already-revoked entry, clears the record.
  return (
    <button
      type="button"
      className={`${styles.btn} ${styles.btnText}`}
      disabled={pending}
      onClick={() => {
        void (async () => {
          setPending(true);
          try {
            const response = await fetch(`/api/vault/${provider}`, {
              method: 'DELETE',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({}),
            });
            // A write the user was told succeeded must not fail silently
            // (CP §6.13). The state simply does not move, and the card keeps
            // saying what it said.
            if (response.ok) onChanged((await response.json()) as VaultStatusResponse);
          } finally {
            setPending(false);
          }
        })();
      }}
    >
      {action.label}
    </button>
  );
}

/**
 * The disclosure, and the field beneath it.
 *
 * The sheet is rendered **before** the field, in the same panel, and the
 * acknowledgement travels with the key. That ordering is the product's half of
 * "an explicit, disclosed action"; the schema's literal
 * `acknowledgedDisclosure` is the wire's half, and neither is sufficient alone.
 */
export function DepositSheet({
  provider,
  providerLabel,
  onDone,
}: {
  provider: ProviderId;
  providerLabel: string;
  onDone: (next: VaultStatusResponse | null) => void;
}): React.ReactElement {
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <div className={styles.sheet}>
      <h3 className={styles.sheetTitle}>Hold this key for cloud runs</h3>

      <div className={styles.sheetList}>
        {VAULT_DISCLOSURE.map((item) => (
          <div key={item.label} className={styles.sheetItem}>
            <span className={styles.sheetItemLabel}>{item.label}</span>
            <span className={styles.sheetItemDetail}>{item.detail}</span>
          </div>
        ))}
      </div>

      {/* The relationship to sync, said in the product rather than in a
          comment. Without it a person who turned sync on reads "in your
          account" twice and takes them for one thing. */}
      <p className={styles.sheetNote}>{VAULT_VS_SYNC}</p>
      <p className={styles.sheetNote}>{VAULT_REVOKE_NOTE}</p>

      <label className={styles.field}>
        <span className={styles.fieldLabel}>Your {providerLabel} key</span>
        <input
          className={styles.input}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>

      {error !== null ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.btn}
          disabled={pending || key.trim().length < 8}
          onClick={() => {
            void (async () => {
              setPending(true);
              setError(null);
              try {
                const response = await fetch(`/api/vault/${provider}`, {
                  method: 'PUT',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    key: key.trim(),
                    acknowledgedDisclosure: VAULT_DISCLOSURE_VERSION,
                  }),
                });
                if (!response.ok) {
                  const body = (await response.json().catch(() => null)) as { error?: string } | null;
                  setError(body?.error ?? 'That could not be saved. Nothing was stored.');
                  return;
                }
                // Cleared before the parent unmounts this, so the key does not
                // sit in a detached component's state.
                setKey('');
                onDone((await response.json()) as VaultStatusResponse);
              } finally {
                setPending(false);
              }
            })();
          }}
        >
          Hold this key
        </button>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnText}`}
          onClick={() => {
            setKey('');
            onDone(null);
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
