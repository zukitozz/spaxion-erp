-- CreateTable
CREATE TABLE "AtencionComentario" (
    "id" TEXT NOT NULL,
    "atencionId" TEXT NOT NULL,
    "usuarioId" TEXT,
    "texto" TEXT NOT NULL,
    "creadoAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AtencionComentario_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AtencionComentario_atencionId_idx" ON "AtencionComentario"("atencionId");

-- AddForeignKey
ALTER TABLE "AtencionComentario" ADD CONSTRAINT "AtencionComentario_atencionId_fkey" FOREIGN KEY ("atencionId") REFERENCES "Atencion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AtencionComentario" ADD CONSTRAINT "AtencionComentario_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
