// Utilidades de RUC sin secretos: se pueden usar tanto en pantallas como en el servidor.

/** Datos de la empresa a la que se emite una factura; pueden ser distintos a los del cliente atendido. */
export interface ReceptorFactura {
  ruc: string
  razonSocial: string
  direccion: string
}

export const RECEPTOR_VACIO: ReceptorFactura = { ruc: '', razonSocial: '', direccion: '' }

/** Receptor propuesto: el RUC registrado del cliente, o vacío si no tiene. */
export function receptorDeCliente(cliente?: { nombre: string; ruc?: string | null; razonSocial?: string | null } | null): ReceptorFactura {
  if (!cliente?.ruc) return RECEPTOR_VACIO
  return { ruc: cliente.ruc, razonSocial: cliente.razonSocial || cliente.nombre, direccion: '' }
}

/** 11 dígitos con dígito verificador correcto (módulo 11 de SUNAT). */
export function rucValido(ruc: string): boolean {
  if (!/^\d{11}$/.test(ruc)) return false
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]
  const suma = pesos.reduce((s, peso, i) => s + peso * Number(ruc[i]), 0)
  return (11 - (suma % 11)) % 10 === Number(ruc[10])
}

export function receptorCompleto(receptor: ReceptorFactura): boolean {
  return rucValido(receptor.ruc) && receptor.razonSocial.trim().length > 0
}

/**
 * Receptor de una factura: el ingresado al facturar o, si no se envió, el RUC registrado del
 * cliente. Se valida antes de numerar para no gastar un correlativo en algo que SUNAT rechazará.
 */
export function resolverReceptor(
  entrada: unknown,
  cliente: { nombre: string; ruc: string | null; razonSocial: string | null },
): { receptor: ReceptorFactura } | { error: string } {
  if (entrada == null) {
    if (!cliente.ruc) return { error: 'El cliente no tiene RUC registrado: ingresa el RUC al que se emite la factura' }
    return { receptor: receptorDeCliente(cliente) }
  }
  const datos = entrada as Record<string, unknown>
  const texto = (valor: unknown) => (typeof valor === 'string' ? valor.trim().replace(/\s+/g, ' ') : '')
  const receptor = { ruc: texto(datos.ruc), razonSocial: texto(datos.razonSocial), direccion: texto(datos.direccion) }
  if (!rucValido(receptor.ruc)) return { error: 'El RUC de la factura no es válido, revisa los dígitos' }
  if (!receptor.razonSocial) return { error: 'La razón social es obligatoria para emitir la factura' }
  return { receptor }
}
