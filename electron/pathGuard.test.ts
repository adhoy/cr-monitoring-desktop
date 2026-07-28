import { describe, it, expect } from 'vitest'
import path from 'path'
import { authorizePath, assertAuthorizedPath } from './pathGuard'

/**
 * The pathGuard is what stops a compromised renderer turning the file IPC
 * endpoints (`kpi:readTextFile`, `kpi:writeTextFile`, `kpi:parse`,
 * `kpi:exportRaw`) into an arbitrary-filesystem read/write primitive — reading
 * `id_rsa`, or dropping a `.bat` into the Startup folder. Only paths the user
 * actually chose in a native dialog may pass (§31).
 *
 * Note the module keeps one process-wide Set, so these tests share state; each
 * one authorises its own distinct paths rather than assuming a clean slate.
 */

describe('assertAuthorizedPath', () => {
  it('rejects a path that was never chosen in a dialog', () => {
    expect(() => assertAuthorizedPath('C:/Users/adhy/.ssh/id_rsa')).toThrow(/Unauthorized file path/)
  })

  it('rejects empty and nullish input', () => {
    expect(() => assertAuthorizedPath('')).toThrow(/Unauthorized file path/)
    expect(() => assertAuthorizedPath(undefined as unknown as string)).toThrow(/Unauthorized file path/)
  })

  it('allows a path once it has been authorised', () => {
    const p = path.resolve('C:/data/counters.csv')
    expect(() => assertAuthorizedPath(p)).toThrow()
    authorizePath(p)
    expect(() => assertAuthorizedPath(p)).not.toThrow()
  })

  it('canonicalises, so traversal spellings cannot defeat it', () => {
    // Built from the real cwd so the assertions hold on Windows and POSIX alike:
    // `path.resolve` only understands `C:\…` and backslash separators on Windows.
    const target = path.resolve('data', 'cellist.csv')
    authorizePath(target)
    expect(() => assertAuthorizedPath(target)).not.toThrow()
    // Same file, spelled with a detour — must resolve to the same key.
    expect(() => assertAuthorizedPath(path.resolve('data', '..', 'data', 'cellist.csv'))).not.toThrow()
    expect(() => assertAuthorizedPath(path.join(process.cwd(), 'data', 'cellist.csv'))).not.toThrow()
  })

  it.runIf(process.platform === 'win32')('treats backslash spellings as the same file on Windows', () => {
    const target = path.resolve('C:/winonly/cellist.csv')
    authorizePath(target)
    expect(() => assertAuthorizedPath('C:\\winonly\\cellist.csv')).not.toThrow()
    expect(() => assertAuthorizedPath('C:\\winonly\\..\\winonly\\cellist.csv')).not.toThrow()
  })

  it('authorising one file does not authorise its siblings or its directory', () => {
    // Authorisation is per-file, never per-folder: picking one CSV out of a
    // directory must not grant read access to everything beside it.
    const picked = path.resolve('C:/secrets/allowed.csv')
    authorizePath(picked)
    expect(() => assertAuthorizedPath(picked)).not.toThrow()
    expect(() => assertAuthorizedPath(path.resolve('C:/secrets/other.csv'))).toThrow(/Unauthorized/)
    expect(() => assertAuthorizedPath(path.resolve('C:/secrets'))).toThrow(/Unauthorized/)
    expect(() => assertAuthorizedPath(path.resolve('C:/secrets/sub/deep.csv'))).toThrow(/Unauthorized/)
  })

  it('ignores empty authorisation attempts', () => {
    authorizePath('')
    expect(() => assertAuthorizedPath('')).toThrow(/Unauthorized file path/)
  })
})
