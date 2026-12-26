// Consulta de contribuyentes (API ConsultaRuc). Solo backend: usa CONSULTA_RUC_API_KEY.
// Nunca loguear el número consultado, la URL, los nombres ni la clave.

export interface DireccionContribuyente {
  tipoVia: string | null
  nombreVia: string | null
  codigoZona: string | null
  tipoZona: string | null
  numero: string | null
  interior: string | null
  lote: string | null
  departamento: string | null
  manzana: string | null
  kilometro: string | null
}

export interface Contribuyente {
  ruc: string
  razonSocial: string | null
  estado: string | null
  condicion: string | null
  ubigeo: string | null
  direccion: DireccionContribuyente
  enPadron: boolean
  fueraDePadronDesde: string | null
  actualizadoEn: string
}

export type ResultadoConsulta =
  | { tipo: 'encontrado'; contribuyente: Contribuyente }
  | { tipo: 'no-encontrado' }
  | { tipo: 'numero-invalido' }
  | { tipo: 'no-disponible' }

export function rucValido(ruc: string): boolean {
  if (!/^\d{11}$/.test(ruc)) return false
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]
  const suma = pesos.reduce((s, p, i) => s + p * Number(ruc[i]), 0)
  return (11 - (suma % 11)) % 10 === Number(ruc[10])
}

const TIMEOUT_MS = 5_000
const MAX_REINTENTOS = 2
const ESPERA_BASE_MS = 300
const TTL_ENCONTRADO_MS = 24 * 60 * 60 * 1000
const TTL_NO_ENCONTRADO_MS = 10 * 60 * 1000
const MAX_CACHE = 1000

const cache = new Map<string, { expira: number; resultado: ResultadoConsulta }>()

export function limpiarCacheConsulta() {
  cache.clear()
}

function guardar(numero: string, resultado: ResultadoConsulta, ttl: number) {
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string)
  cache.set(numero, { expira: Date.now() + ttl, resultado })
  return resultado
}

function falla(motivo: string): ResultadoConsulta {
  console.error(`[consulta-ruc] ${motivo}`)
  return { tipo: 'no-disponible' }
}

const dormir = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function consultarContribuyente(
  rucODni: string,
  { fetchFn = fetch, esperar = dormir }: { fetchFn?: typeof fetch; esperar?: (ms: number) => Promise<void> } = {},
): Promise<ResultadoConsulta> {
  // Sin completar ni recortar dígitos: solo se quitan espacios.
  const numero = rucODni.replace(/\s/g, '')
  if (!/^\d{8}$/.test(numero) && !rucValido(numero)) return { tipo: 'numero-invalido' }

  const enCache = cache.get(numero)
  if (enCache && enCache.expira > Date.now()) return enCache.resultado

  const baseUrl = (process.env.CONSULTA_RUC_URL || '').replace(/\/$/, '')
  const apiKey = process.env.CONSULTA_RUC_API_KEY
  if (!baseUrl || !apiKey) return falla('Error de configuración: faltan CONSULTA_RUC_URL/CONSULTA_RUC_API_KEY')

  for (let intento = 0; ; intento++) {
    let status = 0
    let body: (Record<string, unknown> & Partial<Contribuyente>) | null = null
    try {
      const response = await fetchFn(`${baseUrl}/ruc/${numero}`, {
        headers: { 'x-api-key': apiKey, Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      status = response.status
      body = await response.json().catch(() => null)
    } catch {
      status = 0 // error de red o tiempo agotado
    }

    if (status === 200 && typeof body?.ruc === 'string' && body.direccion) {
      return guardar(numero, { tipo: 'encontrado', contribuyente: body as unknown as Contribuyente }, TTL_ENCONTRADO_MS)
    }
    if (status === 404 && body?.type === 'urn:consulta-ruc:ruc-no-encontrado') {
      return guardar(numero, { tipo: 'no-encontrado' }, TTL_NO_ENCONTRADO_MS)
    }
    if (status === 400 && body?.type === 'urn:consulta-ruc:ruc-invalido') return { tipo: 'numero-invalido' }
    if (status === 403 && body?.message === 'Forbidden') return falla('Error de configuración: API key ausente o incorrecta')

    const reintentable = status === 0 || status === 429 || status >= 500
    // Un 200 con cuerpo ilegible (p. ej. cortado por el tiempo límite) no es reintentable.
    if (!reintentable) return falla(`Error de integración (HTTP ${status}): revisar CONSULTA_RUC_URL y el formato de respuesta`)
    if (intento >= MAX_REINTENTOS) return falla(`Servicio no disponible (${status ? `HTTP ${status}` : 'sin respuesta'})`)

    await esperar(ESPERA_BASE_MS * 2 ** intento + Math.random() * ESPERA_BASE_MS)
  }
}
