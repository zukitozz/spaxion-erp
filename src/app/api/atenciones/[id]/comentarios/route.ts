import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireApiAuth } from '@/lib/api-auth'
import { auth } from '@/lib/auth'

export const dynamic = 'force-dynamic'

const TEXTO_MAX = 1000

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const guard = await requireApiAuth(['ADMIN', 'SUPERVISOR', 'ESTETICISTA'])
  if (guard) return guard

  const comentarios = await prisma.atencionComentario.findMany({
    where: { atencionId: params.id },
    include: { usuario: { select: { id: true, name: true } } },
    orderBy: { creadoAt: 'asc' },
  })
  return NextResponse.json(comentarios)
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireApiAuth(['ADMIN', 'SUPERVISOR', 'ESTETICISTA'])
  if (guard) return guard

  const session = await auth()
  const body = await req.json().catch(() => null)
  const texto = typeof body?.texto === 'string' ? body.texto.trim() : ''
  if (!texto) return NextResponse.json({ error: 'El comentario no puede estar vacío' }, { status: 400 })
  if (texto.length > TEXTO_MAX) return NextResponse.json({ error: `El comentario supera los ${TEXTO_MAX} caracteres` }, { status: 400 })

  const atencion = await prisma.atencion.findUnique({ where: { id: params.id }, select: { id: true } })
  if (!atencion) return NextResponse.json({ error: 'Atención no encontrada' }, { status: 404 })

  const comentario = await prisma.atencionComentario.create({
    data: { atencionId: atencion.id, usuarioId: session?.user?.id ?? null, texto },
    include: { usuario: { select: { id: true, name: true } } },
  })
  return NextResponse.json(comentario, { status: 201 })
}
