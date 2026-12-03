-- AlterTable
ALTER TABLE "AtencionTratamiento" ADD COLUMN "paqueteId" TEXT;

-- CreateIndex
CREATE INDEX "AtencionTratamiento_paqueteId_idx" ON "AtencionTratamiento"("paqueteId");

-- AddForeignKey
ALTER TABLE "AtencionTratamiento" ADD CONSTRAINT "AtencionTratamiento_paqueteId_fkey" FOREIGN KEY ("paqueteId") REFERENCES "Paquete"("id") ON DELETE SET NULL ON UPDATE CASCADE;
