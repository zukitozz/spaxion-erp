import { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireApiAuth } from '@/lib/api-auth'
import { auth } from '@/lib/auth'
import { cambiarEstadoCabina } from '@/lib/cabinas'
import { clienteTieneAtencionEnCurso } from '@/lib/atenciones'
import { rangoDiaPeru } from '@/lib/fechas'
import { urlFirmada } from '@/lib/storage'
import { PaqueteError, calcularSaldo, validarPaqueteParaSesion } from '@/lib/paquetes'

export const dynamic = 'force-dynamic'

const include = {
  atencion: {
    select: {
      id: true,
      horaInicio: true,
      cabina: { select: { id: true, nombre: true } },
      cliente: { select: { id: true, nombre: true } },
      cita: { select: { id: true, fecha: true } },
      fotos: { orderBy: { creadoAt: 'asc' as const } },
      comentarios: { orderBy: { creadoAt: 'asc' as const }, include: { usuario: { select: { id: true, name: true } } } },
    },
  },
  tratamiento: { select: { id: true, nombre: true, duracionMin: true, precio: true } },
  esteticista: { select: { id: true, name: true } },
  factura: { select: { id: true, tipo: true, numeracionComprobante: true, total: true } },
} satisfies Prisma.AtencionTratamientoInclude

type LineaConAtencion = Prisma.AtencionTratamientoGetPayload<{ include: typeof include }>

async function aplanar(linea: LineaConAtencion) {
  const { atencion, ...resto } = linea
  // El bucket es privado: se devuelve una URL firmada por foto en lugar de la key de S3.
  const fotos = await Promise.all(atencion.fotos.map(async ({ key, ...foto }) => ({ ...foto, url: await urlFirmada(key) })))
  // resto.id (línea de tratamiento) debe prevalecer sobre atencion.id (la visita).
  // Las líneas PENDIENTES (p. ej. sesiones de paquete) aún no tienen horaInicio: se muestra la fecha de la visita.
  return { ...atencion, fotos, ...resto, horaInicio: resto.horaInicio ?? atencion.horaInicio, atencionId: atencion.id }
}

const PAGE_SIZE_DEFAULT = 15
const PAGE_SIZE_MAX = 100

