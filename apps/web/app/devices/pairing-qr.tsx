'use client';

import QRCode from 'qrcode';
import styles from './devices.module.css';

/**
 * A real QR of the pairing URI, drawn as React elements.
 *
 * The mock draws a striped placeholder because a mock cannot encode anything.
 * Shipping that placeholder would be worse than shipping nothing: it looks
 * exactly like a QR, so a user would hold a phone up to it and conclude the
 * scanner was broken. The payload is already fixed by the contract
 * (`toPairingUri`), so encoding it is the small honest version of the spec's
 * "QR rendering is per-surface" note.
 *
 * A client component because the code changes without a navigation — pressing
 * `New code` must redraw this, and a server-rendered QR could not.
 *
 * The matrix becomes `<rect>` elements rather than `qrcode`'s SVG string
 * dropped through `dangerouslySetInnerHTML`. The string would be safe — it is
 * generated from a URI our own server built — but "safe because of where the
 * input came from" is an argument that has to be re-made every time someone
 * edits the call site, and there is no reason to take that on for a grid of
 * squares.
 *
 * `--ink` on `--paper` rather than black on white: DESIGN.md forbids pure
 * #FFF/#000 in either scheme. They measure 18.6:1, far beyond what a scanner
 * needs. The values are literal because an SVG `fill` cannot read a CSS custom
 * property that is only defined on an ancestor in every engine, and a QR that
 * renders as nothing in one browser is worse than a QR that ignores the dark
 * scheme — the code beneath it is the accessible path either way.
 */
export function PairingQr({ uri, spent }: { uri: string; spent: boolean }): React.ReactElement {
  const qr = QRCode.create(uri, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const data = qr.modules.data;

  // One quiet-zone module each side; the module's hairline frame draws the rest.
  const quiet = 1;
  const extent = size + quiet * 2;

  const cells: React.ReactElement[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (data[y * size + x] === 1) {
        cells.push(
          <rect key={`${x}-${y}`} x={x + quiet} y={y + quiet} width={1} height={1} fill="#17181A" />,
        );
      }
    }
  }

  return (
    <svg
      className={spent ? `${styles.qr} ${styles.qrSpent}` : styles.qr}
      viewBox={`0 0 ${extent} ${extent}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={
        spent
          ? 'Expired pairing QR code. Ask for a new code.'
          : 'Pairing QR code. Scan it with the Dossier app on your phone.'
      }
    >
      <rect x={0} y={0} width={extent} height={extent} fill="#FBFBF9" />
      {cells}
    </svg>
  );
}
