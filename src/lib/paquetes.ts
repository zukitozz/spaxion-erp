import { prisma } from '@/lib/prisma'
import { obtenerCorrelativo, resolverPrefijo } from '@/lib/correlativos'
import { numeroALetras } from '@/lib/numeroALetras'
import { CODIGO_SUNAT_TIPO_COMPROBANTE, TIPO_DOCUMENTO_CORRELATIVO } from '@/lib/comprobantes'
import { enviarFacturaASunat } from '@/lib/enviarFactura'
import { resolverPagosFactura } from '@/lib/pagos'
import { resolverReceptor, type ReceptorFactura } from '@/lib/ruc'
import type { MetodoPago } from '@prisma/client'

const IGV_PORCENTAJE = Number(process.env.IGV_PORCENTAJE || '18')

function round2(value: number) {
  return Math.round(value * 100) / 100
}

/** Error de validación de negocio (se traduce a un 400 en la API, a diferencia de un error inesperado). */
export class PaqueteError extends Error {}

export function calcularSaldo(precioTotal: number, abonosActivos: { total: number; recargo?: number }[]) {
  // El recargo (p.ej. por tarjeta) se cobra de más y no amortiza el precio del paquete.
  const pagado = round2(abonosActivos.reduce((sum, abono) => sum + abono.total - (abono.recargo ?? 0), 0))
  return { pagado, saldo: round2(precioTotal - pagado) }
}

/**
 * Valida que un paquete se pueda asociar a una nueva sesión de tratamiento: del mismo cliente y
 * tratamiento, activo y con sesiones disponibles (contando las sesiones ya registradas y las
 * líneas asociadas aún abiertas, para no sobrepasar el total).
 */
export async function validarPaqueteParaSesion(params: { paqueteId: string; clienteId: string; tratamientoId: string }) {
  const paquete = await prisma.paquete.findUnique({
    where: { id: params.paqueteId },
    include: {
      sesiones: { select: { id: true } },
      atencionTratamientos: { where: { estado: { in: ['PENDIENTE', 'EN_CURSO'] } }, select: { id: true } },
    },
  })
  if (!paquete || !paquete.activo || paquete.clienteId !== params.clienteId) throw new PaqueteError('Paquete no disponible para este cliente')
  if (paquete.tratamientoId !== params.tratamientoId) throw new PaqueteError('El paquete no corresponde a este tratamiento')
  if (paquete.sesiones.length + paquete.atencionTratamientos.length >= paquete.sesionesTotal) {
    throw new PaqueteError('El paquete ya no tiene sesiones disponibles')
  }
  return paquete
}

export async function registrarSesion(params: { paqueteId: string; fecha?: string; notas?: string; usuarioId: string }) {
  const paquete = await prisma.paquete.findUnique({
    where: { id: params.paqueteId },
    include: { sesiones: true },
  })
  if (!paquete) throw new PaqueteError('Paquete no encontrado')
  if (!paquete.activo) throw new PaqueteError('El paquete no está activo')
  if (paquete.sesiones.length >= paquete.sesionesTotal) {
    throw new PaqueteError('Ya se registraron todas las sesiones del paquete')
  }

  return prisma.paqueteSesion.create({
    data: {
      paquete: { connect: { id: paquete.id } },
      numero: paquete.sesiones.length + 1,
      fecha: params.fecha ? new Date(params.fecha) : new Date(),
      notas: params.notas || null,
      usuario: { connect: { id: params.usuarioId } },
    },
  })
}

export async function eliminarSesion(params: { paqueteId: string; sesionId: string }) {
  const sesion = await prisma.paqueteSesion.findUnique({ where: { id: params.sesionId } })
  if (!sesion || sesion.paqueteId !== params.paqueteId) {
    throw new PaqueteError('Sesión no encontrada en este paquete')
  }
  await prisma.paqueteSesion.delete({ where: { id: params.sesionId } })
}

/** Si todos los abonos comparten método de pago se usa ese; si no, 'MIXTO'. */
export function resolverMetodoPagoConsolidado(abonos: { metodoPago: string }[]): MetodoPago {
  const metodos = new Set(abonos.map((abono) => abono.metodoPago))
  return (metodos.size === 1 ? [...metodos][0] : 'MIXTO') as MetodoPago
}

