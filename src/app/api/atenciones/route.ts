import { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireApiAuth } from '@/lib/api-auth'
import { auth } from '@/lib/auth'
import { cambiarEstadoCabina } from '@/lib/cabinas'
import { clienteTieneAtencionEnCurso } from '@/lib/atenciones'
import { rangoDiaPeru } from '@/lib/fechas'
import { urlFirmada } from '@/lib/storage'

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

  const [atenciones, total, comprobantes, totalComprobantes] = await Promise.all([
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
  ])

  const itemsAtencion = (await Promise.all(atenciones.map(aplanar))).map((item) => ({ ...item, tipoRegistro: 'ATENCION' as const }))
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

  const mezclados = [...itemsAtencion, ...itemsComprobante]
    .sort((a, b) => new Date(b.horaInicio).getTime() - new Date(a.horaInicio).getTime())
    .slice((page - 1) * pageSize, page * pageSize)

  return NextResponse.json({ items: mezclados, total: total + totalComprobantes, page, pageSize })
}
