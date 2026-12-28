'use client'

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { direccionTexto } from '@/components/ConsultaDocumento'
import { Spinner } from '@/components/Spinner'
import type { ResultadoConsulta } from '@/lib/consultaRuc'
import { rucValido, type ReceptorFactura } from '@/lib/ruc'

interface Props {
  /** Receptor propuesto; se vuelve a cargar solo cuando cambia `clave` (cliente o factura). */
  inicial: ReceptorFactura
  clave?: string
  value: ReceptorFactura
  onChange: Dispatch<SetStateAction<ReceptorFactura>>
}

type Aviso = { texto: string; alerta: boolean }

const SIN_DATOS = {
  'numero-invalido': 'El RUC no es válido, revisa los dígitos',
  'no-encontrado': 'No encontramos este RUC en el padrón de SUNAT',
  'no-disponible': 'La consulta RUC no está disponible: escribe la razón social a mano',
}

/** RUC, razón social y dirección a los que se emite la factura; no modifica la ficha del cliente. */
export function ReceptorFacturaFields({ inicial, clave, value, onChange }: Props) {
  const [consultando, setConsultando] = useState(false)
  const [aviso, setAviso] = useState<Aviso | null>(null)

  useEffect(() => {
    onChange(inicial)
    // Solo al cambiar la clave: no debe pisar lo que se escribe a mano.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave])

  useEffect(() => {
    setAviso(null)
    setConsultando(false)
    if (value.ruc.length !== 11) return
    if (!rucValido(value.ruc)) {
      setAviso({ texto: SIN_DATOS['numero-invalido'], alerta: true })
      return
    }

    const controller = new AbortController()
    setConsultando(true)
    fetch('/api/consulta-ruc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ numero: value.ruc }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const resultado: ResultadoConsulta = response.ok ? await response.json() : { tipo: 'no-disponible' }
        if (controller.signal.aborted) return
        if (resultado.tipo !== 'encontrado') {
          setAviso({ texto: SIN_DATOS[resultado.tipo], alerta: true })
          return
        }
        const { contribuyente } = resultado
        onChange((prev) => ({
          ruc: prev.ruc,
          razonSocial: contribuyente.razonSocial?.trim() || prev.razonSocial,
          direccion: direccionTexto(contribuyente) || prev.direccion,
        }))
        setAviso({
          texto: `SUNAT: ${contribuyente.estado || 'sin estado'} / ${contribuyente.condicion || 'sin condición'}${contribuyente.enPadron ? '' : ' (ya no figura en el padrón)'}`,
          alerta: contribuyente.estado !== 'ACTIVO' || contribuyente.condicion !== 'HABIDO' || !contribuyente.enPadron,
        })
      })
      .catch(() => {
        if (!controller.signal.aborted) setAviso({ texto: SIN_DATOS['no-disponible'], alerta: true })
      })
      .finally(() => {
        if (!controller.signal.aborted) setConsultando(false)
      })
    return () => controller.abort()
  }, [value.ruc, onChange])

  return (
    <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
      <p className="text-sm font-semibold text-slate-900">Factura a nombre de</p>
      <p className="text-xs text-slate-500">Puede ser una empresa distinta al cliente. Solo vale para este comprobante.</p>
      <div className="mt-3 grid gap-4 sm:grid-cols-[0.8fr_1.6fr]">
        <div>
          <label htmlFor="receptor-ruc" className="block text-sm font-medium text-slate-700">RUC</label>
          <input
            id="receptor-ruc"
            inputMode="numeric"
            autoComplete="off"
            value={value.ruc}
            onChange={(event) => {
              const ruc = event.target.value.replace(/\D/g, '').slice(0, 11)
              // Otro RUC es otra empresa: no arrastrar los datos de la anterior.
              if (ruc !== value.ruc) onChange({ ruc, razonSocial: '', direccion: '' })
            }}
            placeholder="11 dígitos"
            className="field mt-2 bg-white"
          />
        </div>
        <div>
          <label htmlFor="receptor-razon-social" className="block text-sm font-medium text-slate-700">Razón social</label>
          <input
            id="receptor-razon-social"
            autoComplete="off"
            value={value.razonSocial}
            onChange={(event) => onChange((prev) => ({ ...prev, razonSocial: event.target.value }))}
            className="field mt-2 bg-white"
          />
        </div>
      </div>
      <div className="mt-3">
        <label htmlFor="receptor-direccion" className="block text-sm font-medium text-slate-700">Dirección (opcional)</label>
        <input
          id="receptor-direccion"
          autoComplete="off"
          value={value.direccion}
          onChange={(event) => onChange((prev) => ({ ...prev, direccion: event.target.value }))}
          className="field mt-2 bg-white"
        />
      </div>
      {consultando ? (
        <p className="mt-2 flex items-center gap-2 text-xs text-slate-500"><Spinner /> Consultando RUC...</p>
      ) : aviso && (
        <p className={`mt-2 text-xs font-semibold ${aviso.alerta ? 'text-amber-700' : 'text-emerald-700'}`}>{aviso.texto}</p>
      )}
    </div>
  )
}
