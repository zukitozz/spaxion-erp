import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireApiAuth } from '@/lib/api-auth'
import { calcularSaldo } from '@/lib/paquetes'

export const dynamic = 'force-dynamic'

// Paquetes abiertos del cliente, ofrecidos en Facturación como cobro opcional del saldo.
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireApiAuth()
  if (guard) return guard

  // ?usables=1: paquetes (abiertos o ya cerrados) a los que aún les quedan sesiones por tomar.
  const usables = new URL(req.url).searchParams.get('usables') === '1'
  const paquetesDb = await prisma.paquete.findMany({
    where: { clienteId: params.id, activo: true, ...(usables ? {} : { estado: 'ABIERTO' as const }) },
    include: { facturas: { where: { tipo: 'NOTA_VENTA', activo: true } }, sesiones: { select: { id: true } } },
    orderBy: { creadoAt: 'asc' },
  })

  const paquetes = usables ? paquetesDb.filter((p) => p.sesiones.length < p.sesionesTotal) : paquetesDb

  return NextResponse.json(
    paquetes.map((paquete) => {
      const { pagado, saldo } = calcularSaldo(paquete.precioTotal, paquete.facturas)
      return {
        id: paquete.id,
        tratamientoId: paquete.tratamientoId,
        nombre: paquete.nombre,
        sesionesTotal: paquete.sesionesTotal,
        sesionesUsadas: paquete.sesiones.length,
        precioTotal: paquete.precioTotal,
        pagado,
        saldo: Math.max(saldo, 0),
      }
    }),
  )
}
