import { Body, Container, Head, Heading, Html, Preview, Section, Text } from '@react-email/components';

/**
 * A report, as a zip, to the reader's own address.
 *
 * The archive is the payload; this is the note attached to it. What it must
 * carry, and why each one is here rather than assumed:
 *
 * - **What is inside.** A reader who unzips four files and finds a `sources.md`
 *   they were not expecting has to guess what it is.
 * - **The independent-domain count, before the source count.** DESIGN.md §9 —
 *   agreement is not corroboration — and this email is a viewport like any
 *   other.
 * - **The link back.** The archive outlives the page; the page is where a
 *   withdrawal shows up.
 *
 * No red fill. Nothing here is a call to action and DESIGN.md's accent budget
 * does not stop at the browser.
 */
export function ReportExportEmail({
  title,
  summary,
  reportUrl,
  filename,
  domainCount,
  sourceCount,
}: {
  title: string;
  summary: string;
  reportUrl: string;
  filename: string;
  domainCount: number;
  sourceCount: number;
}) {
  return (
    <Html>
      <Head />
      <Preview>{`${title} — the full report, attached`}</Preview>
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
          <Text
            style={{
              margin: '0 0 10px',
              fontSize: 11,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: '#63676d',
              fontFamily: 'ui-monospace, Menlo, monospace',
            }}
          >
            Dossier report
          </Text>
          <Heading as="h2" style={{ margin: '0 0 6px', fontSize: 20 }}>
            {title}
          </Heading>
          <Text style={{ color: '#43464b', margin: '0 0 20px', fontSize: 15, lineHeight: 1.5 }}>
            {summary}
          </Text>

          <Section
            style={{
              background: '#f4f4f1',
              borderRadius: 8,
              padding: '14px 16px',
              border: '1px solid rgba(23,24,26,.10)',
            }}
          >
            <Text
              style={{
                margin: '0 0 8px',
                fontSize: 13,
                fontFamily: 'ui-monospace, Menlo, monospace',
                color: '#17181a',
              }}
            >
              {filename}
            </Text>
            <Text style={{ margin: 0, fontSize: 13, color: '#43464b', lineHeight: 1.7 }}>
              report.html — the published report
              <br />
              source.md — the full source markdown
              <br />
              distilled.md — the distilled report
              <br />
              sources.md — the source registry
            </Text>
          </Section>

          <Text
            style={{
              marginTop: 18,
              fontSize: 13,
              color: '#43464b',
              fontFamily: 'ui-monospace, Menlo, monospace',
            }}
          >
            {`${domainCount} independent domains · ${sourceCount} sources`}
          </Text>

          <Text style={{ marginTop: 18, fontSize: 14 }}>
            <a href={reportUrl} style={{ color: '#be2323' }}>
              Read it on the web
            </a>
          </Text>

          <Text style={{ color: '#63676d', fontSize: 12, marginTop: 20, lineHeight: 1.6 }}>
            This was sent to your own account address, which is the only address a Dossier export
            can go to. The archive is yours to keep; the page it came from can be withdrawn by
            whoever published it.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
