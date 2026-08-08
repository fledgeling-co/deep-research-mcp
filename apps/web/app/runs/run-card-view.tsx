import type { RunCard } from './run-cards';
import styles from './runs.module.css';

/**
 * One run, drawn from an already-decided `RunCard`.
 *
 * The component makes no decisions: which chips, whether the terminal block may
 * appear, and how elapsed reads are all settled in `run-cards.ts`, where they
 * are unit-tested against values rather than markup. A view that decided any of
 * them would put the design rules somewhere a test cannot reach.
 */
export function RunCardView({ card }: { card: RunCard }): React.ReactElement {
  const { run } = card;

  return (
    <article className={styles.card} data-tone={card.tone}>
      <header className={styles.head}>
        <div className={styles.identity}>
          {/* The pulsing dot, and only while it is actually live. */}
          <span className={styles.dot} data-tone={card.tone} aria-hidden="true" />
          <div>
            <h2 className={styles.title}>{run.title}</h2>
            <p className={styles.meta}>
              {run.targetName} · {run.tier}
            </p>
          </div>
        </div>
        <div className={styles.timing}>
          {/* A duration, never a percentage. */}
          <span className={styles.elapsed}>{card.elapsed}</span>
          <span className={styles.meta}>
            elapsed · {card.costBand}
          </span>
        </div>
      </header>

      {card.showsTerminal && run.members.length > 0 ? (
        <div className={styles.term}>
          <div className={styles.termHead}>research_status · {run.id}</div>
          {run.members.map((member) => (
            <div key={member.id} className={styles.termLine}>
              <span className={styles.termMember}>{member.label}</span>
              <span className={styles.termState} data-state={member.state}>
                {member.state === 'parked' ? 'retrying' : member.state}
              </span>
              <span className={styles.termDetail}>
                {member.state === 'retrying' || member.state === 'parked'
                  ? `${member.detail} · attempt ${member.attempt} of 30`
                  : member.detail}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {card.chips.length > 0 ? (
        <div className={styles.chipRow}>
          {card.chips.map((chip) => (
            <span key={chip.label} className={styles.chip} data-tone={chip.tone}>
              {chip.label}
            </span>
          ))}
        </div>
      ) : null}

      {card.reason !== null && card.reason.length > 0 ? (
        <p className={styles.reason}>{card.reason}</p>
      ) : null}
    </article>
  );
}
