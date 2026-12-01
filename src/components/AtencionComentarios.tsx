'use client'

import { useEffect, useState } from 'react'
import { useToast } from '@/components/Toast'

interface Comentario {
  id: string
  texto: string
  creadoAt: string
  usuario: { id: string; name: string } | null
}

function formatearFecha(fecha: string) {
  return new Date(fecha).toLocaleString('es-PE', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function AtencionComentarios({ atencionId, onCambio }: { atencionId: string; onCambio?: () => void }) {
  const toast = useToast()
  const [comentarios, setComentarios] = useState<Comentario[]>([])
  const [texto, setTexto] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  const cargar = () => {
    fetch(`/api/atenciones/${atencionId}/comentarios`)
      .then((res) => res.json())
      .then((data) => setComentarios(Array.isArray(data) ? data : []))
  }

  useEffect(() => {
    cargar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atencionId])

  const guardar = async () => {
    if (guardando || !texto.trim()) return
    setGuardando(true)
    setError('')
    try {
      const response = await fetch(`/api/atenciones/${atencionId}/comentarios`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texto }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        setError(data?.error || 'No se pudo guardar el comentario')
        return
      }
      setTexto('')
      cargar()
      onCambio?.()
      toast.success('Comentario guardado')
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="rounded-3xl border border-slate-200 p-4">
      <p className="text-sm font-semibold text-slate-700">Comentarios de seguimiento</p>
      <p className="text-xs text-slate-500">Quedan guardados con fecha y autor en el histórico de atenciones.</p>
      {error && <p className="mt-3 rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-900">{error}</p>}
      <ul className="mt-3 space-y-2">
        {comentarios.map((comentario) => (
          <li key={comentario.id} className="rounded-2xl bg-slate-50 px-3 py-2 text-sm text-slate-700">
            <p className="whitespace-pre-wrap">{comentario.texto}</p>
            <p className="mt-1 text-[11px] text-slate-500">{comentario.usuario?.name ?? 'Usuario'} · {formatearFecha(comentario.creadoAt)}</p>
          </li>
        ))}
        {comentarios.length === 0 && <li className="text-sm text-slate-500">Aún no hay comentarios para esta sesión.</li>}
      </ul>
      <div className="mt-4 flex flex-wrap items-start gap-3">
        <textarea
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          rows={2}
          maxLength={1000}
          placeholder="Escribe un comentario (ej. reacción de la piel, indicaciones)"
          className="field !mt-0 min-w-[12rem] flex-1"
        />
        <button
          type="button"
          disabled={guardando || !texto.trim()}
          onClick={() => void guardar()}
          className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
        >
          {guardando ? 'Guardando...' : 'Agregar comentario'}
        </button>
      </div>
    </div>
  )
}
