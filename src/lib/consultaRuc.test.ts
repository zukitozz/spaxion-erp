import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { consultarContribuyente, limpiarCacheConsulta, rucValido } from './consultaRuc'

// Números inventados y respuestas simuladas: estas pruebas no llaman a la API real.
const CLAVE = 'clave-de-prueba'
const RUC = '20123456786'
const logs: string[] = []
console.error = (...args: unknown[]) => { logs.push(args.join(' ')) }

beforeEach(() => {
  process.env.CONSULTA_RUC_URL = 'https://ejemplo.invalid/v1'
  process.env.CONSULTA_RUC_API_KEY = CLAVE
  limpiarCacheConsulta()
  logs.length = 0
})

const contribuyente = {
  ruc: '10012345670', razonSocial: 'PEREZ PRUEBA JUAN', estado: 'ESTADO NUEVO', condicion: null,
  ubigeo: '010101', direccion: { tipoVia: null }, enPadron: true, fueraDePadronDesde: null, actualizadoEn: '2026-12-23T00:00:00Z',
}

function simular(status: number, body: unknown) {
  const llamadas: string[] = []
  const fetchFn = (async (url: string) => {
    llamadas.push(url)
    if (status === 0) throw new Error('tiempo agotado')
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  return { llamadas, opciones: { fetchFn, esperar: async () => {} } }
}

test('número inválido no llama a la API', async () => {
  const { llamadas, opciones } = simular(200, contribuyente)
  for (const numero of ['1234567', '123456789', '20123456780', 'abcdefgh', '']) {
    assert.deepEqual(await consultarContribuyente(numero, opciones), { tipo: 'numero-invalido' })
  }
  assert.equal(llamadas.length, 0)
  assert.ok(rucValido(RUC))
})

test('DNI conserva ceros; la respuesta conserva null, ubigeo y estados desconocidos; usa caché', async () => {
  const { llamadas, opciones } = simular(200, contribuyente)
  const primero = await consultarContribuyente(' 01234567 ', opciones)
  assert.deepEqual(primero, { tipo: 'encontrado', contribuyente })
  assert.deepEqual(await consultarContribuyente('01234567', opciones), primero)
  assert.deepEqual(llamadas, ['https://ejemplo.invalid/v1/ruc/01234567'])
})

test('404 con type esperado: no encontrado, sin reintentos', async () => {
  const { llamadas, opciones } = simular(404, { type: 'urn:consulta-ruc:ruc-no-encontrado' })
  assert.deepEqual(await consultarContribuyente(RUC, opciones), { tipo: 'no-encontrado' })
  assert.equal(llamadas.length, 1)
})

for (const [status, body, registro] of [
  [403, { message: 'Forbidden' }, 'configuración'],
  [403, { message: 'Missing Authentication Token' }, 'integración'],
  [404, {}, 'integración'],
] as const) {
  test(`${status} ${JSON.stringify(body)}: error de ${registro}, sin reintentos ni datos en el log`, async () => {
    const { llamadas, opciones } = simular(status, body)
    assert.deepEqual(await consultarContribuyente(RUC, opciones), { tipo: 'no-disponible' })
    assert.equal(llamadas.length, 1)
    assert.match(logs[0], new RegExp(registro))
    assert.ok(!logs.join().includes(CLAVE) && !logs.join().includes(RUC))
  })
}

for (const status of [429, 500, 503, 0]) {
  test(`${status || 'tiempo agotado'}: reintenta 2 veces y no se guarda en caché`, async () => {
    const { llamadas, opciones } = simular(status, {})
    assert.deepEqual(await consultarContribuyente(RUC, opciones), { tipo: 'no-disponible' })
    assert.equal(llamadas.length, 3)
    await consultarContribuyente(RUC, opciones)
    assert.equal(llamadas.length, 6)
  })
}
