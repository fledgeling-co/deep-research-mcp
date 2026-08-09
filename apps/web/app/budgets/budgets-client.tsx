'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { BudgetRow, BudgetsResponse, VaultStatusResponse } from '@dossier/contract';
import { MIN_WARN_THRESHOLD, formatMoney } from '@dossier/contract';
import { toCard, warnFootnote, type BudgetCard } from './budget-cards';
import { toKeyStorageCard } from './key-storage';
import { KeyStorageSection } from './key-storage-section';
import styles from './budgets.module.css';

/**
 * The Keys & budgets board.
 *
 * Four card treatments, all from `dossier-macos-mock.html`'s `#keys` section
 * and `dossier-web-mock.html`'s budgets aside: set, warned, breached, absent.
 *
 * **This viewport declares no filled proof-red moment.** Every control is a
 * hairline or a text button, exactly as the mock draws them, so the screen that
 * carries a breach never has to argue with the accent budget about which red
 * the reader should look at.
 */
export function BudgetsClient({
  initial,
  vault,
  zone,
}: {
  initial: BudgetsResponse;
  /** Null when the status could not be read — not the same as "cannot hold keys". */
  vault: VaultStatusResponse | null;
  zone: string;
}): React.ReactElement {
  const [response, setResponse] = useState(initial);
  const [vaultStatus, setVaultStatus] = useState(vault);
  const cards = response.rows.map(toCard);

  return (
    <div className={styles.cards}>
      {cards.map((card) => (
        <BudgetCardView
          key={card.row.provider}
          card={card}
          vault={vaultStatus}
          zone={zone}
          onSaved={setResponse}
          onVaultChanged={setVaultStatus}
        />
      ))}
    </div>
  );
}

function BudgetCardView({
  card,
  vault,
  zone,
  onSaved,
  onVaultChanged,
}: {
  card: BudgetCard;
  vault: VaultStatusResponse | null;
  zone: string;
  onSaved: (next: BudgetsResponse) => void;
  onVaultChanged: (next: VaultStatusResponse) => void;
}): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const { row } = card;

  const className = [
    styles.card,
    card.tone === 'warning' ? styles.cardWarning : '',
    card.tone === 'breached' ? styles.cardBreached : '',
    !card.hasKey && !card.hasBudget ? styles.cardAbsent : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section className={className} aria-labelledby={`budget-${row.provider}`}>
      <div className={styles.cardTop}>
        <div>
          <div className={styles.provider} id={`budget-${row.provider}`}>
            {row.providerLabel}
            {!card.hasKey ? <span className={styles.masked}> — not set</span> : null}
          </div>
          {card.hasKey && row.maskedKey !== null ? (
            <div className={styles.masked}>{row.maskedKey}</div>
          ) : null}
          {!card.hasKey && row.optionalNote !== null ? (
            <p className={styles.note}>{row.optionalNote}</p>
          ) : null}
        </div>
        <StateChip card={card} />
      </div>

      {card.hasBudget ? <Meter card={card} /> : null}

      {card.statusLine !== null ? (
        <p
          className={`${styles.statusLine} ${
            card.tone === 'breached' ? styles.statusBreached : styles.statusWarning
          }`}
        >
          {card.statusLine}
        </p>
      ) : null}

      <div className={styles.cardFoot}>
        {card.hasBudget ? (
          <span className={styles.footnote}>{warnFootnote(row)}</span>
        ) : (
          <span className={styles.footnote}>No budget set — runs are never refused for spend</span>
        )}
        <div className={styles.actions}>
          {/* The reason a stranger can act at all: the console link is on the
              row, because a person with no key is the common case (DESIGN.md §7). */}
          <a
            className={`${styles.btn} ${styles.btnText}`}
            href={row.consoleUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            Get a key ↗
          </a>
          <button
            type="button"
            className={styles.btn}
            onClick={() => setEditing((open) => !open)}
            aria-expanded={editing}
          >
            {card.hasBudget ? (card.tone === 'breached' ? 'Raise limit' : 'Edit budget') : 'Set a budget'}
          </button>
        </div>
      </div>

      {editing ? (
        <BudgetEditor
          row={row}
          onDone={(next) => {
            setEditing(false);
            if (next !== null) onSaved(next);
          }}
        />
      ) : null}

      <KeyStorageSection
        provider={row.provider}
        providerLabel={row.providerLabel}
        card={toKeyStorageCard({ provider: row.provider, state: row.keyState, vault, zone })}
        onChanged={onVaultChanged}
      />
    </section>
  );
}

