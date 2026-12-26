'use client'

import { Fragment, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { ClienteHistorialLink } from '@/components/ClienteHistorialLink'
import { Spinner } from '@/components/Spinner'
import { Pagination } from '@/components/Pagination'
import { useToast } from '@/components/Toast'
import { useConfirm } from '@/components/ConfirmDialog'
import { imprimirTicket, puedeImprimirTicket, type TicketEmpresaInfo } from '@/lib/ticket'
import { SearchSelect } from '@/components/SearchSelect'
import { ConsultaDocumento } from '@/components/ConsultaDocumento'
import { ReceptorFacturaFields } from '@/components/ReceptorFacturaFields'
import { RECEPTOR_VACIO, receptorCompleto, receptorDeCliente, type ReceptorFactura } from '@/lib/ruc'

const FACTURAS_PAGE_SIZE = 10
const RECARGO_TARJETA_PORCENTAJE = 5

interface Cliente {
  id: string
  nombre: string
  dni?: string | null
  ruc?: string | null
  carnetExtranjeria?: string | null
  razonSocial?: string | null
}

interface Producto {
  id: string
  nombre: string
  precioVenta: number
  stock: number
}

interface Tratamiento {
  id: string
  nombre: string
  precio: number
  activo: boolean
}

interface FacturaItemForm {
  id: string
  productoId: string
  tratamientoId: string
  nombre: string
  cantidad: number
  precioUnit: number
  esteticistaId: string
  comision: string
}

interface FacturaItem {
  id: string
  nombre: string
  cantidad: number
  precioUnit: number
  total: number
  precioCatalogo: number | null
}

interface Factura {
  id: string
  cliente: Cliente
  tipo: 'BOLETA' | 'FACTURA' | 'NOTA_VENTA'
  total: number
  metodoPago: string
  estado: string
  items: FacturaItem[]
  numeracionComprobante: string | null
  enviado: boolean
  errors: string | null
  url: string | null
  fechaHora: string | null
  montoLetras: string | null
  gravadas: number | null
  igv: number | null
  pagoEfectivo: number | null
  pagoTarjeta: number | null
  pagoYape: number | null
  pagoTransferencia: number | null
  pagoDeposito: number | null
  receptorRuc: string | null
  receptorRazonSocial: string | null
  receptorDireccion: string | null
}

interface PendienteProducto {
  id: string
  cantidad: number
  precioUnit: number
  precioCatalogo: number
  producto: { id: string; nombre: string }
}

interface PendienteTratamiento {
  id: string
  nombre: string
  precio: number
  precioCatalogo: number
  enCurso?: boolean
}

interface PaqueteAbierto {
  id: string
  nombre: string
  sesionesTotal: number
  sesionesUsadas: number
  precioTotal: number
  pagado: number
  saldo: number
}

interface Pendiente {
  id: string
  horaInicio: string
  cabina: { id: string; nombre: string } | null
  tratamientos: PendienteTratamiento[]
  productos: PendienteProducto[]
}

const createInitialItem = (): FacturaItemForm => ({ id: crypto.randomUUID(), productoId: '', tratamientoId: '', nombre: '', cantidad: 1, precioUnit: 0, esteticistaId: '', comision: '' })

const createInitialPago = () => ({ id: crypto.randomUUID(), metodo: 'EFECTIVO', monto: '' })

const metodoPagoLabels: Record<string, string> = {
  EFECTIVO: 'Efectivo',
  TARJETA: 'Tarjeta',
  YAPE: 'Yape',
  PLIN: 'Plin',
  TRANSFERENCIA: 'Transferencia',
  DEPOSITO: 'Depósito',
  MIXTO: 'Mixto',
}

function desglosePago(factura: Pick<Factura, 'pagoEfectivo' | 'pagoTarjeta' | 'pagoYape' | 'pagoTransferencia' | 'pagoDeposito'>) {
  return [
    ['Efectivo', factura.pagoEfectivo],
    ['Tarjeta', factura.pagoTarjeta],
    ['Yape/Plin', factura.pagoYape],
    ['Transferencia', factura.pagoTransferencia],
    ['Depósito', factura.pagoDeposito],
  ].filter((fila): fila is [string, number] => typeof fila[1] === 'number' && fila[1] > 0)
}

function hoyISO() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** true si el precio acordado difiere del precio de catálogo (no es un descuento, es un cambio de precio base). */
function precioFueModificado(precio: number, precioCatalogo: number) {
  return Math.abs(precio - precioCatalogo) > 0.005
}

function FacturacionContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const toast = useToast()
  const confirmar = useConfirm()
  const [atencionIdOrigen] = useState(() => searchParams.get('atencionId') || '')
  const [mostrarFormulario, setMostrarFormulario] = useState(
    () => Boolean(searchParams.get('atencionId') || searchParams.get('clienteId')),
  )

  const [clientes, setClientes] = useState<Cliente[]>([])
  const [productos, setProductos] = useState<Producto[]>([])
  const [tratamientos, setTratamientos] = useState<Tratamiento[]>([])
  const [esteticistas, setEsteticistas] = useState<{ id: string; name: string }[]>([])
  const [facturas, setFacturas] = useState<Factura[]>([])
  const [pendientes, setPendientes] = useState<Pendiente[]>([])
  // Paquetes abiertos del cliente: opcionales, arrancan sin marcar. Al marcarlos se cobra su saldo y se cierran.
  const [paquetesAbiertos, setPaquetesAbiertos] = useState<PaqueteAbierto[]>([])
  const [paquetesIncluidos, setPaquetesIncluidos] = useState<Record<string, boolean>>({})
  // Líneas pendientes que NO se cobran en este comprobante (siguen pendientes para otra ocasión).
  const [excluidos, setExcluidos] = useState<Record<string, boolean>>({})
  const incluido = (id: string) => !excluidos[id]
  const { data: sessionData } = useSession()
  const puedeCancelarAtencion = sessionData?.user?.role === 'SUPERVISOR'
  const cancelarAtencionEnCurso = async (atencionId: string) => {
    if (!(await confirmar({ title: 'Cancelar atención', mensaje: 'Se cancelarán los tratamientos en curso de esta visita. ¿Continuar?' }))) return
    const res = await fetch(`/api/atenciones/${atencionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'cancelar' }) })
    if (!res.ok) {
      const data = await res.json().catch(() => null)
      toast.error(data?.error || 'No se pudo cancelar la atención')
      return
    }
    toast.success('Atención cancelada')
    const nuevos = await fetch(`/api/clientes/${form.clienteId}/pendientes`).then((r) => r.json()).catch(() => [])
    setPendientes(Array.isArray(nuevos) ? nuevos : [])
  }
  const alternarIncluido = (id: string) => setExcluidos((prev) => ({ ...prev, [id]: !prev[id] }))
  const [empresa, setEmpresa] = useState<TicketEmpresaInfo>({ nombreEmpresa: 'Spaxión Centro Estético' })
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  // Recargo por pagar con tarjeta: la casilla lo activa; `recargoManual` permite ajustar el monto calculado.
  const [aplicarRecargo, setAplicarRecargo] = useState(false)
  const [recargoManual, setRecargoManual] = useState<string | null>(null)
  const [guardandoPendiente, setGuardandoPendiente] = useState(false)
  const [reenviandoId, setReenviandoId] = useState<string | null>(null)

  const [form, setForm] = useState({
    clienteId: searchParams.get('clienteId') || '',
    tipo: 'BOLETA',
    metodoPago: 'EFECTIVO',
    pagoMixto: false,
    pagos: [createInitialPago()],
    items: [createInitialItem()],
  })
  // Empresa a la que se emite la factura; puede no ser el cliente registrado.
  const [receptor, setReceptor] = useState<ReceptorFactura>(RECEPTOR_VACIO)
  const clienteSeleccionado = clientes.find((cliente) => cliente.id === form.clienteId)
  // Factura con envío fallido cuyo receptor se está corrigiendo.
  const [facturaACorregir, setFacturaACorregir] = useState<Factura | null>(null)
  const [receptorCorregido, setReceptorCorregido] = useState<ReceptorFactura>(RECEPTOR_VACIO)
  const [busquedaFactura, setBusquedaFactura] = useState('')
  const [paginaFactura, setPaginaFactura] = useState(1)
  const [fechaFactura, setFechaFactura] = useState(() => hoyISO())

  const [clienteQuery, setClienteQuery] = useState('')
  const [showClienteDropdown, setShowClienteDropdown] = useState(false)
  const [nuevoClienteAbierto, setNuevoClienteAbierto] = useState(false)
  const [nuevoCliente, setNuevoCliente] = useState({ nombre: '', tipoDocumento: 'DNI' as 'DNI' | 'RUC' | 'CE', numeroDocumento: '' })
  // Razón social traída por la consulta, junto al RUC al que pertenece.
  const [razonSocialConsultada, setRazonSocialConsultada] = useState({ ruc: '', razonSocial: '' })
  const [creandoCliente, setCreandoCliente] = useState(false)

  // Precio editado en caja para una línea pendiente puntual (tratamiento o producto ya
  // registrado en la atención). Si no se toca, se cobra el precio acordado al asignarlo.
  const [preciosTratamientoOverride, setPreciosTratamientoOverride] = useState<Record<string, string>>({})
  const [preciosProductoOverride, setPreciosProductoOverride] = useState<Record<string, string>>({})
  const [facturaExpandida, setFacturaExpandida] = useState<string | null>(null)

  const itemsValidos = useMemo(() => form.items.filter((item) => item.productoId || item.tratamientoId), [form.items])

  const precioTratamientoEfectivo = (linea: PendienteTratamiento) => {
    const override = preciosTratamientoOverride[linea.id]
    return override !== undefined && override !== '' ? Number(override) || 0 : linea.precio
  }
  const precioProductoEfectivo = (item: PendienteProducto) => {
    const override = preciosProductoOverride[item.id]
    return override !== undefined && override !== '' ? Number(override) || 0 : item.precioUnit
  }

  const subtotalPendientes = useMemo(
    () =>
      pendientes.reduce(
        (sum, pendiente) =>
          sum +
          pendiente.tratamientos.reduce((s, item) => s + (excluidos[item.id] ? 0 : precioTratamientoEfectivo(item)), 0) +
          pendiente.productos.reduce((s, item) => s + (excluidos[item.id] ? 0 : item.cantidad * precioProductoEfectivo(item)), 0),
        0,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendientes, excluidos, preciosTratamientoOverride, preciosProductoOverride],
  )
  const subtotalManual = useMemo(
    () => itemsValidos.reduce((sum, item) => sum + item.cantidad * item.precioUnit, 0),
    [itemsValidos],
  )
  const paquetesSeleccionados = paquetesAbiertos.filter((paquete) => paquetesIncluidos[paquete.id])
  const subtotalPaquetes = paquetesSeleccionados.reduce((sum, paquete) => sum + paquete.saldo, 0)
  const subtotal = subtotalPendientes + subtotalPaquetes + subtotalManual
  const hayPendientesIncluidos = pendientes.some((p) => p.tratamientos.some((t) => incluido(t.id)) || p.productos.some((i) => incluido(i.id)))
  // Con pago combinado, el recargo se calcula sobre lo que se paga con tarjeta; los montos de los
  // métodos suman el subtotal y el recargo se cobra aparte con tarjeta.
  const montoTarjeta = form.pagoMixto
    ? form.pagos.filter((p) => p.metodo === 'TARJETA').reduce((sum, p) => sum + (Number(p.monto) || 0), 0)
    : form.metodoPago === 'TARJETA' ? subtotal : 0
  const hayTarjeta = montoTarjeta > 0
  const recargoCalculado = Math.round(montoTarjeta * RECARGO_TARJETA_PORCENTAJE) / 100
  const recargo = hayTarjeta && aplicarRecargo
    ? Math.max(0, recargoManual !== null ? Number(recargoManual) || 0 : recargoCalculado)
    : 0
  const total = Math.round((subtotal + recargo) * 100) / 100

  const pagosDescuadrados = form.pagoMixto && Math.abs(subtotal - form.pagos.reduce((sum, p) => sum + (Number(p.monto) || 0), 0)) > 0.01

  const clientesFiltrados = useMemo(() => {
    const query = clienteQuery.trim().toLowerCase()
    if (!query) return []
    return clientes.filter((cliente) => cliente.nombre.toLowerCase().includes(query)).slice(0, 8)
  }, [clientes, clienteQuery])

  const facturasFiltradas = useMemo(() => {
    const query = busquedaFactura.trim().toLowerCase()
    if (!query) return facturas
    return facturas.filter((factura) =>
      (factura.numeracionComprobante || '').toLowerCase().includes(query) ||
      factura.cliente.nombre.toLowerCase().includes(query) ||
      (factura.receptorRazonSocial || '').toLowerCase().includes(query) ||
      (factura.receptorRuc || '').includes(query),
    )
  }, [facturas, busquedaFactura])

  const totalPaginasFactura = Math.max(1, Math.ceil(facturasFiltradas.length / FACTURAS_PAGE_SIZE))
  const paginaFacturaActual = Math.min(paginaFactura, totalPaginasFactura)
  const facturasPagina = facturasFiltradas.slice(
    (paginaFacturaActual - 1) * FACTURAS_PAGE_SIZE,
    paginaFacturaActual * FACTURAS_PAGE_SIZE,
  )

  useEffect(() => { setPaginaFactura(1) }, [busquedaFactura])

  const recentInvoices = loading ? (
    <p className="flex items-center gap-2 text-sm text-slate-500"><Spinner /> Cargando facturas...</p>
  ) : facturasPagina.length === 0 ? (
    <p className="text-sm text-slate-500">{facturas.length === 0 ? 'No hay facturas registradas para este día.' : 'No se encontraron facturas.'}</p>
  ) : (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            <th className="pb-3 pr-4">Fecha y hora</th>
            <th className="pb-3 pr-4">Cliente</th>
            <th className="pb-3 pr-4">Tipo</th>
            <th className="pb-3 pr-4">Comprobante</th>
            <th className="pb-3 pr-4 text-right">Total</th>
            <th className="pb-3 pr-4">Estado</th>
            <th className="pb-3">Acción</th>
          </tr>
        </thead>
        <tbody>
          {facturasPagina.map((factura) => {
            const expandida = facturaExpandida === factura.id
            const algunPrecioModificado = factura.items.some(
              (item) => item.precioCatalogo != null && precioFueModificado(item.precioUnit, item.precioCatalogo),
            )
            return (
              <Fragment key={factura.id}>
                <tr
                  onClick={() => setFacturaExpandida(expandida ? null : factura.id)}
                  className="cursor-pointer border-t border-[#eef1ec] hover:bg-slate-50"
                >
                  <td className="py-3 pr-4 whitespace-nowrap text-slate-600">
                    {factura.fechaHora ? new Date(factura.fechaHora).toLocaleString('es-PE') : '—'}
                  </td>
                  <td className="py-3 pr-4 font-semibold text-[#173d36]">
                    <ClienteHistorialLink clienteId={factura.cliente.id} nombre={factura.cliente.nombre} className="hover:text-emerald-700" />
                    {factura.receptorRuc && (
                      <span className="block text-xs font-normal text-slate-500">{factura.receptorRazonSocial} · RUC {factura.receptorRuc}</span>
                    )}
                  </td>
                  <td className="py-3 pr-4 text-slate-600">{factura.tipo}</td>
                  <td className="py-3 pr-4 text-slate-600">
                    {factura.numeracionComprobante || 'Sin comprobante'}
                    {algunPrecioModificado && (
                      <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">Precio modificado</span>
                    )}
                    {factura.metodoPago === 'MIXTO' ? (
                      <span
                        title={desglosePago(factura).map(([nombre, monto]) => `${nombre}: S/ ${monto.toFixed(2)}`).join(' · ')}
                        className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800"
                      >
                        Mixto
                      </span>
                    ) : (
                      <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                        {metodoPagoLabels[factura.metodoPago] || factura.metodoPago}
                      </span>
                    )}
                  </td>
                  <td className="py-3 pr-4 text-right font-semibold text-[#173d36]">S/ {factura.total.toFixed(2)}</td>
                  <td className="py-3 pr-4">
                    {factura.tipo === 'NOTA_VENTA' ? (
                      <span className="text-slate-500">No aplica</span>
                    ) : factura.enviado ? (
                      <span className="font-semibold text-[#1d6f50]">✓ Enviado a SUNAT</span>
                    ) : (
                      <span className="font-semibold text-rose-700">Error al enviar</span>
                    )}
                    {factura.errors && !factura.enviado && (
                      <p className="mt-1 max-w-xs text-xs text-rose-700">{factura.errors}</p>
                    )}
                  </td>
                  <td className="py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {factura.enviado && factura.url ? (
                        <a
                          href={factura.url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(event) => event.stopPropagation()}
                          className="rounded-full border border-[#00483f] px-4 py-1.5 text-xs font-bold text-[#00483f] transition hover:bg-[#00483f] hover:text-white"
                        >
                          Ver PDF
                        </a>
                      ) : (
                        !puedeImprimirTicket(factura.tipo) && <span className="text-slate-400">—</span>
                      )}
                      {puedeImprimirTicket(factura.tipo) && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            void imprimirTicket(factura, empresa)
                          }}
                          className="rounded-full border border-slate-300 px-4 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100"
                        >
                          Reimprimir
                        </button>
                      )}
                      {!factura.enviado && factura.tipo !== 'NOTA_VENTA' && (
                        <button
                          type="button"
                          disabled={reenviandoId === factura.id}
                          onClick={(event) => {
                            event.stopPropagation()
                            void handleReenviar(factura.id)
                          }}
                          className="rounded-full border border-rose-300 px-4 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
                        >
                          {reenviandoId === factura.id ? 'Reenviando...' : 'Reenviar a SUNAT'}
                        </button>
                      )}
                      {!factura.enviado && factura.tipo === 'FACTURA' && (
                        <button
                          type="button"
                          disabled={reenviandoId === factura.id}
                          onClick={(event) => {
                            event.stopPropagation()
                            setReceptorCorregido(RECEPTOR_VACIO)
                            setFacturaACorregir(factura)
                          }}
                          className="rounded-full border border-[#00483f] px-4 py-1.5 text-xs font-bold text-[#00483f] transition hover:bg-[#00483f] hover:text-white disabled:opacity-50"
                        >
                          Corregir RUC y reenviar
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                {expandida && (
                  <tr className="border-t border-[#eef1ec] bg-slate-50/60">
                    <td colSpan={7} className="py-3 pr-4">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            <th className="pb-1 pr-3">Item</th>
                            <th className="pb-1 pr-3 text-right">Cant.</th>
                            <th className="pb-1 pr-3 text-right">Precio catálogo</th>
                            <th className="pb-1 pr-3 text-right">Precio cobrado</th>
                            <th className="pb-1 pr-3 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {factura.items.map((item) => {
                            const modificado = item.precioCatalogo != null && precioFueModificado(item.precioUnit, item.precioCatalogo)
                            return (
                              <tr key={item.id} className="border-t border-slate-200/70">
                                <td className="py-1.5 pr-3 text-slate-700">
                                  {item.nombre}
                                  {modificado && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">Precio modificado</span>}
                                </td>
                                <td className="py-1.5 pr-3 text-right text-slate-600">{item.cantidad}</td>
                                <td className="py-1.5 pr-3 text-right text-slate-600">{item.precioCatalogo != null ? `S/ ${item.precioCatalogo.toFixed(2)}` : '—'}</td>
                                <td className={`py-1.5 pr-3 text-right ${modificado ? 'font-semibold text-amber-800' : 'text-slate-600'}`}>S/ {item.precioUnit.toFixed(2)}</td>
                                <td className="py-1.5 pr-3 text-right font-semibold text-slate-700">S/ {item.total.toFixed(2)}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )

  const loadFacturas = async (fecha: string) => {
    const res = await fetch(`/api/facturacion?fecha=${fecha}`)
    const data = await res.json()
    setFacturas(Array.isArray(data) ? data : [])
    setLoading(false)
  }

  const loadData = async () => {
    const [clientesRes, productosRes, tratamientosRes, ajustesRes, esteticistasRes] = await Promise.all([
      fetch('/api/clientes'),
      fetch('/api/productos'),
      fetch('/api/tratamientos'),
      fetch('/api/ajustes'),
      fetch('/api/usuarios/esteticistas'),
    ])

    const [clientesData, productosData, tratamientosData, ajustesData, esteticistasData] = await Promise.all([
      clientesRes.json(),
      productosRes.json(),
      tratamientosRes.json(),
      ajustesRes.ok ? ajustesRes.json() : Promise.resolve(null),
      esteticistasRes.ok ? esteticistasRes.json() : Promise.resolve([]),
    ])
    setEsteticistas(Array.isArray(esteticistasData) ? esteticistasData : [])

    setClientes(Array.isArray(clientesData) ? clientesData : [])
    setProductos(Array.isArray(productosData) ? productosData : [])
    setTratamientos(Array.isArray(tratamientosData) ? tratamientosData.filter((t: Tratamiento) => t.activo) : [])
    if (ajustesData) {
      setEmpresa({
        nombreEmpresa: ajustesData.nombreEmpresa || 'Spaxión Centro Estético',
        ruc: ajustesData.ruc || null,
        razonSocial: ajustesData.razonSocial || null,
        direccionFiscal: ajustesData.direccionFiscal || null,
      })
    }
  }

  useEffect(() => {
    void loadData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    void loadFacturas(fechaFactura)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fechaFactura])

  useEffect(() => {
    setPreciosTratamientoOverride({})
    setPreciosProductoOverride({})
    setExcluidos({})
    setPaquetesIncluidos({})
    if (!form.clienteId) {
      setPendientes([])
      setPaquetesAbiertos([])
      return
    }
    fetch(`/api/clientes/${form.clienteId}/paquetes-abiertos`)
      .then((res) => res.json())
      .then((data) => setPaquetesAbiertos(Array.isArray(data) ? data : []))
      .catch(() => setPaquetesAbiertos([]))
    fetch(`/api/clientes/${form.clienteId}/pendientes`)
      .then((res) => res.json())
      .then((data) => {
        const lista: Pendiente[] = Array.isArray(data) ? data : []
        setPendientes(lista)
        // Las líneas aún en curso son opcionales: arrancan sin marcar (siguen en curso si no se cobran).
        setExcluidos(Object.fromEntries(lista.flatMap((p) => p.tratamientos.filter((t) => t.enCurso).map((t) => [t.id, true]))))
      })
  }, [form.clienteId])

  useEffect(() => {
    if (!form.clienteId || clienteQuery) return
    const match = clientes.find((cliente) => cliente.id === form.clienteId)
    if (match) setClienteQuery(match.nombre)
  }, [clientes, form.clienteId, clienteQuery])

  const seleccionarCliente = (cliente: Cliente) => {
    setForm((prev) => ({ ...prev, clienteId: cliente.id }))
    setClienteQuery(cliente.nombre)
    setShowClienteDropdown(false)
    setNuevoClienteAbierto(false)
  }

  const handleClienteQueryChange = (value: string) => {
    setClienteQuery(value)
    setShowClienteDropdown(true)
    setNuevoClienteAbierto(false)
    if (form.clienteId) setForm((prev) => ({ ...prev, clienteId: '' }))
  }

  const handleCrearCliente = async () => {
    if (!nuevoCliente.nombre.trim() || !nuevoCliente.numeroDocumento.trim()) return
    setCreandoCliente(true)
    const response = await fetch('/api/clientes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nombre: nuevoCliente.nombre,
        dni: nuevoCliente.tipoDocumento === 'DNI' ? nuevoCliente.numeroDocumento : null,
        ruc: nuevoCliente.tipoDocumento === 'RUC' ? nuevoCliente.numeroDocumento : null,
        carnetExtranjeria: nuevoCliente.tipoDocumento === 'CE' ? nuevoCliente.numeroDocumento : null,
        razonSocial: nuevoCliente.tipoDocumento === 'RUC' && razonSocialConsultada.ruc === nuevoCliente.numeroDocumento.replace(/\s/g, '')
          ? razonSocialConsultada.razonSocial
          : null,
      }),
    })
    const data = await response.json()
    setCreandoCliente(false)

    if (!response.ok) {
      toast.error(data.error || 'No se pudo registrar el cliente')
      return
    }

    setClientes((prev) => [data, ...prev])
    seleccionarCliente(data)
  }

  const handleSeleccionarClienteVarios = () => {
    const clienteVarios = clientes.find((cliente) => cliente.dni === '0')
    if (clienteVarios) {
      seleccionarCliente(clienteVarios)
    } else {
      toast.error('No se encontró el cliente "Clientes Varios". Contacta a soporte.')
    }
  }

  const updateItem = (index: number, changes: Partial<FacturaItemForm>) => {
    setForm((current) => ({
      ...current,
      items: current.items.map((item, idx) => (idx === index ? { ...item, ...changes } : item)),
    }))
  }

  const selectItem = (index: number, value: string) => {
    if (!value) {
      updateItem(index, { productoId: '', tratamientoId: '', nombre: '', precioUnit: 0 })
      return
    }
    const [tipo, id] = value.split(':')
    if (tipo === 'p') {
      const producto = productos.find((item) => item.id === id)
      updateItem(index, { productoId: id, tratamientoId: '', nombre: producto?.nombre || '', precioUnit: producto?.precioVenta || 0 })
    } else {
      const tratamiento = tratamientos.find((item) => item.id === id)
      updateItem(index, { productoId: '', tratamientoId: id, nombre: tratamiento?.nombre || '', precioUnit: tratamiento?.precio || 0 })
    }
  }

  const handleAddItem = () => {
    setForm((current) => ({ ...current, items: [...current.items, createInitialItem()] }))
  }

  const handleRemoveItem = (index: number) => {
    setForm((current) => ({ ...current, items: current.items.filter((_, idx) => idx !== index) }))
  }

  const resetForm = () => {
    setAplicarRecargo(false)
    setRecargoManual(null)
    setForm({
      clienteId: '',
      tipo: 'BOLETA',
      metodoPago: 'EFECTIVO',
      pagoMixto: false,
      pagos: [createInitialPago()],
      items: [createInitialItem()],
    })
    setReceptor(RECEPTOR_VACIO)
    setClienteQuery('')
    setNuevoClienteAbierto(false)
    setNuevoCliente({ nombre: '', tipoDocumento: 'DNI', numeroDocumento: '' })
    setPreciosTratamientoOverride({})
    setPreciosProductoOverride({})
  }

  // Bloqueo síncrono contra doble clic: `submitting` solo se activa tras confirmar, y el estado de React no es inmediato.
  const emitiendoRef = useRef(false)
  const handleSubmit = async () => {
    if (emitiendoRef.current) return
    emitiendoRef.current = true
    try {
      await emitirComprobante()
    } finally {
      emitiendoRef.current = false
      setSubmitting(false)
    }
  }

  const emitirComprobante = async () => {
    if (!form.clienteId) return
    if (!hayPendientesIncluidos && paquetesSeleccionados.length === 0 && itemsValidos.length === 0) return
    if (submitting) return
    const aceptado = await confirmar({
      title: 'Registrar comprobante',
      mensaje: form.tipo === 'NOTA_VENTA'
        ? 'Se registrará la nota de venta y el cobro quedará pendiente del próximo cierre de turno.'
        : 'Se registrará el comprobante, se enviará a SUNAT y el cobro quedará pendiente del próximo cierre de turno.',
      detalle: [
        `Cliente: ${clienteQuery}`,
        `Tipo: ${form.tipo.replace('_', ' ')}`,
        ...(form.tipo === 'FACTURA' ? [`Factura a: ${receptor.razonSocial} (RUC ${receptor.ruc})`] : []),
        `Pago: ${form.pagoMixto ? 'Mixto' : form.metodoPago}`,
        ...(recargo > 0 ? [`Recargo tarjeta: S/ ${recargo.toFixed(2)}`] : []),
        `Total: S/ ${total.toFixed(2)}`,
      ],
      textoConfirmar: 'Registrar',
    })
    if (!aceptado) return
    setSubmitting(true)

    const preciosTratamiento = Object.fromEntries(
      Object.entries(preciosTratamientoOverride)
        .filter(([, valor]) => valor !== '' && Number.isFinite(Number(valor)))
        .map(([id, valor]) => [id, Number(valor)]),
    )
    const preciosProducto = Object.fromEntries(
      Object.entries(preciosProductoOverride)
        .filter(([, valor]) => valor !== '' && Number.isFinite(Number(valor)))
        .map(([id, valor]) => [id, Number(valor)]),
    )

    const response = await fetch('/api/facturacion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clienteId: form.clienteId,
        tratamientoLineIds: pendientes.flatMap((pendiente) => pendiente.tratamientos.filter((t) => incluido(t.id)).map((t) => t.id)),
        productoLineIds: pendientes.flatMap((pendiente) => pendiente.productos.filter((p) => incluido(p.id)).map((p) => p.id)),
        paqueteIds: paquetesSeleccionados.map((paquete) => paquete.id),
        preciosTratamiento,
        preciosProducto,
        tipo: form.tipo,
        receptor: form.tipo === 'FACTURA' ? receptor : undefined,
        metodoPago: form.metodoPago,
        recargo,
        pagos: form.pagoMixto ? form.pagos.map((p) => ({ metodo: p.metodo, monto: Number(p.monto) || 0 })) : undefined,
        items: itemsValidos,
      }),
    })
    const data = await response.json().catch(() => null)
    setSubmitting(false)

    if (!response.ok) {
      toast.error(data?.error || 'No se pudo registrar la factura')
      return
    }

    resetForm()
    setMostrarFormulario(false)
    await Promise.all([loadData(), loadFacturas(fechaFactura)])

    if (data?.tipo !== 'NOTA_VENTA' && !data?.enviado) {
      toast.error(data?.errors || 'La factura se registró, pero falló el envío a SUNAT')
    } else {
      toast.success('Factura registrada correctamente')
    }

    if (data && puedeImprimirTicket(data.tipo)) {
      await imprimirTicket(data, empresa)
    }
  }

  const handleReenviar = async (facturaId: string, receptorNuevo?: ReceptorFactura) => {
    setReenviandoId(facturaId)
    try {
      const response = await fetch('/api/facturacion/enviar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ facturaId, receptor: receptorNuevo }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        toast.error(data?.error || 'No se pudo reenviar el comprobante a SUNAT')
        // Con `factura` en la respuesta los datos sí se guardaron, solo falló el envío.
        if (data?.factura) await loadFacturas(fechaFactura)
        return
      }
      toast.success('Comprobante reenviado correctamente')
      setFacturaACorregir(null)
      await loadFacturas(fechaFactura)
    } finally {
      setReenviandoId(null)
    }
  }

  const handleGuardarPendiente = async () => {
    const atencionDestino = atencionIdOrigen || pendientes[0]?.id
    if (!atencionDestino) return
    setGuardandoPendiente(true)

    for (const item of itemsValidos.filter((item) => item.productoId)) {
      const response = await fetch(`/api/atenciones/${atencionDestino}/productos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productoId: item.productoId, cantidad: item.cantidad }),
      })
      if (!response.ok) {
        const data = await response.json()
        toast.error(data.error || 'No se pudo guardar un producto pendiente')
        setGuardandoPendiente(false)
        return
      }
    }

    setGuardandoPendiente(false)
    router.push('/dashboard')
  }

  return (
    <div className="page-shell px-4 py-8 sm:px-6 lg:px-10">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="card-surface">
          <p className="eyebrow">Facturación</p>
          <h1 className="page-heading mt-3 text-3xl">Cobros y comprobantes</h1>
          <p className="mt-2 text-slate-600">Registra ventas, ajusta el precio cuando corresponda y genera comprobantes con métodos de pago.</p>
        </div>

        <div className="grid gap-6">
          {mostrarFormulario && (
            <div
              className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 px-4 py-8"
            >
              <div className="card-surface w-full max-w-3xl" onClick={(event) => event.stopPropagation()}>
                <div className="flex items-center justify-between gap-4">
                  <h2 className="text-xl font-bold text-[#173d36]">Nueva factura</h2>
                  <button
                    type="button"
                    onClick={() => setMostrarFormulario(false)}
                    className="rounded-full p-2 text-slate-500 transition hover:bg-slate-100"
                    aria-label="Cerrar"
                  >✕</button>
                </div>
            <div className="mt-6 space-y-4">
              <div className="relative">
                <label htmlFor="factura-cliente" className="block text-sm font-medium text-slate-700">Cliente</label>
                <input
                  id="factura-cliente"
                  value={clienteQuery}
                  onChange={(event) => handleClienteQueryChange(event.target.value)}
                  onFocus={() => setShowClienteDropdown(true)}
                  onBlur={() => setTimeout(() => setShowClienteDropdown(false), 150)}
                  autoComplete="off"
                  placeholder="Escribe el nombre del cliente"
                  className="field mt-2"
                />
                {showClienteDropdown && clienteQuery.trim() && !form.clienteId && (
                  <div className="absolute z-10 mt-2 w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-lg">
                    {clientesFiltrados.length > 0 ? (
                      clientesFiltrados.map((cliente) => (
                        <button
                          key={cliente.id}
                          type="button"
                          onMouseDown={() => seleccionarCliente(cliente)}
                          className="block w-full px-4 py-2.5 text-left text-sm hover:bg-emerald-50"
                        >
                          {cliente.nombre}
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        onMouseDown={() => {
                          setNuevoCliente({ nombre: clienteQuery.trim(), tipoDocumento: 'DNI', numeroDocumento: '' })
                          setNuevoClienteAbierto(true)
                          setShowClienteDropdown(false)
                        }}
                        className="block w-full px-4 py-3 text-left text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
                      >
                        No se encontró &quot;{clienteQuery.trim()}&quot; · Registrar nuevo cliente
                      </button>
                    )}
                  </div>
                )}
                {!form.clienteId && (
                  <button
                    type="button"
                    onMouseDown={handleSeleccionarClienteVarios}
                    className="mt-2 text-xs font-semibold text-slate-500 hover:text-emerald-700"
                  >Cliente no desea identificarse · Usar &quot;Clientes Varios&quot;</button>
                )}
              </div>

              {nuevoClienteAbierto && (
                <div className="rounded-3xl border border-emerald-200 bg-emerald-50 p-4">
                  <p className="text-sm font-semibold text-emerald-900">Registrar nuevo cliente</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <input
                      value={nuevoCliente.nombre}
                      onChange={(event) => setNuevoCliente((prev) => ({ ...prev, nombre: event.target.value }))}
                      placeholder="Nombre completo"
                      className="rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-emerald-500"
                    />
                    <div className="flex overflow-hidden rounded-2xl border border-slate-200 bg-white text-sm">
                      <button
                        type="button"
                        onClick={() => setNuevoCliente((prev) => ({ ...prev, tipoDocumento: 'DNI' }))}
                        className={`flex-1 px-3 py-2.5 font-semibold ${nuevoCliente.tipoDocumento === 'DNI' ? 'bg-emerald-700 text-white' : 'text-slate-500'}`}
                      >DNI</button>
                      <button
                        type="button"
                        onClick={() => setNuevoCliente((prev) => ({ ...prev, tipoDocumento: 'CE' }))}
                        className={`flex-1 px-3 py-2.5 font-semibold ${nuevoCliente.tipoDocumento === 'CE' ? 'bg-emerald-700 text-white' : 'text-slate-500'}`}
                      >CE</button>
                      <button
                        type="button"
                        onClick={() => setNuevoCliente((prev) => ({ ...prev, tipoDocumento: 'RUC' }))}
                        className={`flex-1 px-3 py-2.5 font-semibold ${nuevoCliente.tipoDocumento === 'RUC' ? 'bg-emerald-700 text-white' : 'text-slate-500'}`}
                      >RUC</button>
                    </div>
                    <input
                      value={nuevoCliente.numeroDocumento}
                      onChange={(event) => setNuevoCliente((prev) => ({ ...prev, numeroDocumento: event.target.value }))}
                      placeholder={nuevoCliente.tipoDocumento === 'DNI' ? 'Número de DNI' : nuevoCliente.tipoDocumento === 'CE' ? 'Número de Carnet de Extranjería' : 'Número de RUC'}
                      className="rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-emerald-500"
                    />
                    {nuevoCliente.tipoDocumento !== 'CE' && (
                      <ConsultaDocumento
                        tipo={nuevoCliente.tipoDocumento}
                        numero={nuevoCliente.numeroDocumento}
                        onEncontrado={(c) => {
                          setNuevoCliente((prev) => ({ ...prev, nombre: c.razonSocial || prev.nombre }))
                          setRazonSocialConsultada({ ruc: c.ruc, razonSocial: c.razonSocial || '' })
                        }}
                      />
                    )}
                  </div>
                  <div className="mt-3 flex gap-3">
                    <button
                      type="button"
                      disabled={creandoCliente || !nuevoCliente.nombre.trim() || !nuevoCliente.numeroDocumento.trim()}
                      onClick={() => void handleCrearCliente()}
                      className="inline-flex items-center gap-2 rounded-2xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {creandoCliente && <Spinner />}
                      {creandoCliente ? 'Registrando...' : 'Registrar y seleccionar'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setNuevoClienteAbierto(false)}
                      className="rounded-2xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600"
                    >Cancelar</button>
                  </div>
                </div>
              )}

              {paquetesAbiertos.length > 0 && (
                <div className="rounded-3xl border border-sky-200 bg-sky-50 p-4">
                  <p className="text-sm font-semibold text-sky-900">Paquetes abiertos de este cliente</p>
                  <p className="text-xs text-sky-800">Opcional: marca un paquete para cobrar su saldo en este comprobante y cerrarlo.</p>
                  <div className="mt-3 space-y-2">
                    {paquetesAbiertos.map((paquete) => (
                      <label key={paquete.id} className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-white p-3 text-sm">
                        <span className="flex items-center gap-2 font-medium text-slate-900">
                          <input
                            type="checkbox"
                            checked={Boolean(paquetesIncluidos[paquete.id])}
                            onChange={() => setPaquetesIncluidos((prev) => ({ ...prev, [paquete.id]: !prev[paquete.id] }))}
                          />
                          <span>
                            {paquete.nombre}
                            <span className="block text-xs font-normal text-slate-500">
                              Sesiones {paquete.sesionesUsadas}/{paquete.sesionesTotal} · Total S/ {paquete.precioTotal.toFixed(2)} · Pagado S/ {paquete.pagado.toFixed(2)}
                            </span>
                          </span>
                        </span>
                        <span className="shrink-0 text-right text-slate-700">
                          {paquete.saldo > 0.01 ? `Saldo S/ ${paquete.saldo.toFixed(2)}` : 'Pagado: se cierra'}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {pendientes.length > 0 && (
                <div className="rounded-3xl border border-amber-200 bg-amber-50 p-4">
                  <p className="text-sm font-semibold text-amber-900">Pendientes de cobro de este cliente</p>
                  <p className="text-xs text-amber-800">Desmarca lo que no se cobrará ahora; seguirá pendiente.</p>
                  <div className="mt-3 space-y-3">
                    {pendientes.map((pendiente) => (
                      <div key={pendiente.id} className="rounded-2xl bg-white p-3">
                        <p className="text-xs text-slate-500">
                          {new Date(pendiente.horaInicio).toLocaleString('es-PE')}
                          {pendiente.cabina ? ` · Cabina ${pendiente.cabina.nombre}` : ''}
                          {puedeCancelarAtencion && pendiente.tratamientos.some((t) => t.enCurso) && (
                            <button type="button" onClick={() => void cancelarAtencionEnCurso(pendiente.id)} className="ml-3 font-semibold text-rose-700 hover:underline">Cancelar atención</button>
                          )}
                        </p>
                        {pendiente.tratamientos.map((item) => {
                          const precioEfectivo = precioTratamientoEfectivo(item)
                          return (
                            <div key={item.id} className={`mt-2 flex items-center justify-between gap-3 text-sm ${incluido(item.id) ? '' : 'opacity-50'}`}>
                              <span className="flex items-center gap-2 font-medium text-slate-900">
                                <input type="checkbox" checked={incluido(item.id)} onChange={() => alternarIncluido(item.id)} title="Incluir en este cobro" aria-label={`Cobrar ${item.nombre} ahora`} />
                                {item.nombre}
                                {item.enCurso && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800">En curso: se finaliza al cobrar</span>}
                                {!incluido(item.id) && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-700">{item.enCurso ? 'Sigue en curso' : 'Sigue pendiente'}</span>}
                                {precioFueModificado(precioEfectivo, item.precioCatalogo) && (
                                  <span title={`Precio de catálogo: S/ ${item.precioCatalogo.toFixed(2)}`} className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                                    Precio modificado
                                  </span>
                                )}
                              </span>
                              <span className="flex items-center gap-1 text-slate-600">
                                S/
                                <input
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  value={preciosTratamientoOverride[item.id] ?? String(item.precio)}
                                  onChange={(event) => setPreciosTratamientoOverride((prev) => ({ ...prev, [item.id]: event.target.value }))}
                                  className="w-24 rounded-lg border border-slate-200 px-2 py-1 text-right text-sm outline-none focus:border-emerald-500"
                                />
                              </span>
                            </div>
                          )
                        })}
                        {pendiente.productos.map((item) => {
                          const precioEfectivo = precioProductoEfectivo(item)
                          return (
                            <div key={item.id} className={`mt-2 flex items-center justify-between gap-3 text-xs text-slate-500 ${incluido(item.id) ? '' : 'opacity-50'}`}>
                              <span className="flex items-center gap-2">
                                <input type="checkbox" checked={incluido(item.id)} onChange={() => alternarIncluido(item.id)} title="Incluir en este cobro" aria-label={`Cobrar ${item.producto.nombre} ahora`} />
                                {item.producto.nombre} × {item.cantidad}
                                {precioFueModificado(precioEfectivo, item.precioCatalogo) && (
                                  <span title={`Precio de catálogo: S/ ${item.precioCatalogo.toFixed(2)}`} className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                                    Precio modificado
                                  </span>
                                )}
                              </span>
                              <span className="flex items-center gap-1">
                                S/
                                <input
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  value={preciosProductoOverride[item.id] ?? String(item.precioUnit)}
                                  onChange={(event) => setPreciosProductoOverride((prev) => ({ ...prev, [item.id]: event.target.value }))}
                                  className="w-20 rounded-lg border border-slate-200 px-2 py-1 text-right text-xs outline-none focus:border-emerald-500"
                                />
                                <span>c/u</span>
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex items-center justify-between text-sm font-semibold text-amber-900">
                    <span>Total a cobrar de pendientes</span>
                    <span>S/ {subtotalPendientes.toFixed(2)}</span>
                  </div>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="factura-tipo" className="block text-sm font-medium text-slate-700">Tipo</label>
                  <select
                    id="factura-tipo"
                    value={form.tipo}
                    onChange={(event) => setForm((prev) => ({ ...prev, tipo: event.target.value }))}
                    className="field mt-2"
                  >
                    <option value="BOLETA">Boleta</option>
                    <option value="FACTURA">Factura</option>
                    <option value="NOTA_VENTA">Nota de venta (no se envía a SUNAT)</option>
                  </select>
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="factura-metodo-pago" className="block text-sm font-medium text-slate-700">Método de pago</label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                      <input
                        type="checkbox"
                        checked={form.pagoMixto}
                        onChange={(event) => setForm((prev) => ({ ...prev, pagoMixto: event.target.checked, pagos: [createInitialPago()] }))}
                      />
                      Pago con métodos combinados
                    </label>
                  </div>
                  {!form.pagoMixto ? (
                    <select
                      id="factura-metodo-pago"
                      value={form.metodoPago}
                      onChange={(event) => setForm((prev) => ({ ...prev, metodoPago: event.target.value }))}
                      className="field mt-2"
                    >
                      <option value="EFECTIVO">Efectivo</option>
                      <option value="TARJETA">Tarjeta</option>
                      <option value="YAPE">Yape</option>
                      <option value="PLIN">Plin</option>
                      <option value="TRANSFERENCIA">Transferencia</option>
                      <option value="DEPOSITO">Depósito en cuenta</option>
                    </select>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {form.pagos.map((pago, index) => (
                        <div key={pago.id} className="flex items-center gap-2">
                          <select
                            value={pago.metodo}
                            onChange={(event) => setForm((prev) => ({
                              ...prev,
                              pagos: prev.pagos.map((p, i) => (i === index ? { ...p, metodo: event.target.value } : p)),
                            }))}
                            className="field bg-white"
                          >
                            <option value="EFECTIVO">Efectivo</option>
                            <option value="TARJETA">Tarjeta</option>
                            <option value="YAPE">Yape</option>
                            <option value="PLIN">Plin</option>
                            <option value="TRANSFERENCIA">Transferencia</option>
                            <option value="DEPOSITO">Depósito en cuenta</option>
                          </select>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            placeholder="Monto"
                            value={pago.monto}
                            onChange={(event) => setForm((prev) => ({
                              ...prev,
                              pagos: prev.pagos.map((p, i) => (i === index ? { ...p, monto: event.target.value } : p)),
                            }))}
                            className="field w-28 bg-white"
                          />
                          {form.pagos.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setForm((prev) => ({ ...prev, pagos: prev.pagos.filter((_, i) => i !== index) }))}
                              className="text-xs font-semibold text-rose-600"
                            >✕</button>
                          )}
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => setForm((prev) => ({ ...prev, pagos: [...prev.pagos, createInitialPago()] }))}
                        className="text-xs font-semibold text-emerald-700"
                      >+ Agregar método</button>
                      {(() => {
                        const asignado = form.pagos.reduce((sum, p) => sum + (Number(p.monto) || 0), 0)
                        const diferencia = Math.round((total - asignado) * 100) / 100
                        if (Math.abs(diferencia) <= 0.01) {
                          return <p className="text-xs font-semibold text-emerald-700">Los montos cuadran con el total.</p>
                        }
                        return (
                          <p className="text-xs font-semibold text-amber-700">
                            {diferencia > 0 ? `Falta asignar S/ ${diferencia.toFixed(2)}` : `Sobra S/ ${Math.abs(diferencia).toFixed(2)}`}
                          </p>
                        )
                      })()}
                    </div>
                  )}
                </div>
              </div>

              {form.tipo === 'FACTURA' && (
                <ReceptorFacturaFields
                  clave={clienteSeleccionado?.id}
                  inicial={receptorDeCliente(clienteSeleccionado)}
                  value={receptor}
                  onChange={setReceptor}
                />
              )}

              <div>
                <p className="text-sm font-medium text-slate-700">Productos adicionales</p>
                <div className="mt-3 space-y-4">
                  {form.items.map((item, index) => (
                    <div key={item.id} className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                      <div className="grid gap-4 sm:grid-cols-[1.2fr_0.9fr_0.9fr]">
                        <div>
                          <label htmlFor={`factura-item-${item.id}-producto`} className="block text-sm font-medium text-slate-700">Producto o tratamiento</label>
                          <SearchSelect
                            id={`factura-item-${item.id}-producto`}
                            value={item.productoId ? `p:${item.productoId}` : item.tratamientoId ? `t:${item.tratamientoId}` : ''}
                            onChange={(value) => selectItem(index, value)}
                            placeholder="Item manual"
                            options={[
                              ...productos.map((producto) => ({ value: `p:${producto.id}`, label: `${producto.nombre} · stock ${producto.stock}`, group: 'Productos' })),
                              ...tratamientos.map((tratamiento) => ({ value: `t:${tratamiento.id}`, label: tratamiento.nombre, group: 'Tratamientos' })),
                            ]}
                          />
                        </div>
                        <div>
                          <label htmlFor={`factura-item-${item.id}-cantidad`} className="block text-sm font-medium text-slate-700">Cantidad</label>
                          <input
                            id={`factura-item-${item.id}-cantidad`}
                            type="number"
                            min={1}
                            value={item.cantidad}
                            onChange={(event) => updateItem(index, { cantidad: Number(event.target.value) || 1 })}
                            className="field mt-2 bg-white"
                          />
                        </div>
                        <div>
                          <label htmlFor={`factura-item-${item.id}-precio`} className="block text-sm font-medium text-slate-700">Precio unitario</label>
                          <input
                            id={`factura-item-${item.id}-precio`}
                            type="number"
                            min={0}
                            value={item.precioUnit}
                            onChange={(event) => updateItem(index, { precioUnit: Number(event.target.value) || 0 })}
                            className="field mt-2 bg-white"
                          />
                        </div>
                      </div>
                      <div className="mt-3 grid gap-4 sm:grid-cols-2">
                        <div>
                          <label htmlFor={`factura-item-${item.id}-comision`} className="block text-sm font-medium text-slate-700">Comisión S/ (opcional)</label>
                          <input
                            id={`factura-item-${item.id}-comision`}
                            type="number"
                            min={0}
                            step="0.01"
                            value={item.comision}
                            onChange={(event) => updateItem(index, { comision: event.target.value })}
                            placeholder="0.00"
                            className="field mt-2 bg-white"
                          />
                        </div>
                        {Number(item.comision) > 0 && (
                          <div>
                            <label htmlFor={`factura-item-${item.id}-esteticista`} className="block text-sm font-medium text-slate-700">Comisiona a</label>
                            <select
                              id={`factura-item-${item.id}-esteticista`}
                              value={item.esteticistaId}
                              onChange={(event) => updateItem(index, { esteticistaId: event.target.value })}
                              className="field mt-2 bg-white"
                            >
                              <option value="">Selecciona</option>
                              {esteticistas.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                            </select>
                          </div>
                        )}
                      </div>
                      <div className="mt-3 flex items-center justify-between gap-4 text-sm text-slate-500">
                        <p>Total: S/ {(item.cantidad * item.precioUnit).toFixed(2)}</p>
                        {form.items.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(index)}
                            className="text-rose-600 underline"
                          >Eliminar</button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={handleAddItem}
                className="rounded-3xl border border-slate-200 bg-slate-100 px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-200"
              >Agregar otro item</button>

              <div className="rounded-3xl bg-slate-50 p-5">
                <div className="flex items-center justify-between text-sm text-slate-500">
                  <span>Subtotal</span>
                  <span>S/ {subtotal.toFixed(2)}</span>
                </div>

                {hayTarjeta && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
                    <label className="flex items-center gap-2 font-medium">
                      <input type="checkbox" checked={aplicarRecargo} onChange={(event) => { setAplicarRecargo(event.target.checked); setRecargoManual(null) }} />
                      Recargo por tarjeta {RECARGO_TARJETA_PORCENTAJE}%
                    </label>
                    {aplicarRecargo && (
                      <div className="flex items-center gap-2">
                        <span>S/</span>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={recargoManual ?? recargoCalculado.toFixed(2)}
                          onChange={(event) => setRecargoManual(event.target.value)}
                          className="field !mt-0 w-24 !py-1 text-right"
                        />
                      </div>
                    )}
                  </div>
                )}

                <div className="mt-4 flex items-center justify-between border-t border-dashed border-[#dfe8e0] pt-4">
                  <span className="text-[15px] font-extrabold text-[#173d36]">Total</span>
                  <span className="page-heading text-2xl">S/ {total.toFixed(2)}</span>
                </div>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  disabled={submitting || !form.clienteId || subtotal === 0 || pagosDescuadrados || (form.tipo === 'FACTURA' && !receptorCompleto(receptor))}
                  onClick={() => void handleSubmit()}
                  className="btn-brand flex flex-1 items-center justify-center gap-2 disabled:opacity-60"
                >
                  {submitting && <Spinner />}
                  {submitting ? 'Registrando...' : 'Cobrar y emitir comprobante'}
                </button>
                {(pendientes.length > 0 || atencionIdOrigen) && (
                  <button
                    type="button"
                    disabled={guardandoPendiente}
                    onClick={() => void handleGuardarPendiente()}
                    className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-amber-300 px-5 py-2.5 text-sm font-semibold text-amber-800 transition hover:bg-amber-50 disabled:opacity-60"
                  >
                    {guardandoPendiente && <Spinner />}
                    {guardandoPendiente ? 'Guardando...' : 'Guardar como pendiente (otro tratamiento)'}
                  </button>
                )}
              </div>
            </div>
              </div>
            </div>
          )}

          {facturaACorregir && (
            <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 px-4 py-8">
              <div className="card-surface w-full max-w-2xl">
                <h2 className="text-xl font-bold text-[#173d36]">Corregir RUC y reenviar</h2>
                <p className="mt-1 text-sm text-slate-600">
                  {facturaACorregir.numeracionComprobante} · {facturaACorregir.cliente.nombre} · S/ {facturaACorregir.total.toFixed(2)}. Se reenvía con el mismo número.
                </p>
                <div className="mt-4">
                  <ReceptorFacturaFields
                    clave={facturaACorregir.id}
                    inicial={facturaACorregir.receptorRuc
                      ? { ruc: facturaACorregir.receptorRuc, razonSocial: facturaACorregir.receptorRazonSocial || '', direccion: facturaACorregir.receptorDireccion || '' }
                      : receptorDeCliente(facturaACorregir.cliente)}
                    value={receptorCorregido}
                    onChange={setReceptorCorregido}
                  />
                </div>
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={reenviandoId !== null || !receptorCompleto(receptorCorregido)}
                    onClick={() => void handleReenviar(facturaACorregir.id, receptorCorregido)}
                    className="btn-brand flex items-center gap-2 disabled:opacity-60"
                  >
                    {reenviandoId !== null && <Spinner />}
                    {reenviandoId !== null ? 'Reenviando...' : 'Guardar y reenviar a SUNAT'}
                  </button>
                  <button
                    type="button"
                    disabled={reenviandoId !== null}
                    onClick={() => setFacturaACorregir(null)}
                    className="rounded-2xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600"
                  >Cancelar</button>
                </div>
              </div>
            </div>
          )}

          <div className="card-surface">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h2 className="text-xl font-bold text-[#173d36]">Facturas del día</h2>
              <div className="flex items-center gap-3">
                <input
                  type="date"
                  value={fechaFactura}
                  onChange={(event) => setFechaFactura(event.target.value)}
                  className="field"
                />
                <button
                  type="button"
                  onClick={() => setMostrarFormulario(true)}
                  className="rounded-full bg-[#00483f] px-5 py-2 text-sm font-bold text-white transition hover:brightness-110"
                >
                  + Nueva factura
                </button>
              </div>
            </div>

            <input
              value={busquedaFactura}
              onChange={(event) => setBusquedaFactura(event.target.value)}
              placeholder="Buscar por número de comprobante o cliente..."
              className="field mt-4"
            />

            <div className="mt-6 space-y-4">
              {recentInvoices}
            </div>

            <Pagination page={paginaFacturaActual} totalPages={totalPaginasFactura} onChange={setPaginaFactura} />
          </div>
        </div>
      </div>
    </div>
  )
}

export default function FacturacionPage() {
  return (
    <Suspense fallback={<div className="page-shell" />}>
      <FacturacionContent />
    </Suspense>
  )
}