export async function GET(req: Request) {
  const guard = await requireApiAuth(['ADMIN', 'SUPERVISOR', 'ESTETICISTA'])
  if (guard) return guard

  const url = new URL(req.url)
  const clienteId = url.searchParams.get('clienteId')
  const tratamientoId = url.searchParams.get('tratamientoId')
  const cabinaId = url.searchParams.get('cabinaId')
  const esteticistaId = url.searchParams.get('esteticistaId')
  const estado = url.searchParams.get('estado')
  const desde = url.searchParams.get('desde')
  const hasta = url.searchParams.get('hasta')
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1)
  const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number(url.searchParams.get('pageSize')) || PAGE_SIZE_DEFAULT))

  // El esteticista solo consulta el historial (y fotos) de clientes con una atención en curso.
  const session = await auth()
  if (session?.user?.role === 'ESTETICISTA' && !(clienteId && (await clienteTieneAtencionEnCurso(clienteId)))) {
    return NextResponse.json({ items: [], total: 0, page, pageSize })
  }

  const where = {
    ...(tratamientoId ? { tratamientoId } : {}),
    ...(esteticistaId ? { esteticistaId } : {}),
    ...(estado ? { estado: estado as 'PENDIENTE' | 'EN_CURSO' | 'FINALIZADA' | 'CANCELADA' } : {}),
    ...(desde || hasta
      ? {
          horaInicio: {
            ...(desde ? { gte: rangoDiaPeru(desde).gte } : {}),
            ...(hasta ? { lte: rangoDiaPeru(hasta).lte } : {}),
          },
        }
      : {}),
    ...(clienteId || cabinaId
      ? {
          atencion: {
            ...(clienteId ? { clienteId } : {}),
            ...(cabinaId ? { cabinaId } : {}),
          },
        }
      : {}),
  }

  // Comprobantes "sueltos" (p. ej. compra solo de productos): los que no están amarrados a ninguna
  // atención con tratamientos. Los que sí lo están ya aparecen junto a su atención. Solo se mezclan
  // cuando se pidió (incluirComprobantes), no hay filtros propios de una atención y el rol no es ESTETICISTA.
  const filtroSoloAtencion = Boolean(tratamientoId || cabinaId || esteticistaId || estado)
  const incluirComprobantes =
    url.searchParams.get('incluirComprobantes') === '1' && !filtroSoloAtencion && session?.user?.role !== 'ESTETICISTA'

  const whereComprobantes: Prisma.FacturaWhereInput = {
    activo: true,
    // Los abonos y el comprobante final de un paquete se muestran dentro de la fila del paquete.
    paqueteId: null,
    atencionTratamientos: { none: {} },
    atencionProductos: { none: { atencion: { tratamientos: { some: {} } } } },
    ...(clienteId ? { clienteId } : {}),
    ...(desde || hasta
      ? {
          fechaHora: {
            ...(desde ? { gte: rangoDiaPeru(desde).gte } : {}),
            ...(hasta ? { lte: rangoDiaPeru(hasta).lte } : {}),
          },
        }
      : {}),
  }

  // Paquetes de sesiones con pagos parciales: aparecen en el histórico desde que se registran
  // (abiertos o cerrados), con sus abonos y su comprobante final si ya se emitió.
  const wherePaquetes: Prisma.PaqueteWhereInput = {
    activo: true,
    ...(clienteId ? { clienteId } : {}),
    ...(desde || hasta
      ? {
          creadoAt: {
            ...(desde ? { gte: rangoDiaPeru(desde).gte } : {}),
            ...(hasta ? { lte: rangoDiaPeru(hasta).lte } : {}),
          },
        }
      : {}),
  }

  const [atenciones, total, comprobantes, totalComprobantes, paquetes, totalPaquetes] = await Promise.all([
    prisma.atencionTratamiento.findMany({
      where,
      include,
      orderBy: { horaInicio: 'desc' },
      skip: incluirComprobantes ? 0 : (page - 1) * pageSize,
      take: incluirComprobantes ? page * pageSize : pageSize,
    }),
    prisma.atencionTratamiento.count({ where }),
    incluirComprobantes
      ? prisma.factura.findMany({
          where: whereComprobantes,
          include: {
            cliente: { select: { id: true, nombre: true } },
            items: { select: { id: true, nombre: true, cantidad: true, total: true } },
          },
          orderBy: { fechaHora: 'desc' },
          take: page * pageSize,
        })
      : [],
    incluirComprobantes ? prisma.factura.count({ where: whereComprobantes }) : 0,
    incluirComprobantes
      ? prisma.paquete.findMany({
          where: wherePaquetes,
          include: {
            cliente: { select: { id: true, nombre: true } },
            tratamiento: { select: { id: true, nombre: true } },
            sesiones: { select: { id: true } },
            // Abonos vigentes (activos o absorbidos por el comprobante final) y el comprobante final.
            facturas: {
              where: { OR: [{ activo: true }, { comprobanteFinalId: { not: null } }] },
              select: {
                id: true,
                tipo: true,
                numeracionComprobante: true,
                total: true,
                recargo: true,
                fechaHora: true,
                creadoAt: true,
                _count: { select: { notasAbsorbidas: true } },
              },
              orderBy: { creadoAt: 'asc' },
            },
          },
          orderBy: { creadoAt: 'desc' },
          take: page * pageSize,
        })
      : [],
    incluirComprobantes ? prisma.paquete.count({ where: wherePaquetes }) : 0,
  ])

  const esEsteticista = session?.user?.role === 'ESTETICISTA'
  // El esteticista no ve montos: ni el precio cobrado, ni el de catálogo, ni el comprobante asociado.
  const ocultarMontos = <T extends { precio: number | null; precioCatalogo: number | null; tratamiento: { precio: number }; factura: unknown }>(item: T) => ({
    ...item,
    precio: null,
    precioCatalogo: null,
    factura: null,
    tratamiento: { ...item.tratamiento, precio: null },
  })
  const itemsAtencion = (await Promise.all(atenciones.map(aplanar))).map((item) => ({
    ...(esEsteticista ? ocultarMontos(item) : item),
    tipoRegistro: 'ATENCION' as const,
  }))
  if (!incluirComprobantes) return NextResponse.json({ items: itemsAtencion, total, page, pageSize })

  const itemsComprobante = comprobantes.map((factura) => ({
    tipoRegistro: 'COMPROBANTE' as const,
    id: factura.id,
    horaInicio: factura.fechaHora ?? factura.creadoAt,
    cliente: factura.cliente,
    tipo: factura.tipo,
    numeracionComprobante: factura.numeracionComprobante,
    total: factura.total,
    metodoPago: factura.metodoPago,
    items: factura.items,
  }))

  const itemsPaquete = paquetes.map((paquete) => {
    // Comprobante final: Boleta/Factura del paquete, o la nota de venta que consolidó abonos.
    const esFinal = (f: (typeof paquete.facturas)[number]) => f.tipo !== 'NOTA_VENTA' || f._count.notasAbsorbidas > 0
    const final = paquete.facturas.find(esFinal) ?? null
    const abonos = paquete.facturas.filter((f) => !esFinal(f))
    const { pagado, saldo } = calcularSaldo(paquete.precioTotal, abonos)
    return {
      tipoRegistro: 'PAQUETE' as const,
      id: paquete.id,
      horaInicio: paquete.creadoAt,
      cliente: paquete.cliente,
      nombre: paquete.nombre,
      tratamiento: paquete.tratamiento,
      estado: paquete.estado,
      precioTotal: paquete.precioTotal,
      pagado,
      saldo,
      sesionesTotal: paquete.sesionesTotal,
      sesionesUsadas: paquete.sesiones.length,
      abonos: abonos.map((f) => ({ id: f.id, numeracionComprobante: f.numeracionComprobante, total: f.total, fecha: f.fechaHora ?? f.creadoAt })),
      comprobanteFinal: final ? { id: final.id, tipo: final.tipo, numeracionComprobante: final.numeracionComprobante, total: final.total } : null,
    }
  })

  const mezclados = [...itemsAtencion, ...itemsComprobante, ...itemsPaquete]
    .sort((a, b) => new Date(b.horaInicio).getTime() - new Date(a.horaInicio).getTime())
    .slice((page - 1) * pageSize, page * pageSize)

  return NextResponse.json({ items: mezclados, total: total + totalComprobantes + totalPaquetes, page, pageSize })
}

