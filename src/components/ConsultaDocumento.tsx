'use client'

import { useEffect, useRef, useState } from 'react'
import { Spinner } from '@/components/Spinner'
import type { Contribuyente, ResultadoConsulta } from '@/lib/consultaRuc'

export function direccionTexto({ direccion: d }: Contribuyente) {
  const con = (etiqueta: string, valor: string | null) => {
    const limpio = valor?.trim()
    return limpio && !/^-+$/.test(limpio) ? `${etiqueta}${limpio}` : ''
  }
  // En los datos de SUNAT, codigoZona es el tipo de zona (URB.) y tipoZona su nombre.
  return [
    con('', d.tipoVia), con('', d.nombreVia), con('NRO. ', d.numero), con('INT. ', d.interior),
    con('DPTO. ', d.departamento), con('MZA. ', d.manzana), con('LOTE ', d.lote), con('KM. ', d.kilometro),
    con('', d.codigoZona), con('', d.tipoZona),
  ].filter(Boolean).join(' ')
}

interface Props {
  tipo: 'DNI' | 'RUC'
  numero: string
  onEncontrado: (contribuyente: Contribuyente) => void
  /** Solo para DNI: permite copiar el RUC encontrado, nunca se copia solo. */
  onUsarRuc?: (contribuyente: Contribuyente) => void
}

export function ConsultaDocumento({ tipo, numero, onEncontrado, onUsarRuc }: Props) {
  const limpio = numero.replace(/\s/g, '')
  const actual = `${tipo}:${limpio}`
  const actualRef = useRef<string | null>(actual)
  const [consultando, setConsultando] = useState<string | null>(null)
  const [respuesta, setRespuesta] = useState<{ clave: string; resultado: ResultadoConsulta } | null>(null)

  useEffect(() => {
    actualRef.current = actual
    return () => { actualRef.current = null }
  }, [actual])

  if (!limpio) return null

  const consultar = async () => {
    const clave = actual
    let resultado: ResultadoConsulta = { tipo: 'numero-invalido' }
    setConsultando(clave)
    if (limpio.length === (tipo === 'DNI' ? 8 : 11)) {
      try {
        const response = await fetch('/api/consulta-ruc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ numero: limpio }),
        })
        resultado = response.ok ? await response.json() : { tipo: 'no-disponible' }
      } catch {
        resultado = { tipo: 'no-disponible' }
      }
    }
    setConsultando(null)
    // El número cambió o se cerró el formulario mientras se consultaba: descartar.
    if (actualRef.current !== clave) return
    setRespuesta({ clave, resultado })
    if (resultado.tipo === 'encontrado') onEncontrado(resultado.contribuyente)
  }

  const resultado = respuesta?.clave === actual ? respuesta.resultado : null
  const contribuyente = resultado?.tipo === 'encontrado' ? resultado.contribuyente : null
  const conAviso = contribuyente && (contribuyente.estado !== 'ACTIVO' || contribuyente.condicion !== 'HABIDO' || !contribuyente.enPadron)
  const direccion = contribuyente ? direccionTexto(contribuyente) : ''

  return (
    <div className="space-y-2 text-sm">
      <button
        type="button"
        onClick={() => void consultar()}
        disabled={consultando === actual}
        className="flex items-center gap-2 font-semibold text-emerald-700 disabled:opacity-60"
      >
        {consultando === actual && <Spinner />}
        {consultando === actual ? 'Consultando...' : `Consultar ${tipo}`}
      </button>

      <div aria-live="polite">
        {resultado?.tipo === 'numero-invalido' && (
          <p className="text-rose-600">{tipo === 'DNI' ? 'El DNI debe tener 8 dígitos.' : 'El RUC no es válido: revisa sus 11 dígitos.'}</p>
        )}
        {resultado?.tipo === 'no-encontrado' && (
          <p className="text-slate-600">
            {tipo === 'DNI' ? 'No encontramos un RUC para este DNI.' : 'No encontramos este RUC en el padrón.'} Puedes escribir el nombre a mano.
          </p>
        )}
        {resultado?.tipo === 'no-disponible' && (
          <p className="text-amber-700">La consulta no está disponible ahora. Puedes escribir los datos a mano.</p>
        )}
        {contribuyente && (
          <div className={`rounded-2xl px-4 py-3 ${conAviso ? 'bg-amber-50 text-amber-800' : 'bg-[#ecf8f2] text-[#173d36]'}`}>
            {conAviso && <p className="font-bold">Atención: revisa el estado de este contribuyente.</p>}
            <p className="font-semibold">{contribuyente.razonSocial || 'Sin nombre registrado'}</p>
            <p>RUC {contribuyente.ruc}</p>
            <p>Estado: {contribuyente.estado || 'sin dato'} · Condición: {contribuyente.condicion || 'sin dato'}</p>
            {!contribuyente.enPadron && <p>Ya no aparece en el padrón de SUNAT.</p>}
            {direccion && <p>{direccion}</p>}
            {tipo === 'DNI' && onUsarRuc && (
              <button type="button" onClick={() => onUsarRuc(contribuyente)} className="mt-1 font-semibold underline">
                Usar este RUC (la boleta saldrá con RUC)
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
