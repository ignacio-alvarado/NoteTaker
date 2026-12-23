import { net } from 'electron'
import tls from 'tls'
import { log } from './log'

/**
 * `fetch` sobre la red de Chromium: usa el proxy y el almacén de certificados del sistema, igual
 * que el navegador. El `fetch` de Node no los usa, y en Windows falla con antivirus que inspeccionan
 * HTTPS (Avast, Kaspersky, ESET…) o con proxys corporativos aunque el navegador funcione.
 */
export const systemFetch: typeof fetch = (input, init) =>
  net.fetch(input instanceof URL ? input.toString() : input, init)

/**
 * Añade los certificados raíz del sistema a los de Node, para lo que sigue usando el `fetch` de
 * Node (SDKs de OpenAI y Anthropic, descarga de modelos).
 */
export function trustSystemCertificates(): void {
  try {
    const certs = new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])
    tls.setDefaultCACertificates([...certs])
  } catch (err) {
    log.error('net', 'could not load system certificates', err)
  }
}