function StateChip({ card }: { card: BudgetCard }): React.ReactElement {
  if (card.tone === 'breached') {
    return (
      <span className={`${styles.chip} ${styles.chipErr}`}>
        {/* The glyph and the word carry the state; colour never carries it
            alone (DESIGN.md §2, and the a11y baseline in CP §6.15). */}
        <span aria-hidden="true">✕</span> Over budget
      </span>
    );
  }
  if (card.usedChip !== null) {
    return <span className={`${styles.chip} ${styles.chipWarn}`}>{card.usedChip}</span>;
  }
  if (card.hasKey) return <span className={`${styles.chip} ${styles.chipOk}`}>Set</span>;
  return <span className={styles.chip}>Not set</span>;
}

/**
 * The meter.
 *
 * A hairline track and an ink fill; at or over the ceiling the fill becomes a
 * hatch. **There is no code path here that paints it red** — the class list has
 * two entries and neither is a red fill, which is the CSS counterpart of the
 * contract's `MeterStyle` having no red case.
 */
function Meter({ card }: { card: BudgetCard }): React.ReactElement {
  const amountClass =
    card.tone === 'breached'
      ? styles.amountBreached
      : card.tone === 'warning'
        ? styles.amountWarning
        : '';

  return (
    <div>
      <div className={styles.meterRow}>
        <span className={styles.meterLabel}>Monthly budget</span>
        <span className={`${styles.amount} ${amountClass}`}>{card.pairExact}</span>
      </div>
      <div
        className={styles.meter}
        role="meter"
        aria-valuenow={card.meterPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${card.row.providerLabel} budget, ${card.pairExact} spent`}
      >
        <span
          className={`${styles.meterFill} ${card.meter === 'hatched' ? styles.meterFillHatched : ''}`}
          style={{ width: `${card.meterPercent}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Set a limit and a warn threshold.
 *
 * Dollars in, cents out. The field speaks the money a person types and the wire
 * carries integer minor units, and the conversion happens once, here, rather
 * than being repeated at three call sites with three rounding opinions.
 */
function BudgetEditor({
  row,
  onDone,
}: {
  row: BudgetRow;
  onDone: (next: BudgetsResponse | null) => void;
}): React.ReactElement {
  const [limit, setLimit] = useState(
    row.budget === null ? '' : (row.budget.limitCents / 100).toFixed(2),
  );
  const [threshold, setThreshold] = useState(
    String(Math.round((row.budget?.warnThreshold ?? 0.8) * 100)),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  async function save(): Promise<void> {
    const dollars = Number(limit);
    const percent = Number(threshold);
    if (!Number.isFinite(dollars) || dollars < 0) {
      setError('A limit is an amount in dollars, like 60 or 60.00.');
      return;
    }
    if (!Number.isFinite(percent) || percent < MIN_WARN_THRESHOLD * 100 || percent >= 100) {
      setError('Warn between 50% and 99%. Below that it is noise; at 100% it is the breach.');
      return;
    }
    setError(null);

    const response = await fetch(`/api/budgets/${row.provider}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        // `Math.round` and not a float multiply: 60.10 * 100 is 6009.999… and
        // a budget a cent short of what someone typed is a budget that refuses
        // a run they expected to fit.
        limitCents: Math.round(dollars * 100),
        warnThreshold: percent / 100,
      }),
    });

    if (!response.ok) {
      // A write the user was told succeeded must not fail silently (CP §6.13).
      setError('That could not be saved. Nothing was changed.');
      return;
    }
    const next = (await response.json()) as BudgetsResponse;
    onDone(next);
    startTransition(() => router.refresh());
  }

  return (
    <div className={styles.editor}>
      <div className={styles.fields}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Limit (USD)</span>
          <input
            className={styles.input}
            inputMode="decimal"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
            placeholder="60.00"
          />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Warn at (%)</span>
          <input
            className={styles.input}
            inputMode="numeric"
            value={threshold}
            onChange={(event) => setThreshold(event.target.value)}
            placeholder="80"
          />
        </label>
      </div>

      {error !== null ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      <div className={styles.actions}>
        <button type="button" className={styles.btn} disabled={pending} onClick={() => void save()}>
          Save budget
        </button>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnText}`}
          onClick={() => onDone(null)}
        >
          Cancel
        </button>
        {row.budget !== null ? (
          <button
            type="button"
            className={`${styles.btn} ${styles.btnText}`}
            onClick={() => {
              void (async () => {
                const response = await fetch(`/api/budgets/${row.provider}`, { method: 'DELETE' });
                if (!response.ok) {
                  setError('That could not be removed. Nothing was changed.');
                  return;
                }
                onDone((await response.json()) as BudgetsResponse);
              })();
            }}
          >
            Remove the ceiling
          </button>
        ) : null}
      </div>
      <p className={styles.footnote}>
        {row.budget === null
          ? 'A key with no ceiling is never refused for spend.'
          : `Currently ${formatMoney(row.budget.limitCents, 'exact')} a month, resetting ${row.periodResetLabel}.`}
      </p>
    </div>
  );
}
