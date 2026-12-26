import QRCode from 'qrcode'

export interface TicketClienteInfo {
  nombre: string
  dni?: string | null
  ruc?: string | null
  carnetExtranjeria?: string | null
  razonSocial?: string | null
}

export interface TicketItemInfo {
  nombre: string
  cantidad: number
  precioUnit: number
  total: number
}

export interface TicketFacturaInfo {
  tipo: 'BOLETA' | 'FACTURA' | 'NOTA_VENTA'
  numeracionComprobante: string | null
  fechaHora: string | null
  metodoPago: string
  total: number
  gravadas?: number | null
  igv?: number | null
  montoLetras?: string | null
  cliente: TicketClienteInfo
  receptorRuc?: string | null
  receptorRazonSocial?: string | null
  receptorDireccion?: string | null
  items: TicketItemInfo[]
  pagoEfectivo?: number | null
  pagoTarjeta?: number | null
  pagoYape?: number | null
  pagoTransferencia?: number | null
  pagoDeposito?: number | null
}

export interface TicketEmpresaInfo {
  nombreEmpresa: string
  ruc?: string | null
  razonSocial?: string | null
  direccionFiscal?: string | null
}

const NOMBRE_TIPO: Record<string, string> = {
  BOLETA: 'BOLETA DE VENTA ELECTRÓNICA',
  FACTURA: 'FACTURA ELECTRÓNICA',
}

const NOMBRE_METODO_PAGO: Record<string, string> = {
  EFECTIVO: 'Efectivo',
  TARJETA: 'Tarjeta',
  YAPE: 'Yape',
  PLIN: 'Plin',
  TRANSFERENCIA: 'Transferencia',
  DEPOSITO: 'Depósito en cuenta',
  MIXTO: 'Mixto',
}

/** Solo boletas y facturas se imprimen como ticket; las notas de venta no llevan comprobante SUNAT. */
export function puedeImprimirTicket(tipo: string): boolean {
  return tipo === 'BOLETA' || tipo === 'FACTURA'
}

// TODO: reemplazar por la cadena para código QR y el hash reales que exige SUNAT
// para boletas/facturas electrónicas en cuanto se defina el formato exacto.
const QR_GENERICO = 'https://www.sunat.gob.pe'
const HASH_GENERICO = 'PENDIENTE-DEFINIR-HASH'

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] ?? char
  ))
}