export async function POST(req: Request) {
  const guard = await requireApiAuth(['ADMIN', 'SUPERVISOR', 'ESTETICISTA'])
  if (guard) return guard

  const body = await req.json()
  if (!body.clienteId || !body.tratamientoId || !body.esteticistaId) {
    return NextResponse.json(
      { error: 'clienteId, tratamientoId y esteticistaId son requeridos' },
      { status: 400 }
    )
  }

  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Usuario requerido' }, { status: 401 })
  }

  const esteticista = await prisma.user.findUnique({ where: { id: body.esteticistaId } })
  if (esteticista?.role !== 'ESTETICISTA') {
    return NextResponse.json({ error: 'El usuario seleccionado no es un esteticista' }, { status: 400 })
  }

  const tratamiento = await prisma.tratamiento.findUnique({ where: { id: body.tratamientoId } })
  if (!tratamiento) {
    return NextResponse.json({ error: 'Tratamiento no encontrado' }, { status: 404 })
  }

  // Solo ADMIN/SUPERVISOR pueden acordar un precio distinto al del catálogo; la esteticista
  // siempre asigna el tratamiento al precio de catálogo.
  const puedeCambiarPrecio = session.user.role === 'ADMIN' || session.user.role === 'SUPERVISOR'
  const precioBody = Number(body.precio)
  const precio = puedeCambiarPrecio && Number.isFinite(precioBody) && precioBody >= 0 ? precioBody : tratamiento.precio

  const paqueteId: string | null = typeof body.paqueteId === 'string' && body.paqueteId ? body.paqueteId : null
  if (paqueteId) {
    try {
      await validarPaqueteParaSesion({ paqueteId, clienteId: body.clienteId, tratamientoId: body.tratamientoId })
    } catch (error) {
      if (error instanceof PaqueteError) return NextResponse.json({ error: error.message }, { status: 400 })
      throw error
    }
  }

  try {
    const atencion = await prisma.$transaction(async (tx) => {
      if (body.cabinaId) {
        const cabina = await tx.cabina.findUnique({ where: { id: body.cabinaId } })
        if (!cabina) throw new Error('CABINA_NO_ENCONTRADA')
        if (cabina.estado !== 'DISPONIBLE') throw new Error('CABINA_NO_DISPONIBLE')
      }

      if (body.citaId) {
        const cita = await tx.cita.findUnique({ where: { id: body.citaId } })
        if (!cita || cita.registrado || !['PENDIENTE', 'CONFIRMADA'].includes(cita.estado)) {
          throw new Error('CITA_NO_DISPONIBLE')
        }
        const configuracion = await tx.configuracion.upsert({ where: { id: 'default' }, update: {}, create: { id: 'default' } })
        const limiteExpiracion = new Date(cita.fecha.getTime() + configuracion.horasExpiracionCita * 60 * 60 * 1000)
        if (limiteExpiracion <= new Date()) {
          await tx.cita.update({ where: { id: cita.id }, data: { estado: 'EXPIRADA' } })
          throw new Error('CITA_EXPIRADA')
        }
      }

      // Anti-duplicado: misma visita (cliente + tratamiento) creada hace instantes = doble envío.
      const duplicada = await tx.atencion.findFirst({
        where: {
          clienteId: body.clienteId,
          createdAt: { gte: new Date(Date.now() - 15_000) },
          tratamientos: { some: { tratamientoId: body.tratamientoId, estado: { in: ['PENDIENTE', 'EN_CURSO'] } } },
        },
        select: { id: true },
      })
      if (duplicada) throw new Error('ATENCION_DUPLICADA')

      const nueva = await tx.atencion.create({
        data: {
          clienteId: body.clienteId,
          cabinaId: body.cabinaId || null,
          citaId: body.citaId || null,
          notas: body.notas || null,
          tratamientos: {
            create: {
              tratamientoId: body.tratamientoId,
              esteticistaId: body.esteticistaId,
              orden: 0,
              paqueteId,
              precio,
              precioCatalogo: tratamiento.precio,
            },
          },
        },
        include: {
          cliente: { select: { id: true, nombre: true } },
          cabina: { select: { id: true, nombre: true } },
          tratamientos: {
            include: {
              tratamiento: { select: { id: true, nombre: true, diasProximoTratamiento: true } },
              esteticista: { select: { id: true, name: true } },
            },
          },
        },
      })

      if (body.cabinaId) {
        await cambiarEstadoCabina(tx, {
          cabinaId: body.cabinaId,
          estadoNuevo: 'ATENCION',
          usuarioId: session.user.id,
          atencionId: nueva.id,
        })
      }

      return nueva
    })

    return NextResponse.json(atencion, { status: 201 })
  } catch (error) {
    if (error instanceof Error && error.message === 'CABINA_NO_DISPONIBLE') {
      return NextResponse.json({ error: 'La cabina no está disponible' }, { status: 409 })
    }
    if (error instanceof Error && error.message === 'ATENCION_DUPLICADA') {
      return NextResponse.json({ error: 'Esta atención ya fue registrada hace un momento' }, { status: 409 })
    }
    if (error instanceof Error && error.message === 'CABINA_NO_ENCONTRADA') {
      return NextResponse.json({ error: 'Cabina no encontrada' }, { status: 404 })
    }
    if (error instanceof Error && error.message === 'CITA_EXPIRADA') {
      return NextResponse.json({ error: 'La cita ha expirado y ya no puede registrarse' }, { status: 409 })
    }
    if (error instanceof Error && error.message === 'CITA_NO_DISPONIBLE') {
      return NextResponse.json({ error: 'La cita ya no está disponible' }, { status: 409 })
    }
    throw error
  }
}
