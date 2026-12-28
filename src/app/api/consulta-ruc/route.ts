import { NextResponse } from 'next/server'
import { requireApiAuth } from '@/lib/api-auth'
import { consultarContribuyente } from '@/lib/consultaRuc'

export const dynamic = 'force-dynamic'

// POST para que el DNI/RUC no quede en la URL ni en los logs de acceso.
export async function POST(req: Request) {
  const guard = await requireApiAuth()
  if (guard) return guard

  const body = await req.json().catch(() => null)
  const numero = typeof body?.numero === 'string' ? body.numero : ''

  return NextResponse.json(await consultarContribuyente(numero))
}
