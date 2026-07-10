import path from 'path'

/**
 * Paths the user has explicitly authorised by choosing them in a native dialog
 * (openFileDialog / openSaveDialog). The file-read/write IPC endpoints only ever
 * receive a path the renderer first obtained from such a dialog, so gating them
 * on this set means a compromised or malicious renderer cannot turn them into an
 * arbitrary-filesystem read/write primitive (e.g. read `id_rsa`, drop a `.bat`
 * in the Startup folder). Paths are canonicalised with `path.resolve` so trivial
 * separator/`.`/`..` differences don't defeat the check.
 */
const authorized = new Set<string>()

/** Record a dialog-selected path as authorised for later read/write. */
export function authorizePath(p: string): void {
  if (p) authorized.add(path.resolve(p))
}

/** Throw unless `p` was previously authorised via a native dialog. */
export function assertAuthorizedPath(p: string): void {
  if (!p || !authorized.has(path.resolve(p))) {
    throw new Error('Unauthorized file path — pick the file through the dialog first')
  }
}
