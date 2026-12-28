import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireApiAuth } from '@/lib/api-auth'
import { enviarFacturaASunat } from '@/lib/enviarFactura'
import { comprobanteYaRegistrado } from '@/lib/facturador'
import { resolverReceptor } from '@/lib/ruc'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  const guard = await requireApiAuth(['ADMIN', 'SUPERVISOR'])
  if (guard) return guard

  const body = await req.json()
  if (!body.facturaId) {
    return NextResponse.json({ error: 'facturaId requerido' }, { status: 400 })
  }

  const existente = await prisma.factura.findUnique({ where: { id: body.facturaId }, include: { cliente: true } })
  if (!existente) {
    return NextResponse.json({ error: 'Factura no encontrada' }, { status: 404 })
  }
  if (existente.tipo === 'NOTA_VENTA') {
    return NextResponse.json({ error: 'Una Nota de venta no se envía a SUNAT' }, { status: 400 })
  }
  if (existente.enviado) {
    return NextResponse.json(existente)
  }

  // Corrección del receptor (RUC/razón social/dirección) antes de reenviar una factura que falló.
  if (body.receptor != null) {
    if (existente.tipo !== 'FACTURA') {
      return NextResponse.json({ error: 'Solo se puede cambiar el RUC de una Factura' }, { status: 400 })
    }
    const resultado = resolverReceptor(body.receptor, existente.cliente)
    if ('error' in resultado) return NextResponse.json({ error: resultado.error }, { status: 400 })

    // Un envío que pareció fallar pudo haber llegado: en ese caso los datos ya no se pueden cambiar.
    if (existente.tipoComprobante && existente.numeracionComprobante) {
      try {
        if (await comprobanteYaRegistrado(existente.tipoComprobante, existente.numeracionComprobante)) {
          return NextResponse.json(
            { error: 'SUNAT ya tiene o está procesando esta factura con los datos anteriores: usa "Reenviar a SUNAT" para actualizar su estado' },
            { status: 409 },
          )
        }
      } catch (error) {
        console.error('No se pudo verificar el estado de la factura antes de corregirla', error)
        return NextResponse.json({ error: 'No se pudo verificar el estado de la factura en el facturador; no se cambió nada. Intenta de nuevo.' }, { status: 502 })
      }
    }

    const { ruc, razonSocial, direccion } = resultado.receptor
    await prisma.factura.update({
      where: { id: existente.id },
      data: { receptorRuc: ruc, receptorRazonSocial: razonSocial, receptorDireccion: direccion || null },
    })
  }

  try {
    const actualizada = await enviarFacturaASunat(body.facturaId)
    if (!actualizada) {
      return NextResponse.json({ error: 'No se pudo enviar el comprobante a SUNAT' }, { status: 400 })
    }
    if (!actualizada.enviado) {
      return NextResponse.json({ error: actualizada.errors, factura: actualizada }, { status: 502 })
    }
    return NextResponse.json(actualizada)
  } catch (error) {
    const mensaje = error instanceof Error ? error.message : 'Error desconocido al enviar a SUNAT'
    return NextResponse.json({ error: mensaje }, { status: 400 })
  }
}
