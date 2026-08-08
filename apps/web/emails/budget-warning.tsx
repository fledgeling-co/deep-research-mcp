import { Body, Container, Head, Heading, Html, Preview, Section, Text } from '@react-email/components';

/**
 * A budget warning or breach, by email.
 *
 * The copy is not written here: `noticeCopy()` in `@dossier/contract` produces
 * the title and body, and the push notification uses the same two strings. That
 * is deliberate — a person who gets the email and the push should not read two
 * different numbers for the same budget, and the only way to guarantee that is
 * for there to be one place the sentence exists.
 *
 * The template's job is the frame around it: which key, what it costs to ignore,
 * and where to go.
 */
export function BudgetWarningEmail({
  title,
  body,
  kind,
  budgetsUrl,
}: {
  title: string;
  body: string;
  kind: 'warn' | 'breach';
  budgetsUrl: string;
}) {
  const breached = kind === 'breach';
  return (
    <Html>
      <Head />
      <Preview>{title}</Preview>
      <Body style={{ backgroundColor: '#f4f4f1', fontFamily: 'system-ui, sans-serif' }}>
        <Container
          style={{
            background: '#fbfbf9',
            borderRadius: 14,
            margin: '40px auto',
            padding: 32,
            maxWidth: 480,
            border: '1px solid rgba(23,24,26,.10)',
          }}
        >
          <Heading as="h2" style={{ margin: '0 0 4px', fontSize: 20 }}>
            {title}
          </Heading>
          <Text style={{ color: '#43464b', margin: '0 0 20px', fontSize: 15 }}>{body}</Text>

          {/* A wash and a rule, never a filled red block. `--error` next to the
              product's proof-red reads as a second red moment, and an email is
              a viewport like any other (DESIGN.md §2, §7). */}
          <Section
            style={{
              background: breached ? '#f9e9e7' : '#f8f0dd',
              borderLeft: `3px solid ${breached ? '#b3261e' : '#9a6a15'}`,
              borderRadius: 8,
              padding: '12px 16px',
            }}
          >
            <Text
              style={{
                margin: 0,
                fontSize: 13,
                color: breached ? '#94180f' : '#7c540c',
                fontFamily: 'ui-monospace, Menlo, monospace',
                lineHeight: 1.6,
              }}
            >
              {breached
                ? 'Runs using this key are refused until the period resets. Nothing is charged for a refused run.'
                : 'You will not get this email again for this key this period.'}
            </Text>
          </Section>

          <Text style={{ marginTop: 24, fontSize: 14 }}>
            <a href={budgetsUrl} style={{ color: '#be2323' }}>
              Review your budgets
            </a>
          </Text>
          <Text style={{ color: '#63676d', fontSize: 12, marginTop: 20, lineHeight: 1.6 }}>
            Each provider key has its own limit and its own period. Raising one does not change the
            others.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
