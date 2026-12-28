import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireApiAuth } from '@/lib/api-auth'
import { auth } from '@/lib/auth'
import { obtenerCorrelativo, resolverPrefijo } from '@/lib/correlativos'
import { numeroALetras } from '@/lib/numeroALetras'
import { enviarFacturaASunat } from '@/lib/enviarFactura'
import { CODIGO_SUNAT_TIPO_COMPROBANTE, TIPO_DOCUMENTO_CORRELATIVO } from '@/lib/comprobantes'
import { hoyPeru, rangoDiaPeru } from '@/lib/fechas'
import { resolverPagosFactura } from '@/lib/pagos'
import { parseComision, registrarGastoComision } from '@/lib/comisiones'
import { cerrarSesionSiCorresponde } from '@/lib/atenciones'
import { calcularSaldo } from '@/lib/paquetes'
import { resolverReceptor, type ReceptorFactura } from '@/lib/ruc'

export const dynamic = 'force-dynamic'

function round2(value: number) {
  return Math.round(value * 100) / 100
}

const IGV_PORCENTAJE = Number(process.env.IGV_PORCENTAJE || '18')

function precioValido(valor: unknown): number | null {
  const n = Number(valor)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export async function GET(req: Request) {
  const guard = await requireApiAuth()
  if (guard) return guard
  const fecha = new URL(req.url).searchParams.get('fecha') || hoyPeru()
  const facturas = await prisma.factura.findMany({
    where: { activo: true, fechaHora: rangoDiaPeru(fecha) },
    include: { cliente: true, items: true },
    orderBy: { creadoAt: 'desc' },
  })

  return NextResponse.json(facturas)
}

class StockInsuficienteError extends Error {}

export async function POST(req: Request) {
  const guard = await requireApiAuth()
  if (guard) return guard
  const body = await req.json()

  if (!body.clienteId || !Array.isArray(body.items)) {
    return NextResponse.json({ error: 'Cliente e items requeridos' }, { status: 400 })
  }

  const tratamientoLineIds: string[] = Array.isArray(body.tratamientoLineIds)
    ? body.tratamientoLineIds.filter((id: unknown) => typeof id === 'string')
    : []
  const productoLineIds: string[] = Array.isArray(body.productoLineIds)
    ? body.productoLineIds.filter((id: unknown) => typeof id === 'string')
    : []

  // Precio editado en caja para una línea puntual (id de AtencionTratamiento/AtencionProducto ->
  // precio unitario). No es un descuento: reemplaza el precio base acordado y queda registrado
  // junto al precio de catálogo (precioCatalogo) para poder evidenciarlo en los reportes.
  const preciosTratamiento: Record<string, unknown> =
    body.preciosTratamiento && typeof body.preciosTratamiento === 'object' ? body.preciosTratamiento : {}
  const preciosProducto: Record<string, unknown> =
    body.preciosProducto && typeof body.preciosProducto === 'object' ? body.preciosProducto : {}

  const lineasTratamiento = tratamientoLineIds.length > 0
    ? await prisma.atencionTratamiento.findMany({
        where: { id: { in: tratamientoLineIds }, atencion: { clienteId: body.clienteId }, estado: { in: ['FINALIZADA', 'EN_CURSO'] }, facturaId: null, paqueteId: null },
        include: { tratamiento: { select: { nombre: true, precio: true } } },
      })
    : []

  const lineasProducto = productoLineIds.length > 0
    ? await prisma.atencionProducto.findMany({
        where: { id: { in: productoLineIds }, atencion: { clienteId: body.clienteId }, facturaId: null },
        include: { producto: { select: { nombre: true, precioVenta: true } } },
      })
    : []

  const itemsDeAtenciones = [
    ...lineasTratamiento.map((linea) => {
      const precioCatalogo = linea.tratamiento.precio
      const precioUnit = precioValido(preciosTratamiento[linea.id]) ?? linea.precio ?? precioCatalogo
      return {
        productoId: null as string | null,
        nombre: linea.tratamiento.nombre,
        cantidad: 1,
        precioUnit,
        total: round2(precioUnit),
        precioCatalogo,
      }
    }),
    ...lineasProducto.map((item) => {
      const precioCatalogo = item.producto.precioVenta
      const precioUnit = precioValido(preciosProducto[item.id]) ?? item.precioUnit
      return {
        productoId: item.productoId as string | null,
        nombre: item.producto.nombre,
        cantidad: item.cantidad,
        precioUnit,
        total: round2(item.cantidad * precioUnit),
        precioCatalogo,
      }
    }),
  ]

  // Los items manuales admiten un producto o un tratamiento (sin control de stock en este último caso).
  const itemsManualesBody = body.items.filter((item: any) =>
    (typeof item.productoId === 'string' && item.productoId.length > 0) ||
    (typeof item.tratamientoId === 'string' && item.tratamientoId.length > 0)
  )

  const productoIdsManuales = itemsManualesBody
    .map((item: any) => item.productoId)
    .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
  const tratamientoIdsManuales = itemsManualesBody
    .map((item: any) => item.tratamientoId)
    .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)

  const [productosCatalogo, tratamientosCatalogo] = await Promise.all([
    productoIdsManuales.length > 0
      ? prisma.producto.findMany({ where: { id: { in: productoIdsManuales } }, select: { id: true, precioVenta: true } })
      : Promise.resolve([] as { id: string; precioVenta: number }[]),
    tratamientoIdsManuales.length > 0
      ? prisma.tratamiento.findMany({ where: { id: { in: tratamientoIdsManuales } }, select: { id: true, precio: true } })
      : Promise.resolve([] as { id: string; precio: number }[]),
  ])
  const precioCatalogoProducto = new Map(productosCatalogo.map((p) => [p.id, p.precioVenta]))
  const precioCatalogoTratamiento = new Map(tratamientosCatalogo.map((t) => [t.id, t.precio]))

  const itemsManuales = itemsManualesBody.map((item: any) => {
    const productoId = typeof item.productoId === 'string' && item.productoId.length > 0 ? item.productoId : null
    const tratamientoId = typeof item.tratamientoId === 'string' && item.tratamientoId.length > 0 ? item.tratamientoId : null
    const cantidad = Number(item.cantidad) || 0
    const precioUnit = Number(item.precioUnit) || 0
    const precioCatalogo = productoId
      ? precioCatalogoProducto.get(productoId)
      : tratamientoId
        ? precioCatalogoTratamiento.get(tratamientoId)
        : undefined
    return {
      productoId,
      nombre: item.nombre,
      cantidad,
      precioUnit,
      total: round2(cantidad * precioUnit),
      precioCatalogo: precioCatalogo ?? null,
    }
  })

  // Comisión opcional por ítem manual: se paga al momento a la esteticista y queda como gasto.
  const comisionesManuales: { monto: number; esteticistaId: string; concepto: string }[] = []
  for (let i = 0; i < itemsManualesBody.length; i++) {
    const monto = parseComision(itemsManualesBody[i].comision)
    if (!monto) continue
    const esteticistaId = itemsManualesBody[i].esteticistaId
    if (typeof esteticistaId !== 'string' || !esteticistaId) {
      return NextResponse.json({ error: `Selecciona la esteticista que recibe la comisión de ${itemsManuales[i].nombre}` }, { status: 400 })
    }
    comisionesManuales.push({ monto, esteticistaId, concepto: itemsManuales[i].nombre })
  }
  if (comisionesManuales.length > 0) {
    const ids = Array.from(new Set(comisionesManuales.map((c) => c.esteticistaId)))
    const encontrados = await prisma.user.findMany({ where: { id: { in: ids }, role: 'ESTETICISTA' }, select: { id: true, name: true } })
    if (encontrados.length !== ids.length) {
      return NextResponse.json({ error: 'La comisión debe asignarse a una esteticista válida' }, { status: 400 })
    }
    const nombres = new Map(encontrados.map((e) => [e.id, e.name]))
    for (const c of comisionesManuales) c.concepto = `Comisión ${nombres.get(c.esteticistaId)} - ${c.concepto}`
  }

  // Paquetes abiertos que se cobran (por su saldo) y se cierran con este comprobante.
  const paqueteIds: string[] = Array.isArray(body.paqueteIds) ? body.paqueteIds.filter((id: unknown) => typeof id === 'string') : []
  const paquetesACerrar = paqueteIds.length > 0
    ? await prisma.paquete.findMany({
        where: { id: { in: paqueteIds }, clienteId: body.clienteId, activo: true, estado: 'ABIERTO' },
        include: { facturas: { where: { tipo: 'NOTA_VENTA', activo: true } } },
      })
    : []
  if (paquetesACerrar.length !== paqueteIds.length) {
    return NextResponse.json({ error: 'Algún paquete seleccionado ya no está abierto o no pertenece al cliente' }, { status: 400 })
  }
  // Solo se cobra lo que falta: lo ya abonado quedó registrado (y en caja) en sus notas de venta.
  const itemsPaquetes = paquetesACerrar
    .map((paquete) => ({ paquete, saldo: calcularSaldo(paquete.precioTotal, paquete.facturas).saldo }))
    .filter(({ saldo }) => saldo > 0.01)
    .map(({ paquete, saldo }) => ({
      productoId: null as string | null,
      nombre: `Saldo - ${paquete.nombre}`,
      cantidad: 1,
      precioUnit: saldo,
      total: round2(saldo),
      precioCatalogo: null as number | null,
    }))

  const items = [...itemsDeAtenciones, ...itemsPaquetes, ...itemsManuales]

  if (items.length === 0) {
    return NextResponse.json({ error: 'Selecciona al menos un producto o tratamiento pendiente' }, { status: 400 })
  }

  // No se manejan descuentos: el total es la suma directa de los items ya al precio acordado
  // (de catálogo o modificado). Cualquier ajuste de monto se hace cambiando el precio base del
  // item correspondiente, nunca restando un descuento aparte.
  const subtotal = round2(items.reduce((sum: number, item: { total: number }) => sum + item.total, 0))

  // Recargo opcional por pagar con tarjeta (p. ej. 5%): se cobra de más, va como ítem aparte y se
  // suma a lo cobrado con tarjeta. Los montos de un pago combinado suman el subtotal, sin el recargo.
  const recargo = body.recargo == null || body.recargo === '' ? 0 : round2(Number(body.recargo))
  if (!Number.isFinite(recargo) || recargo < 0) {
    return NextResponse.json({ error: 'recargo inválido' }, { status: 400 })
  }
  const pagaConTarjeta = Array.isArray(body.pagos) && body.pagos.length > 0
    ? body.pagos.some((p: any) => p?.metodo === 'TARJETA' && Number(p?.monto) > 0)
    : body.metodoPago === 'TARJETA'
  if (recargo > 0 && !pagaConTarjeta) {
    return NextResponse.json({ error: 'El recargo solo aplica a pagos con tarjeta' }, { status: 400 })
  }
  if (recargo > 0) {
    items.push({ productoId: null, nombre: 'Recargo por pago con tarjeta', cantidad: 1, precioUnit: recargo, total: recargo, precioCatalogo: null })
  }
  const total = round2(subtotal + recargo)

  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Usuario autenticado requerido' }, { status: 401 })
  }

  const tipo: string = body.tipo || 'BOLETA'

  let receptor: ReceptorFactura | null = null
  if (tipo === 'FACTURA') {
    const cliente = await prisma.cliente.findUnique({ where: { id: body.clienteId }, select: { nombre: true, ruc: true, razonSocial: true } })
    if (!cliente) return NextResponse.json({ error: 'Cliente no encontrado' }, { status: 404 })
    const resultado = resolverReceptor(body.receptor, cliente)
    if ('error' in resultado) return NextResponse.json({ error: resultado.error }, { status: 400 })
    receptor = resultado.receptor
  }

  const tipoDocumento = TIPO_DOCUMENTO_CORRELATIVO[tipo]
  const configuracion = await prisma.configuracion.findUnique({ where: { id: 'default' }, select: { ruc: true } })
  if (!configuracion?.ruc) {
    return NextResponse.json({ error: 'RUC del emisor no configurado' }, { status: 400 })
  }

  const serieConfig = await prisma.serie.findFirst({ where: { tipoComprobante: tipoDocumento, estado: 1 } })
  if (!serieConfig) {
    return NextResponse.json({ error: `No hay serie configurada para el tipo de documento ${tipoDocumento}` }, { status: 400 })
  }

  const columnasPago = resolverPagosFactura(subtotal, body.metodoPago, body.pagos)
  if ('error' in columnasPago) {
    return NextResponse.json({ error: columnasPago.error }, { status: 400 })
  }
  if (recargo > 0) columnasPago.pagoTarjeta = round2((columnasPago.pagoTarjeta ?? 0) + recargo)

  let factura
  try {
    factura = await prisma.$transaction(async (tx) => {
      for (const item of items) {
        if (!item.productoId) continue
        const updated = await tx.producto.updateMany({
          where: { id: item.productoId, stock: { gte: item.cantidad } },
          data: { stock: { decrement: item.cantidad } },
        })
        if (updated.count !== 1) {
          throw new StockInsuficienteError(`Stock insuficiente para ${item.nombre}`)
        }
      }

      const prefijo = resolverPrefijo(tipoDocumento)
      const numeracionComprobante = await obtenerCorrelativo(tx, {
        ruc: configuracion.ruc!,
        tipoDocumento,
        serie: serieConfig.serie,
        prefijo,
    })

    const gravadas = round2(total / (1 + IGV_PORCENTAJE / 100))
    const igv = round2(gravadas * (IGV_PORCENTAJE / 100))

    const creada = await tx.factura.create({
      data: {
        cliente: { connect: { id: body.clienteId } },
        ...(paquetesACerrar.length === 1 ? { paquete: { connect: { id: paquetesACerrar[0].id } } } : {}),
        tipo: tipo as 'BOLETA' | 'FACTURA' | 'NOTA_VENTA',
        total,
        recargo,
        metodoPago: columnasPago.metodoPago as 'EFECTIVO' | 'TARJETA' | 'YAPE' | 'PLIN' | 'TRANSFERENCIA' | 'DEPOSITO' | 'MIXTO',
        estado: body.estado || 'PAGADO',
        items: {
          create: items.map((item: any) => {
            const { productoId, ...rest } = item
            return { ...rest, producto: productoId ? { connect: { id: productoId } } : undefined }
          }),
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
        usuario: { connect: { id: session.user.id } },
        ruc: configuracion.ruc,
        ...(receptor ? { receptorRuc: receptor.ruc, receptorRazonSocial: receptor.razonSocial, receptorDireccion: receptor.direccion || null } : {}),
        pagoEfectivo: columnasPago.pagoEfectivo,
        pagoTarjeta: columnasPago.pagoTarjeta,
        pagoYape: columnasPago.pagoYape,
        pagoTransferencia: columnasPago.pagoTransferencia,
        pagoDeposito: columnasPago.pagoDeposito,
      },
      include: { cliente: true, items: true },
    })

    for (const comision of comisionesManuales) {
      await registrarGastoComision(tx, { ...comision, usuarioId: session.user.id })
    }

    if (paquetesACerrar.length > 0) {
      const cerrados = await tx.paquete.updateMany({
        where: { id: { in: paquetesACerrar.map((p) => p.id) }, estado: 'ABIERTO' },
        data: { estado: 'CERRADO', cerradoAt: new Date() },
      })
      if (cerrados.count !== paquetesACerrar.length) throw new Error('PAQUETE_YA_CERRADO')
    }

    // Las líneas que seguían en curso se finalizan al cobrarlas (y se cierra la visita si ya no queda nada abierto).
    const lineasEnCurso = lineasTratamiento.filter((linea) => linea.estado === 'EN_CURSO')
    if (lineasEnCurso.length > 0) {
      await tx.atencionTratamiento.updateMany({
        where: { id: { in: lineasEnCurso.map((linea) => linea.id) }, estado: 'EN_CURSO' },
        data: { estado: 'FINALIZADA', horaFin: new Date() },
      })
    }

    if (lineasTratamiento.length > 0) {
      await tx.atencionTratamiento.updateMany({
        where: { id: { in: lineasTratamiento.map((linea) => linea.id) } },
        data: { facturaId: creada.id },
      })
    }
    if (lineasProducto.length > 0) {
      await tx.atencionProducto.updateMany({
        where: { id: { in: lineasProducto.map((linea) => linea.id) } },
        data: { facturaId: creada.id },
      })
    }

    for (const atencionId of Array.from(new Set(lineasEnCurso.map((linea) => linea.atencionId)))) {
      await cerrarSesionSiCorresponde(tx, atencionId, session.user.id)
    }

    return creada
    })
  } catch (error) {
    console.error('Error al registrar la factura', error)
    if (error instanceof Error && error.message === 'PAQUETE_YA_CERRADO') {
      return NextResponse.json({ error: 'Un paquete seleccionado ya fue cerrado por otro usuario. Recarga e intenta de nuevo.' }, { status: 409 })
    }
    if (error instanceof StockInsuficienteError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    return NextResponse.json({ error: 'No se pudo registrar la factura. Intenta nuevamente.' }, { status: 500 })
  }

  const facturaFinal = factura.tipo === 'NOTA_VENTA' ? factura : (await enviarFacturaASunat(factura.id)) ?? factura

  return NextResponse.json(facturaFinal, { status: 201 })
}
