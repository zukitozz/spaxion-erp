# Spaxión ERP/POS

Proyecto inicial para un sistema ERP/POS de gestión de spa con Next.js 14, PostgreSQL y Prisma.

## Estructura

- `src/app`: rutas principales de la aplicación
- `src/components`: UI reusable
- `src/store`: estado frontend con zustand
- `src/lib`: configuración de Prisma y librerías de integración
- `prisma/schema.prisma`: modelo de datos para usuarios, clientes, cabinas, inventario y facturación

## Cómo usar

1. Instalar dependencias:
   ```bash
   npm install
   ```
2. Copiar `.env.example` como `.env` y configurar `DATABASE_URL` con el endpoint de AWS RDS.
3. Generar Prisma Client:
   ```bash
   npx prisma generate
   ```
4. Aplicar el esquema en PostgreSQL:
   ```bash
   npx prisma migrate dev --name initial_schema
   ```
5. Iniciar servidor de desarrollo:
   ```bash
   npm run dev
   ```

6. Crear o actualizar el primer administrador:
   ```bash
   npm run seed
   ```
   Usa `ADMIN_EMAIL`, `ADMIN_PASSWORD` y `ADMIN_NAME` en el entorno. La contraseña se guarda con bcrypt.

## Notas

- `.env` y `.env.local` están excluidos de Git; no publiques las credenciales de RDS.
- La aplicación usa NextAuth con credenciales almacenadas en el modelo `User`.
- Debes crear el primer usuario administrador mediante un proceso controlado antes de iniciar sesión.
- Las rutas de API respaldadas por Prisma se ejecutan dinámicamente contra PostgreSQL.
- El registro de factura se guarda localmente en PostgreSQL y, para Boleta/Factura (no para Nota de venta), puede enviarse a SUNAT desde el botón "Enviar a SUNAT" en Facturación — llama a `/api/facturacion/enviar`, que usa el facturador (`src/lib/facturador.ts`, spec en facturador-api):
  - `FACTURADOR_URL`: URL base del servicio (ej. `https://facturador.peru-hub.com`).
  - `FACTURADOR_RUC_EMISOR`: RUC emisor (11 dígitos) que va en la URL `/empresas/{ruc}/comprobantes`.
  - `CRON_SECRET` (opcional): permite que un cron llame `POST /api/facturacion/resumen-diario` (descarga los CDR pendientes de facturas/notas, que el facturador conserva 7 días) con `Authorization: Bearer`.
  - `FACTURADOR_API_KEY`: API key del facturador, enviada como `X-API-Key` en todas las llamadas (solo backend, no exponer al cliente).
  - Se llama solo desde el backend. Las boletas quedan `generado` y el facturador las declara solo en el resumen diario (00:10 hora de Lima); ya no se llama a `/resumenes-diarios`.
  - Razón social, dirección fiscal y UBIGEO del emisor se configuran en Ajustes/Configuracion (`razonSocial`, `direccionFiscal`, `codigoUbigeo`), no como variables de entorno.
  - Una Factura exige RUC: por defecto el registrado del cliente, pero al facturar se puede ingresar otro (queda en `Factura.receptorRuc/receptorRazonSocial/receptorDireccion`, sin tocar la ficha del cliente). Una Boleta acepta DNI o RUC.
- Consulta de RUC/DNI (`src/lib/consultaRuc.ts`), desde el formulario de clientes y el alta rápida de facturación y los datos de la factura. Solo backend:
  - `CONSULTA_RUC_URL`: `https://zpme8cbjcg.execute-api.us-east-2.amazonaws.com/v1`
  - `CONSULTA_RUC_API_KEY`: se obtiene en AWS (`us-east-2`) → API Gateway → API keys → `consulta-ruc`. Configurarla como secreto en el hosting.
  - La consulta por DNI solo encuentra personas naturales con RUC (no reemplaza a RENIEC).
- Google Calendar se integra con OAuth 2.0 real (dos sentidos):
  1. En [Google Cloud Console](https://console.cloud.google.com/), crea un proyecto y habilita "Google Calendar API".
  2. Configura la pantalla de consentimiento OAuth (modo interno o externo con tu email como test user).
  3. Crea una credencial "OAuth 2.0 Client ID" tipo *Web application*, con redirect URI `<NEXTAUTH_URL>/api/integraciones/google-calendar/callback`.
  4. Copia el Client ID/Secret a `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` en `.env`.
  5. Desde Ajustes (rol Gerente), pulsa "Conectar con Google" para autorizar la cuenta; el refresh token queda cifrado en la tabla `Configuracion`.
  - Con la sincronización activada (`googleCalendarActivo`), crear/editar/eliminar una cita en la app se refleja en Calendar, y al abrir el módulo de Citas se hace polling de Calendar hacia la app: los eventos nuevos se vinculan a un cliente si su DNI/RUC o nombre aparece en la descripción del evento; si no hay coincidencia, la cita se importa sin cliente asignado.
- Las fotos de atenciones y productos se guardan en S3 (`src/lib/storage.ts`), no en disco local — necesario en hosting serverless (Vercel), donde el filesystem no persiste entre despliegues:
  1. Crea un bucket S3 privado (bloqueo de acceso público activado, es el valor por defecto).
  2. Crea un usuario IAM dedicado con una policy que solo permita `s3:PutObject`/`s3:GetObject` sobre ese bucket (evita reusar credenciales de administrador en la app).
  3. Copia el nombre del bucket, la región y el access key/secret del usuario IAM a `AWS_S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` en `.env`.
  4. El bucket se mantiene privado: las fotos se sirven con URLs firmadas (`urlFirmada`, 12 horas de vigencia) generadas en cada respuesta de la API, nunca con una URL pública fija.