function construirHtmlTicket(factura: TicketFacturaInfo, empresa: TicketEmpresaInfo, qrDataUrl: string): string {
  // Mismo criterio que datosReceptor (facturador.ts): el ticket debe mostrar al receptor declarado a SUNAT.
  const { cliente } = factura
  const rucReceptor = factura.receptorRuc || cliente.ruc
  const nombreReceptor = factura.receptorRazonSocial || (rucReceptor && cliente.razonSocial) || cliente.nombre
  const documentoReceptor = rucReceptor
    ? `RUC: ${rucReceptor}`
    : cliente.dni
      ? `DNI: ${cliente.dni}`
      : cliente.carnetExtranjeria
        ? `CE: ${cliente.carnetExtranjeria}`
        : ''

  const filasItems = factura.items.map((item) => `
    <div class="fila-item">
      <span>${item.cantidad} x ${escapeHtml(item.nombre)}</span>
      <span>S/ ${item.total.toFixed(2)}</span>
    </div>
  `).join('')

  const desglosePago = factura.metodoPago === 'MIXTO'
    ? [
        ['Efectivo', factura.pagoEfectivo],
        ['Tarjeta', factura.pagoTarjeta],
        ['Yape/Plin', factura.pagoYape],
        ['Transferencia', factura.pagoTransferencia],
        ['Depósito', factura.pagoDeposito],
      ]
        .filter((fila): fila is [string, number] => typeof fila[1] === 'number' && fila[1] > 0)
        .map(([nombre, monto]) => `<div class="fila"><span>${nombre}</span><span>S/ ${monto.toFixed(2)}</span></div>`)
        .join('')
    : ''

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Ticket</title>
<style>
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  /* Peso de fuente alto en todo el ticket: las impresoras térmicas dithean el
     antialiasing del texto normal y sale borroso; en negrita/semibold los
     trazos son lo bastante gruesos como para imprimirse nítidos. */
  body { width: 76mm; margin: 0 auto; padding: 2mm 3mm; font-family: Arial, Helvetica, sans-serif; font-size: 12px; font-weight: 500; color: #000; }
  .centrado { text-align: center; }
  .separador { border-top: 1px dashed #000; margin: 6px 0; }
  .fila { display: flex; justify-content: space-between; gap: 8px; }
  .fila-item { display: flex; justify-content: space-between; gap: 8px; margin: 2px 0; }
  h1 { font-size: 14px; margin: 0 0 2px; font-weight: 600; }
  p { margin: 0; }
  .total { font-size: 14px; font-weight: 600; }
  .hash { font-size: 9px; font-weight: 400; word-break: break-all; margin-top: 4px; }
</style>
</head>
<body>
  <div class="centrado">
    <h1>${escapeHtml(empresa.nombreEmpresa)}</h1>
    ${empresa.ruc ? `<p>RUC: ${escapeHtml(empresa.ruc)}</p>` : ''}
    ${empresa.direccionFiscal ? `<p>${escapeHtml(empresa.direccionFiscal)}</p>` : ''}
  </div>
  <div class="separador"></div>
  <div class="centrado">
    <p><strong>${NOMBRE_TIPO[factura.tipo] || factura.tipo}</strong></p>
    <p>${escapeHtml(factura.numeracionComprobante || 'Sin numeración')}</p>
  </div>
  <div class="separador"></div>
  <p>Fecha: ${factura.fechaHora ? new Date(factura.fechaHora).toLocaleString('es-PE') : '-'}</p>
  <p>${rucReceptor ? 'Razón social' : 'Cliente'}: ${escapeHtml(nombreReceptor)}</p>
  ${documentoReceptor ? `<p>${escapeHtml(documentoReceptor)}</p>` : ''}
  ${factura.receptorDireccion ? `<p>Dirección: ${escapeHtml(factura.receptorDireccion)}</p>` : ''}
  <div class="separador"></div>
  ${filasItems}
  <div class="separador"></div>
  ${factura.gravadas != null ? `<div class="fila"><span>Op. gravada</span><span>S/ ${factura.gravadas.toFixed(2)}</span></div>` : ''}
  ${factura.igv != null ? `<div class="fila"><span>IGV (18%)</span><span>S/ ${factura.igv.toFixed(2)}</span></div>` : ''}
  <div class="fila total"><span>TOTAL</span><span>S/ ${factura.total.toFixed(2)}</span></div>
  ${factura.montoLetras ? `<p>Son: ${escapeHtml(factura.montoLetras)}</p>` : ''}
  <p>Método de pago: ${NOMBRE_METODO_PAGO[factura.metodoPago] || factura.metodoPago}</p>
  ${desglosePago}
  <div class="separador"></div>
  <div class="centrado">
    <img src="${qrDataUrl}" width="130" height="130" alt="Código QR" />
    <p class="hash">Hash: ${escapeHtml(HASH_GENERICO)}</p>
  </div>
  <div class="separador"></div>
  <p class="centrado">¡Gracias por su preferencia!</p>
</body>
</html>`
}

function obtenerIframeImpresion(): HTMLIFrameElement {
  const existente = document.getElementById('ticket-print-frame') as HTMLIFrameElement | null
  if (existente) return existente

  const iframe = document.createElement('iframe')
  iframe.id = 'ticket-print-frame'
  iframe.style.position = 'fixed'
  iframe.style.right = '0'
  iframe.style.bottom = '0'
  iframe.style.width = '0'
  iframe.style.height = '0'
  iframe.style.border = '0'
  document.body.appendChild(iframe)
  return iframe
}

/** Imprime el ticket en la impresora predeterminada de Windows vía el diálogo nativo del navegador. */
export async function imprimirTicket(factura: TicketFacturaInfo, empresa: TicketEmpresaInfo): Promise<void> {
  if (typeof window === 'undefined' || !puedeImprimirTicket(factura.tipo)) return

  const qrDataUrl = await QRCode.toDataURL(QR_GENERICO, { margin: 0, width: 260 })

  const iframe = obtenerIframeImpresion()
  const doc = iframe.contentDocument || iframe.contentWindow?.document
  if (!doc) return

  doc.open()
  doc.write(construirHtmlTicket(factura, empresa, qrDataUrl))
  doc.close()

  const disparar = () => {
    iframe.contentWindow?.focus()
    iframe.contentWindow?.print()
  }
  iframe.onload = () => setTimeout(disparar, 150)
}
