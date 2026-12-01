import { NextResponse } from 'next/server'
import { requireApiAuth } from '@/lib/api-auth'
import { listarAtencionesEnCurso } from '@/lib/atenciones'

export const dynamic = 'force-dynamic'

export async function GET() {
  const guard = await requireApiAuth(['ADMIN', 'SUPERVISOR', 'ESTETICISTA'])
  if (guard) return guard

  const atenciones = await listarAtencionesEnCurso()

  return NextResponse.json(atenciones)
}
