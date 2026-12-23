import { rename } from 'fs/promises'

/** Errores de Windows cuando otro proceso (antivirus, indexador, copia de seguridad) tiene el archivo abierto. */
const RETRYABLE_FS = new Set(['EPERM', 'EBUSY', 'EACCES'])

/** `rename` con reintentos: en Windows reemplazar un archivo abierto por otro proceso falla un momento. */
export async function renameWithRetry(
  from: string,
  to: string,
  doRename: (from: string, to: string) => Promise<void> = rename,
  delays = [50, 100, 200, 400, 800]
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await doRename(from, to)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (attempt >= delays.length || !code || !RETRYABLE_FS.has(code)) throw err
      await new Promise((r) => setTimeout(r, delays[attempt]))
    }
  }
}
