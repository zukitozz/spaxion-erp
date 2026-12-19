'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Camera } from 'lucide-react'
import { Modal } from '@/components/Modal'
import { AtencionFotos } from '@/components/AtencionFotos'
import { AtencionComentarios } from '@/components/AtencionComentarios'
import { useSession } from 'next-auth/react'

interface Cliente { id: string; nombre: string }
interface Tratamiento { id: string; nombre: string; precio?: number }
interface Cabina { id: string; nombre: string }
interface Esteticista { id: string; name: string }
interface Foto { id: string; url: string; descripcion: string | null; creadoAt: string }

function formatearFechaFoto(fecha: string) {
  return new Date(fecha).toLocaleString('es-PE', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

interface FacturaResumen { id: string; tipo: 'BOLETA' | 'FACTURA' | 'NOTA_VENTA'; numeracionComprobante: string | null; total: number }

const tipoComprobanteLabels: Record<FacturaResumen['tipo'], string> = { BOLETA: 'Boleta', FACTURA: 'Factura', NOTA_VENTA: 'Nota de venta' }

// Comprobante que no pertenece a ninguna atención (p. ej. compra solo de productos).
interface Comprobante extends FacturaResumen {
  tipoRegistro: 'COMPROBANTE'
  horaInicio: string
  cliente: Cliente
  metodoPago: string
  items: { id: string; nombre: string; cantidad: number; total: number }[]
}

// Paquete de sesiones con pagos parciales: figura desde que se registra, abierto o cerrado.
interface PaqueteRegistro {
  tipoRegistro: 'PAQUETE'
  id: string
  horaInicio: string
  cliente: Cliente
  nombre: string
  tratamiento: { id: string; nombre: string } | null
  estado: 'ABIERTO' | 'CERRADO'
  precioTotal: number
  pagado: number
  saldo: number
  sesionesTotal: number
  sesionesUsadas: number
  abonos: { id: string; numeracionComprobante: string | null; total: number; fecha: string }[]
  comprobanteFinal: FacturaResumen | null
}

function etiquetaComprobante(f: FacturaResumen) {
  return `${tipoComprobanteLabels[f.tipo]}${f.numeracionComprobante ? ` ${f.numeracionComprobante}` : ''}`
}

interface Atencion {
  tipoRegistro?: 'ATENCION'
  factura?: FacturaResumen | null
  id: string
  horaInicio: string
  horaFin: string | null
  notas: string | null
  atencionId: string
  estado: 'PENDIENTE' | 'EN_CURSO' | 'FINALIZADA' | 'CANCELADA'
  // Precio acordado al asignar el tratamiento a la visita (si no se cambió, coincide con el
  // precio de catálogo) y el precio de catálogo capturado en ese momento, para evidenciar cambios.
  precio: number | null
  precioCatalogo: number | null
  cabina: Cabina | null
  cliente: Cliente
  tratamiento: { id: string; nombre: string; duracionMin: number; precio: number | null }
  esteticista: Esteticista
  cita: { id: string; fecha: string } | null
  fotos: Foto[]
  comentarios?: { id: string; texto: string; creadoAt: string; usuario: { id: string; name: string } | null }[]
}

/** true si el precio acordado difiere del precio de catálogo capturado en ese momento. */
function precioFueModificado(atencion: Pick<Atencion, 'precio' | 'precioCatalogo'>) {
  if (atencion.precio == null || atencion.precioCatalogo == null) return false
  return Math.abs(atencion.precio - atencion.precioCatalogo) > 0.005
}

function costoAtencion(atencion: Atencion) {
  return atencion.precio ?? atencion.tratamiento.precio ?? 0
}

const estadoLabels: Record<Atencion['estado'], string> = {
  PENDIENTE: 'Pendiente',
  EN_CURSO: 'En curso',
  FINALIZADA: 'Finalizada',
  CANCELADA: 'Cancelada',
}

function calcularDuracion(atencion: Atencion) {
  if (!atencion.horaFin) return '—'
  const minutos = Math.round((new Date(atencion.horaFin).getTime() - new Date(atencion.horaInicio).getTime()) / 60000)
  return `${minutos} min`
}

function FotosPreview({ fotos }: { fotos: Foto[] }) {
  if (fotos.length === 0) {
    return <Camera size={18} className="text-slate-300" aria-hidden />
  }

  return (
    <div className="group relative inline-flex" onClick={(event) => event.stopPropagation()}>
      <button type="button" className="relative flex h-8 w-8 items-center justify-center rounded-full text-emerald-700 transition hover:bg-emerald-50">
        <Camera size={18} />
        <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-semibold text-white">
          {fotos.length}
        </span>
      </button>
      <div className="pointer-events-none absolute left-1/2 top-full z-20 mt-2 hidden w-max max-w-xs -translate-x-1/2 flex-wrap gap-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-lg group-hover:flex">
        {fotos.slice(0, 8).map((foto) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={foto.id} src={foto.url} alt={formatearFechaFoto(foto.creadoAt)} title={formatearFechaFoto(foto.creadoAt)} className="h-14 w-14 rounded-xl border border-slate-200 object-cover" />
        ))}
        {fotos.length > 8 && <span className="flex h-14 w-14 items-center justify-center rounded-xl bg-slate-100 text-xs text-slate-500">+{fotos.length - 8}</span>}
      </div>
    </div>
  )
}

function DetalleAtencion({ atencion, onClose, onFotosCambio, verMontos }: { atencion: Atencion; onClose: () => void; onFotosCambio: () => void; verMontos: boolean }) {
  return (
    <Modal title={atencion.cliente.nombre} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Tratamiento</p><p className="text-sm font-semibold text-slate-900">{atencion.tratamiento.nombre}</p></div>
          {verMontos && <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Costo</p>
            <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              S/ {costoAtencion(atencion).toFixed(2)}
              {precioFueModificado(atencion) && (
                <span title={`Precio de catálogo: S/ ${atencion.precioCatalogo!.toFixed(2)}`} className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  Precio modificado
                </span>
              )}
            </p>
          </div>}
          <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Cabina</p><p className="text-sm text-slate-700">{atencion.cabina?.nombre ?? 'Sin cabina'}</p></div>
          <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Esteticista</p><p className="text-sm text-slate-700">{atencion.esteticista.name}</p></div>
          <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Inicio</p><p className="text-sm text-slate-700">{new Date(atencion.horaInicio).toLocaleString('es-PE')}</p></div>
          <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Duración</p><p className="text-sm text-slate-700">{calcularDuracion(atencion)}</p></div>
          <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Cita</p><p className="text-sm text-slate-700">{atencion.cita ? new Date(atencion.cita.fecha).toLocaleString('es-PE') : 'Walk-in'}</p></div>
          <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Estado</p><p className="text-sm text-slate-700">{estadoLabels[atencion.estado]}</p></div>
          {verMontos && atencion.factura && (
            <div><p className="text-xs uppercase tracking-[0.2em] text-slate-500">Comprobante</p><p className="text-sm text-slate-700">{etiquetaComprobante(atencion.factura)} · S/ {atencion.factura.total.toFixed(2)}</p></div>
          )}
        </div>

        {atencion.notas && (
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Notas</p>
            <p className="mt-1 text-sm text-slate-600">{atencion.notas}</p>
          </div>
        )}

        <AtencionFotos atencionId={atencion.atencionId} onCambio={onFotosCambio} />
        <AtencionComentarios atencionId={atencion.atencionId} onCambio={onFotosCambio} />
      </div>
    </Modal>
  )
}

function EvolucionCliente({ atenciones }: { atenciones: Atencion[] }) {
  // Las fotos pertenecen a la visita; se agrupan las líneas de tratamiento por visita, de la más antigua a la más reciente.
  const visitas = useMemo(() => {
    const mapa = new Map<string, { atencionId: string; fecha: string; lineas: Atencion[]; fotos: Foto[]; comentarios: NonNullable<Atencion['comentarios']> }>()
    for (const linea of atenciones) {
      const visita = mapa.get(linea.atencionId) ?? { atencionId: linea.atencionId, fecha: linea.horaInicio, lineas: [], fotos: linea.fotos, comentarios: linea.comentarios ?? [] }
      visita.lineas.push(linea)
      if (linea.horaInicio < visita.fecha) visita.fecha = linea.horaInicio
      mapa.set(linea.atencionId, visita)
    }
    return Array.from(mapa.values()).sort((a, b) => a.fecha.localeCompare(b.fecha))
  }, [atenciones])

  if (visitas.length === 0) {
    return <p className="mt-5 text-sm text-slate-500">No hay atenciones para mostrar la evolución.</p>
  }

  return (
    <ol className="mt-5 space-y-5 border-l-2 border-emerald-200 pl-5">
      {visitas.map((visita) => (
        <li key={visita.atencionId} className="relative">
          <span className="absolute -left-[27px] top-1.5 h-3 w-3 rounded-full bg-emerald-600" aria-hidden />
          <p className="text-sm font-semibold text-emerald-900">{new Date(visita.fecha).toLocaleDateString('es-PE', { day: '2-digit', month: 'long', year: 'numeric' })}</p>
          <ul className="mt-1 space-y-1 text-sm text-slate-700">
            {visita.lineas.map((linea) => (
              <li key={linea.id}>
                <span className="font-medium">{linea.tratamiento.nombre}</span>
                <span className="text-slate-500"> · {linea.esteticista.name} · {estadoLabels[linea.estado]}</span>
                {linea.notas && <p className="text-slate-600">{linea.notas}</p>}
              </li>
            ))}
          </ul>
          {visita.comentarios.length > 0 && (
            <ul className="mt-2 space-y-1">
              {visita.comentarios.map((comentario) => (
                <li key={comentario.id} className="rounded-xl bg-slate-50 px-3 py-1.5 text-sm text-slate-700">
                  <span className="whitespace-pre-wrap">{comentario.texto}</span>
                  <span className="block text-[11px] text-slate-500">{comentario.usuario?.name ?? 'Usuario'} · {formatearFechaFoto(comentario.creadoAt)}</span>
                </li>
              ))}
            </ul>
          )}
          {visita.fotos.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {visita.fotos.map((foto) => (
                <a key={foto.id} href={foto.url} target="_blank" rel="noreferrer" title={foto.descripcion || formatearFechaFoto(foto.creadoAt)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={foto.url} alt={foto.descripcion || formatearFechaFoto(foto.creadoAt)} className="h-24 w-24 rounded-xl border border-slate-200 object-cover" />
                </a>
              ))}
            </div>
          )}
        </li>
      ))}
    </ol>
  )
}

function HistoricoAtencionesContent() {
  const searchParams = useSearchParams()
  const { data: session } = useSession()
  const verMontos = session?.user?.role !== 'ESTETICISTA'

  const [clientes, setClientes] = useState<Cliente[]>([])
  const [tratamientos, setTratamientos] = useState<Tratamiento[]>([])
  const [cabinas, setCabinas] = useState<Cabina[]>([])
  const [esteticistas, setEsteticistas] = useState<Esteticista[]>([])
  const [registros, setRegistros] = useState<(Atencion | Comprobante | PaqueteRegistro)[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(15)
  const [loading, setLoading] = useState(true)
  const [sinPermiso, setSinPermiso] = useState(false)
  const [detalle, setDetalle] = useState<Atencion | null>(null)
  const [vista, setVista] = useState<'lista' | 'evolucion'>('lista')
  const [evolucion, setEvolucion] = useState<Atencion[]>([])
  const [cargandoEvolucion, setCargandoEvolucion] = useState(false)
  const [filtros, setFiltros] = useState(() => ({
    clienteId: searchParams.get('clienteId') || '',
    tratamientoId: '',
    cabinaId: '',
    esteticistaId: '',
    estado: '',
    desde: '',
    hasta: '',
  }))
  const [clienteQuery, setClienteQuery] = useState('')
  const [showClienteDropdown, setShowClienteDropdown] = useState(false)
  const [tratamientoQuery, setTratamientoQuery] = useState('')
  const [showTratamientoDropdown, setShowTratamientoDropdown] = useState(false)

  useEffect(() => {
    Promise.all([
      fetch('/api/clientes').then((res) => res.json()),
      fetch('/api/tratamientos').then((res) => res.json()),
      fetch('/api/cabinas').then((res) => res.json()),
      fetch('/api/usuarios/esteticistas').then((res) => res.json()),
    ]).then(([clientesData, tratamientosData, cabinasData, esteticistasData]) => {
      setClientes(Array.isArray(clientesData) ? clientesData : [])
      setTratamientos(Array.isArray(tratamientosData) ? tratamientosData : [])
      setCabinas(Array.isArray(cabinasData) ? cabinasData : [])
      setEsteticistas(Array.isArray(esteticistasData) ? esteticistasData : [])
    })
  }, [])

  useEffect(() => {
    if (!filtros.clienteId || clienteQuery) return
    const match = clientes.find((cliente) => cliente.id === filtros.clienteId)
    if (match) setClienteQuery(match.nombre)
  }, [clientes, filtros.clienteId, clienteQuery])

  const clientesFiltrados = useMemo(() => {
    const query = clienteQuery.trim().toLowerCase()
    if (!query) return clientes.slice(0, 8)
    return clientes.filter((cliente) => cliente.nombre.toLowerCase().includes(query)).slice(0, 8)
  }, [clientes, clienteQuery])

  const tratamientosFiltrados = useMemo(() => {
    const query = tratamientoQuery.trim().toLowerCase()
    if (!query) return tratamientos.slice(0, 8)
    return tratamientos.filter((tratamiento) => tratamiento.nombre.toLowerCase().includes(query)).slice(0, 8)
  }, [tratamientos, tratamientoQuery])

  const buscar = async (pageToLoad = 1) => {
    setLoading(true)
    setSinPermiso(false)
    const params = new URLSearchParams()
    Object.entries(filtros).forEach(([key, value]) => { if (value) params.set(key, value) })
    params.set('incluirComprobantes', '1')
    params.set('page', String(pageToLoad))
    params.set('pageSize', String(pageSize))
    const response = await fetch(`/api/atenciones?${params.toString()}`)
    if (response.status === 403) {
      setSinPermiso(true)
      setRegistros([])
      setTotal(0)
      setLoading(false)
      return
    }
    const data = await response.json()
    setRegistros(Array.isArray(data.items) ? data.items : [])
    setTotal(typeof data.total === 'number' ? data.total : 0)
    setPage(pageToLoad)
    setLoading(false)
  }

  useEffect(() => { void buscar(1) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const clienteSeleccionado = Boolean(filtros.clienteId)

  const cargarEvolucion = async () => {
    setCargandoEvolucion(true)
    const params = new URLSearchParams()
    Object.entries(filtros).forEach(([key, value]) => { if (value && key !== 'estado') params.set(key, value) })
    params.set('pageSize', '100')
    const response = await fetch(`/api/atenciones?${params.toString()}`)
    const data = response.ok ? await response.json() : null
    setEvolucion(Array.isArray(data?.items) ? data.items.filter((item: Atencion) => item.estado !== 'CANCELADA') : [])
    setCargandoEvolucion(false)
  }

  useEffect(() => {
    if (vista === 'evolucion' && clienteSeleccionado) void cargarEvolucion()
  }, [vista, filtros.clienteId, registros]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!clienteSeleccionado) setVista('lista')
  }, [clienteSeleccionado])

  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  return (
    <div className="page-shell px-4 py-8 sm:px-6 lg:px-10">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="card-surface">
          <p className="eyebrow">Histórico</p>
          <h1 className="mt-3 page-heading text-3xl">Histórico de Atenciones</h1>
          <p className="mt-2 text-slate-600">Filtra por fecha, paciente y tratamiento. Incluye las compras con comprobante que no pasaron por una atención. Pasa el cursor sobre la cámara para ver fotos y haz clic en una fila para el detalle.</p>
        </div>

        {sinPermiso ? (
          <div className="card-surface">
            <p className="text-sm text-slate-600">No tienes permisos para ver este histórico. Tu perfil no tiene acceso a esta sección.</p>
          </div>
        ) : (
          <>
            <div className="card-surface">
              <h2 className="text-xl font-semibold text-emerald-900">Filtros</h2>
              <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="relative">
                  <label className="block text-sm font-medium text-slate-700">Paciente</label>
                  <input
                    value={clienteQuery}
                    onChange={(e) => {
                      setClienteQuery(e.target.value)
                      setFiltros((prev) => ({ ...prev, clienteId: '' }))
                      setShowClienteDropdown(true)
                    }}
                    onFocus={() => setShowClienteDropdown(true)}
                    onBlur={() => setTimeout(() => setShowClienteDropdown(false), 150)}
                    autoComplete="off"
                    placeholder="Todos"
                    className="field mt-2"
                  />
                  {showClienteDropdown && clientesFiltrados.length > 0 && (
                    <div className="absolute z-10 mt-1 w-full overflow-hidden rounded-2xl border border-[#dfe8e0] bg-white shadow-lg">
                      {clientesFiltrados.map((cliente) => (
                        <button
                          key={cliente.id}
                          type="button"
                          onMouseDown={() => {
                            setFiltros((prev) => ({ ...prev, clienteId: cliente.id }))
                            setClienteQuery(cliente.nombre)
                            setShowClienteDropdown(false)
                          }}
                          className="block w-full px-4 py-2.5 text-left text-sm hover:bg-[#ecf8f2]"
                        >
                          {cliente.nombre}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="relative">
                  <label className="block text-sm font-medium text-slate-700">Tratamiento</label>
                  <input
                    value={tratamientoQuery}
                    onChange={(e) => {
                      setTratamientoQuery(e.target.value)
                      setFiltros((prev) => ({ ...prev, tratamientoId: '' }))
                      setShowTratamientoDropdown(true)
                    }}
                    onFocus={() => setShowTratamientoDropdown(true)}
                    onBlur={() => setTimeout(() => setShowTratamientoDropdown(false), 150)}
                    autoComplete="off"
                    placeholder="Todos"
                    className="field mt-2"
                  />
                  {showTratamientoDropdown && tratamientosFiltrados.length > 0 && (
                    <div className="absolute z-10 mt-1 w-full overflow-hidden rounded-2xl border border-[#dfe8e0] bg-white shadow-lg">
                      {tratamientosFiltrados.map((tratamiento) => (
                        <button
                          key={tratamiento.id}
                          type="button"
                          onMouseDown={() => {
                            setFiltros((prev) => ({ ...prev, tratamientoId: tratamiento.id }))
                            setTratamientoQuery(tratamiento.nombre)
                            setShowTratamientoDropdown(false)
                          }}
                          className="block w-full px-4 py-2.5 text-left text-sm hover:bg-[#ecf8f2]"
                        >
                          {tratamiento.nombre}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">Cabina</label>
                  <select value={filtros.cabinaId} onChange={(e) => setFiltros((prev) => ({ ...prev, cabinaId: e.target.value }))} className="field mt-2">
                    <option value="">Todas</option>
                    {cabinas.map((cabina) => <option key={cabina.id} value={cabina.id}>{cabina.nombre}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">Esteticista</label>
                  <select value={filtros.esteticistaId} onChange={(e) => setFiltros((prev) => ({ ...prev, esteticistaId: e.target.value }))} className="field mt-2">
                    <option value="">Todos</option>
                    {esteticistas.map((esteticista) => <option key={esteticista.id} value={esteticista.id}>{esteticista.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">Estado</label>
                  <select value={filtros.estado} onChange={(e) => setFiltros((prev) => ({ ...prev, estado: e.target.value }))} className="field mt-2">
                    <option value="">Todos</option>
                    <option value="PENDIENTE">Pendiente</option>
                    <option value="EN_CURSO">En curso</option>
                    <option value="FINALIZADA">Finalizada</option>
                    <option value="CANCELADA">Cancelada</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">Filas por página</label>
                  <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className="field mt-2">
                    <option value={10}>10</option>
                    <option value={15}>15</option>
                    <option value={30}>30</option>
                    <option value={50}>50</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">Desde</label>
                  <input type="date" value={filtros.desde} onChange={(e) => setFiltros((prev) => ({ ...prev, desde: e.target.value }))} className="field mt-2" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">Hasta</label>
                  <input type="date" value={filtros.hasta} onChange={(e) => setFiltros((prev) => ({ ...prev, hasta: e.target.value }))} className="field mt-2" />
                </div>
              </div>
              <button type="button" onClick={() => void buscar(1)} className="btn-brand mt-5">Filtrar</button>
            </div>

            <div className="card-surface overflow-x-auto">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-xl font-semibold text-emerald-900">{vista === 'evolucion' ? 'Evolución del tratamiento' : `Resultados (${total})`}</h2>
                {clienteSeleccionado && (
                  <div className="flex gap-2">
                    {(['lista', 'evolucion'] as const).map((opcion) => (
                      <button
                        key={opcion}
                        type="button"
                        onClick={() => setVista(opcion)}
                        className={`rounded-full px-4 py-1.5 text-sm font-semibold transition ${vista === opcion ? 'bg-[#00483f] text-white' : 'border border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                      >
                        {opcion === 'lista' ? 'Lista' : 'Evolución'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {vista === 'evolucion' && clienteSeleccionado ? (
                cargandoEvolucion ? <p className="mt-5 text-sm text-slate-500">Cargando...</p> : <EvolucionCliente atenciones={evolucion} />
              ) : loading ? (
                <p className="mt-5 text-sm text-slate-500">Cargando...</p>
              ) : registros.length === 0 ? (
                <p className="mt-5 text-sm text-slate-500">No se encontraron atenciones ni comprobantes con estos filtros.</p>
              ) : (
                <>
                  <table className="mt-5 w-full min-w-[840px] border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-4">Fecha</th>
                        <th className="py-2 pr-4">Paciente</th>
                        <th className="py-2 pr-4">Tratamiento</th>
                        {verMontos && <th className="py-2 pr-4">Costo</th>}
                        <th className="py-2 pr-4">Esteticista</th>
                        <th className="py-2 pr-4">Estado</th>
                        <th className="py-2 pr-4 text-center">Fotos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {registros.map((registro) => registro.tipoRegistro === 'PAQUETE' ? (
                        <tr key={`p-${registro.id}`} className="border-b border-slate-100 align-top">
                          <td className="py-3 pr-4">{new Date(registro.horaInicio).toLocaleString('es-PE')}</td>
                          <td className="py-3 pr-4 font-medium text-slate-900">{registro.cliente.nombre}</td>
                          <td className="py-3 pr-4">
                            <p className="font-medium">Paquete: {registro.nombre}</p>
                            <p className="text-xs text-slate-500">
                              {registro.tratamiento ? `${registro.tratamiento.nombre} · ` : ''}{registro.sesionesUsadas} de {registro.sesionesTotal} sesiones
                            </p>
                            {registro.abonos.length > 0 && (
                              <ul className="mt-1 space-y-0.5 text-xs text-slate-500">
                                {registro.abonos.map((abono) => (
                                  <li key={abono.id}>
                                    <span className="font-mono">{abono.numeracionComprobante || '—'}</span> · {new Date(abono.fecha).toLocaleDateString('es-PE')} · S/ {abono.total.toFixed(2)}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                          {verMontos && <td className="py-3 pr-4">
                            S/ {registro.precioTotal.toFixed(2)}
                            <p className="text-xs text-slate-500">Pagado S/ {registro.pagado.toFixed(2)}</p>
                            {registro.saldo > 0.01 && <p className="text-xs text-rose-700">Saldo S/ {registro.saldo.toFixed(2)}</p>}
                          </td>}
                          <td className="py-3 pr-4 text-slate-400">—</td>
                          <td className="py-3 pr-4">
                            <span className={`rounded-full px-3 py-1 text-xs font-semibold ${registro.estado === 'CERRADO' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>
                              {registro.estado === 'CERRADO' ? 'Paquete cerrado' : 'Paquete abierto'}
                            </span>
                            {registro.comprobanteFinal && (
                              <span className="ml-2 rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-900">{etiquetaComprobante(registro.comprobanteFinal)}</span>
                            )}
                          </td>
                          <td className="py-3 pr-4 text-center"><Camera size={18} className="mx-auto text-slate-300" aria-hidden /></td>
                        </tr>
                      ) : registro.tipoRegistro === 'COMPROBANTE' ? (
                        <tr key={`c-${registro.id}`} className="border-b border-slate-100">
                          <td className="py-3 pr-4">{new Date(registro.horaInicio).toLocaleString('es-PE')}</td>
                          <td className="py-3 pr-4 font-medium text-slate-900">{registro.cliente.nombre}</td>
                          <td className="py-3 pr-4">{registro.items.map((item) => `${item.cantidad} × ${item.nombre}`).join(', ') || '—'}</td>
                          <td className="py-3 pr-4">S/ {registro.total.toFixed(2)}</td>
                          <td className="py-3 pr-4 text-slate-400">—</td>
                          <td className="py-3 pr-4">
                            <span className="rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-900">{etiquetaComprobante(registro)}</span>
                          </td>
                          <td className="py-3 pr-4 text-center"><Camera size={18} className="mx-auto text-slate-300" aria-hidden /></td>
                        </tr>
                      ) : ((atencion) => (
                        <tr
                          key={atencion.id}
                          onClick={() => setDetalle(atencion)}
                          className="cursor-pointer border-b border-slate-100 transition hover:bg-emerald-50/50"
                        >
                          <td className="py-3 pr-4">{new Date(atencion.horaInicio).toLocaleString('es-PE')}</td>
                          <td className="py-3 pr-4 font-medium text-slate-900">{atencion.cliente.nombre}</td>
                          <td className="py-3 pr-4">{atencion.tratamiento.nombre}</td>
                          {verMontos && <td className="py-3 pr-4">
                            S/ {costoAtencion(atencion).toFixed(2)}
                            {precioFueModificado(atencion) && (
                              <span title={`Precio de catálogo: S/ ${atencion.precioCatalogo!.toFixed(2)}`} className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                Modificado
                              </span>
                            )}
                          </td>}
                          <td className="py-3 pr-4">{atencion.esteticista.name}</td>
                          <td className="py-3 pr-4">
                            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-900">{estadoLabels[atencion.estado]}</span>
                            {verMontos && atencion.factura && (
                              <span className="ml-2 rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-900">{etiquetaComprobante(atencion.factura)}</span>
                            )}
                          </td>
                          <td className="py-3 pr-4 text-center"><FotosPreview fotos={atencion.fotos} /></td>
                        </tr>
                      ))(registro))}
                    </tbody>
                  </table>

                  <div className="mt-5 flex items-center justify-between gap-4">
                    <p className="text-xs text-slate-500">Página {page} de {totalPages}</p>
                    <div className="flex gap-2">
                      <button type="button" disabled={page <= 1} onClick={() => void buscar(page - 1)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-40">Anterior</button>
                      <button type="button" disabled={page >= totalPages} onClick={() => void buscar(page + 1)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-40">Siguiente</button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {detalle && <DetalleAtencion atencion={detalle} onClose={() => setDetalle(null)} onFotosCambio={() => void buscar(page)} verMontos={verMontos} />}
    </div>
  )
}

export default function HistoricoAtencionesPage() {
  return (
    <Suspense fallback={<div className="page-shell" />}>
      <HistoricoAtencionesContent />
    </Suspense>
  )
}