export async function registrarAbono(params: { paqueteId: string; monto: number; metodoPago: MetodoPago; usuarioId: string; recargo?: number; permitirExceso?: boolean }) {
  const { paqueteId, metodoPago, usuarioId } = params
  const monto = round2(Number(params.monto))
  if (!(monto > 0)) {
    throw new PaqueteError('El monto del abono debe ser mayor a 0')
  }
  const recargo = round2(Number(params.recargo ?? 0))
  if (!Number.isFinite(recargo) || recargo < 0) {
    throw new PaqueteError('El recargo no puede ser negativo')
  }
  // `monto` amortiza el saldo; lo cobrado realmente (y lo que sale en el comprobante) es monto + recargo.
  const totalCobrado = round2(monto + recargo)

  const paquete = await prisma.paquete.findUnique({
    where: { id: paqueteId },
    include: { facturas: { where: { tipo: 'NOTA_VENTA', activo: true } } },
  })
  if (!paquete) throw new PaqueteError('Paquete no encontrado')
  if (paquete.estado !== 'ABIERTO') throw new PaqueteError('El paquete ya está cerrado')

  const { saldo } = calcularSaldo(paquete.precioTotal, paquete.facturas)
  // Cobrar de más es posible, pero solo si quien llama lo pide explícitamente (la UI lo advierte antes).
  if (monto > saldo + 0.01 && !params.permitirExceso) {
    throw new PaqueteError(`El monto excede el saldo pendiente (S/ ${saldo.toFixed(2)})`)
  }

  const configuracion = await prisma.configuracion.findUnique({ where: { id: 'default' }, select: { ruc: true } })
  if (!configuracion?.ruc) throw new PaqueteError('RUC del emisor no configurado')

  const tipoDocumento = TIPO_DOCUMENTO_CORRELATIVO.NOTA_VENTA
  const serieConfig = await prisma.serie.findFirst({ where: { tipoComprobante: tipoDocumento, estado: 1 } })
  if (!serieConfig) throw new PaqueteError('No hay serie configurada para nota de venta')

  const gravadas = round2(totalCobrado / (1 + IGV_PORCENTAJE / 100))
  const igv = round2(totalCobrado - gravadas)

  const columnasPago = resolverPagosFactura(totalCobrado, metodoPago, undefined)
  if ('error' in columnasPago) throw new PaqueteError(columnasPago.error)

  return prisma.$transaction(async (tx) => {
    const prefijo = resolverPrefijo(tipoDocumento)
    const numeracionComprobante = await obtenerCorrelativo(tx, {
      ruc: configuracion.ruc!,
      tipoDocumento,
      serie: serieConfig.serie,
      prefijo,
    })

    const items = [{ nombre: `Abono - ${paquete.nombre}`, cantidad: 1, precioUnit: monto, total: monto }]
    if (recargo > 0) {
      items.push({ nombre: 'Recargo por pago con tarjeta', cantidad: 1, precioUnit: recargo, total: recargo })
    }

    return tx.factura.create({
      data: {
        cliente: { connect: { id: paquete.clienteId } },
        paquete: { connect: { id: paquete.id } },
        tipo: 'NOTA_VENTA',
        total: totalCobrado,
        recargo,
        metodoPago,
        // El cierre de turno reparte el monto por método leyendo estas columnas pago*.
        pagoEfectivo: columnasPago.pagoEfectivo,
        pagoTarjeta: columnasPago.pagoTarjeta,
        pagoYape: columnasPago.pagoYape,
        pagoTransferencia: columnasPago.pagoTransferencia,
        pagoDeposito: columnasPago.pagoDeposito,
        estado: 'PAGADO',
        items: { create: items },
        tipoComprobante: CODIGO_SUNAT_TIPO_COMPROBANTE.NOTA_VENTA,
        numeracionComprobante,
        fechaHora: new Date(),
        fechaEmision: new Date(),
        totalVenta: String(totalCobrado),
        gravadas,
        igv,
        montoLetras: numeroALetras(totalCobrado),
        enviado: false,
        usuario: { connect: { id: usuarioId } },
        ruc: configuracion.ruc,
      },
      include: { cliente: true, items: true },
    })
  })
}

