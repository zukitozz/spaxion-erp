import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireApiAuth } from '@/lib/api-auth'
import { calcularSaldo } from '@/lib/paquetes'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireApiAuth()
  if (guard) return guard

  const paquete = await prisma.paquete.findUnique({
    where: { id: params.id },
    include: {
      cliente: { select: { id: true, nombre: true, dni: true, ruc: true, razonSocial: true } },
      tratamiento: { select: { id: true, nombre: true } },
      // Todos los abonos (activos e inactivos) para poder mostrar el histórico completo del paquete.
      // Se excluye la nota de venta consolidadora (la que absorbió abonos): esa es el comprobante final.
      facturas: {
        where: { tipo: 'NOTA_VENTA', notasAbsorbidas: { none: {} } },
        orderBy: { creadoAt: 'asc' },
      },
    },
  })
  if (!paquete) {
    return NextResponse.json({ error: 'Paquete no encontrado' }, { status: 404 })
  }

  const comprobanteFinal = await prisma.factura.findFirst({
    where: {
      paqueteId: paquete.id,
      OR: [{ tipo: { not: 'NOTA_VENTA' } }, { notasAbsorbidas: { some: {} } }],
    },
    include: { items: true },
  })

  const abonosActivos = paquete.facturas.filter((factura) => factura.activo)
  const { pagado, saldo } = calcularSaldo(paquete.precioTotal, abonosActivos)

  return NextResponse.json({ ...paquete, pagado, saldo, comprobanteFinal })
}

// Solo el gerente elimina un paquete (baja lógica: activo:false). Sus abonos se anulan, salvo los que
// ya entraron en un cierre de turno: esos siguen activos para no descuadrar la caja ya cerrada.
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const guard = await requireApiAuth(['SUPERVISOR'])
  if (guard) return guard

  const paquete = await prisma.paquete.findUnique({
    where: { id: params.id },
    include: { facturas: { where: { tipo: 'NOTA_VENTA', activo: true }, select: { id: true, cierreTurnoId: true } } },
  })
  if (!paquete || !paquete.activo) {
    return NextResponse.json({ error: 'Paquete no encontrado' }, { status: 404 })
  }
  if (paquete.estado !== 'ABIERTO') {
    return NextResponse.json({ error: 'El paquete ya está cerrado y tiene comprobante final' }, { status: 400 })
  }

  const abonosAnulables = paquete.facturas.filter((abono) => !abono.cierreTurnoId)
  const abonosEnCierre = paquete.facturas.length - abonosAnulables.length

  await prisma.$transaction([
    ...(abonosAnulables.length > 0
      ? [prisma.factura.updateMany({ where: { id: { in: abonosAnulables.map((abono) => abono.id) } }, data: { activo: false } })]
      : []),
    prisma.paquete.update({ where: { id: paquete.id }, data: { activo: false } }),
  ])

  return NextResponse.json({ success: true, abonosAnulados: abonosAnulables.length, abonosConservadosPorCierre: abonosEnCierre })
}
