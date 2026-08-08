import { isDeviceId } from '@dossier/contract';
import { ARTIFACT_KINDS, type ArtifactKind } from './artifacts';

// The blob pathname is what binds an uploaded file to the device that uploaded
// it, and it is the whole of the answer to "could a device register another
// device's file as its own report".
//
// The upload-token route refuses to mint a token for a pathname outside the
// authenticated device's own prefix, and `publishReport` refuses to register a
// pathname outside the publishing device's prefix. Since the only way a blob
// comes to exist under `reports/<deviceId>/` is a token minted for that device,
// a pathname under that prefix could only have been written by that device.
//
// The device id is `@dossier/contract`'s `Device.id`, and `isDeviceId` is its
// guard. That matters here more than anywhere else in the feature: the id is
// interpolated into a regex below, so an id of an unexpected shape would be a
// regex injection into the check that carries the feature's authorisation.
//
// Kept pure and separate from the store so both call sites read the same rule
// from the same place, and so it can be tested without Mongo or Blob.

const UPLOAD_ID_PATTERN = '[A-Za-z0-9_-]{22}';
const EXTENSION: Record<ArtifactKind, string> = {
  source: 'md',
  distilled: 'md',
  html: 'html',
};

/** Every blob this feature writes lives under this prefix, and nothing else does. */
export function devicePrefix(deviceId: string): string {
  return `reports/${deviceId}/`;
}

/** The pathname a publisher must ask for, given its device, an upload id and a kind. */
export function artifactPathname(deviceId: string, uploadId: string, kind: ArtifactKind): string {
  return `${devicePrefix(deviceId)}${uploadId}/${kind}.${EXTENSION[kind]}`;
}

const KINDS_ALTERNATION = ARTIFACT_KINDS.join('|');

/**
 * Is `pathname` a well-formed artifact path belonging to this device?
 *
 * Anchored, with a closed alphabet and a fixed shape, so a traversal segment
 * (`..`), an absolute path, or another device's id cannot satisfy it. Note that
 * Vercel Blob appends a random suffix to the final segment when
 * `addRandomSuffix` is set, so the trailing extension is matched with an
 * optional suffix rather than pinned exactly.
 */
export function isOwnArtifactPathname(pathname: string, deviceId: string): boolean {
  if (!isDeviceId(deviceId)) return false;
  const pattern = new RegExp(
    `^reports/${deviceId}/${UPLOAD_ID_PATTERN}/(?:${KINDS_ALTERNATION})(?:-[A-Za-z0-9]+)?\\.(?:md|html)$`,
  );
  return pattern.test(pathname);
}