export async function emitirComprobanteFinal(params: {
  paqueteId: string
  notaIds: string[]
  tipo: 'BOLETA' | 'FACTURA' | 'NOTA_VENTA'
  usuarioId: string
  /** Solo FACTURA: RUC al que se emite; sin él se usa el registrado del cliente. */
  receptor?: unknown
}) {
  const { paqueteId, notaIds, tipo, usuarioId } = params
  if (notaIds.length === 0) {
    throw new PaqueteError('Selecciona al menos una nota de venta para emitir el comprobante')
  }

  const paquete = await prisma.paquete.findUnique({
    where: { id: paqueteId },
    include: { cliente: true, facturas: { where: { tipo: 'NOTA_VENTA', activo: true } } },
  })
  if (!paquete) throw new PaqueteError('Paquete no encontrado')
  if (paquete.estado !== 'ABIERTO') throw new PaqueteError('El paquete ya fue cerrado')

  // El saldo se evalúa sobre TODOS los abonos activos, no solo los seleccionados: deseleccionar
  // una nota para excluirla del comprobante final no reabre el paquete, solo decide qué se consolida.
  const { saldo } = calcularSaldo(paquete.precioTotal, paquete.facturas)
  // saldo negativo = se cobró de más (abono con exceso autorizado): también se puede emitir.
  if (saldo > 0.01) {
    throw new PaqueteError('El paquete aún tiene saldo pendiente; debe estar pagado al 100% para emitir el comprobante final')
  }

  const notasSeleccionadas = paquete.facturas.filter((factura) => notaIds.includes(factura.id))
  if (notasSeleccionadas.length !== notaIds.length) {
    throw new PaqueteError('Alguna nota de venta seleccionada no pertenece a este paquete o ya fue absorbida')
  }

  let receptor: ReceptorFactura | null = null
  if (tipo === 'FACTURA') {
    const resultado = resolverReceptor(params.receptor, paquete.cliente)
    if ('error' in resultado) throw new PaqueteError(resultado.error)
    receptor = resultado.receptor
  }

  const total = round2(notasSeleccionadas.reduce((sum, nota) => sum + nota.total, 0))
  const metodoPago = resolverMetodoPagoConsolidado(notasSeleccionadas)

  const tipoDocumento = TIPO_DOCUMENTO_CORRELATIVO[tipo]
  const configuracion = await prisma.configuracion.findUnique({ where: { id: 'default' }, select: { ruc: true } })
  if (!configuracion?.ruc) throw new PaqueteError('RUC del emisor no configurado')

  const serieConfig = await prisma.serie.findFirst({ where: { tipoComprobante: tipoDocumento, estado: 1 } })
  if (!serieConfig) throw new PaqueteError(`No hay serie configurada para el tipo de documento ${tipoDocumento}`)

  const gravadas = round2(total / (1 + IGV_PORCENTAJE / 100))
  const igv = round2(total - gravadas)

  const factura = await prisma.$transaction(async (tx) => {
    const prefijo = resolverPrefijo(tipoDocumento)
    const numeracionComprobante = await obtenerCorrelativo(tx, {
      ruc: configuracion.ruc!,
      tipoDocumento,
      serie: serieConfig.serie,
      prefijo,
    })

    const creada = await tx.factura.create({
      data: {
        cliente: { connect: { id: paquete.clienteId } },
        paquete: { connect: { id: paquete.id } },
        tipo,
        total,
        metodoPago,
        estado: 'PAGADO',
        // Este dinero ya se contabilizó en caja cuando se cobró cada abono: no debe volver a
        // sumarse en el cierre de turno (ver src/lib/cierres.ts).
        cuentaParaCierre: false,
        items: {
          create: notasSeleccionadas.map((nota) => ({
            nombre: `Abono ${nota.numeracionComprobante ?? nota.id.slice(0, 8)}`,
            cantidad: 1,
            precioUnit: nota.total,
            total: nota.total,
          })),
        },
        tipoComprobante: CODIGO_SUNAT_TIPO_COMPROBANTE[tipo] ?? tipo,
        numeracionComprobante,
        fechaHora: new Date(),
        fechaEmision: new Date(),
        totalVenta: String(total),
        gravadas,
        igv,
        montoLetras: numeroALetras(total),
        enviado: false,
        usuario: { connect: { id: usuarioId } },
        ruc: configuracion.ruc,
        ...(receptor ? { receptorRuc: receptor.ruc, receptorRazonSocial: receptor.razonSocial, receptorDireccion: receptor.direccion || null } : {}),
      },
      include: { cliente: true, items: true },
    })

    await tx.factura.updateMany({
      where: { id: { in: notasSeleccionadas.map((nota) => nota.id) } },
      data: { activo: false, comprobanteFinalId: creada.id },
    })

    await tx.paquete.update({
      where: { id: paquete.id },
      data: { estado: 'CERRADO', cerradoAt: new Date() },
    })

    return creada
  })

  // Una nota de venta consolidadora no se envía a SUNAT (igual que los abonos).
  if (tipo === 'NOTA_VENTA') return factura
  return (await enviarFacturaASunat(factura.id)) ?? factura
}
