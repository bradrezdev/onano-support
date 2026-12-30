# Alta de WhatsApp en Twilio (número +1 205 894 6147)

Guía de operador: lo que hay que hacer **en la consola de Twilio** para que el
CRM pueda recibir y enviar WhatsApp de verdad, y qué valores hay que entregar
después. No hay secretos en este documento.

La API ya está escrita de las dos puntas:

| Punta | Estado | Qué falta |
|---|---|---|
| Entrada | Lista | La URL pública del webhook y las credenciales |
| Salida | Lista (`sendOutboundReply`) | Las credenciales y el remitente registrado |

---

## 0. Antes de tocar la consola

Tres cosas tienen que estar listas. Si falta una, Twilio acepta el alta pero
el mensaje nunca sale:

1. **La cuenta de Twilio debe estar "upgraded"** (con método de pago). Una
   cuenta de prueba no puede registrar un número en WhatsApp.
   `Console → Admin → Account billing → Upgrade account`.
2. **Una cuenta de Meta Business** con acceso de administrador, y el negocio
   **verificado**. La verificación la pide Meta, no Twilio: sin ella el
   número queda limitado a 250 mensajes iniciados por el negocio cada 24 h.
3. **Un solo WABA (cuenta de WhatsApp Business) por cuenta de Twilio.** En el
   flujo *Self Sign-up* la cuenta de WhatsApp se crea desde la propia cuenta
   de Twilio; no se puede linkingar una que ya exista para otra cuenta de
   Twilio (eso es el flujo de ISV/Tech Provider, que no es este caso).

---

## 1. Confirmar el número

`Console → Phone Numbers → +1 205 894 6147` (ya está comprado).

Un número local de EE. UU. de diez dígitos **sí** es válido para WhatsApp
—manda el prefijo de país, no el formato. No se toca nada aquí todavía.

---

## 2. Registrar el número como remitente de WhatsApp (Self Sign-up)

`Console → Phone Numbers → +1 205 894 6147 → Configure / Set up WhatsApp`.

El asistente pide:

- **Nombre visible (display name)**: el nombre por el que verá al cliente el
  número. Ejemplo: `ONANO Soporte`. Lo revisa Meta; si lo rechaza, el número
  queda limitado a 250 mensajes cada 24 h y puede llegar a desconectarse.
- **Categoría**: la que corresponda al negocio (servicio de soporte).
- **Identificador de la empresa**: el de la cuenta de Meta verificada.

Reglas que duelen si no se siguen:

- **Nunca "Use a display name only"**. Ese modo es para números de prueba
  (555) y **no sirve** para un número real.
- **Máximo 10 registros por número cada 72 horas.** Si se reintenta en bucle,
  Twilio responde con los errores `20249` / `133016` y hay que esperar.
- **Meta da de baja un remitente sin tráfico a los 30 días** (error `63051`).
  Con el CRM en uso real, el número recibe tráfico y no pasa.

---

## 3. Credenciales (dos cosas distintas, no se intercambian)

`Console → Account → API keys` → **Create Standard API Key**.

| Valor | Para qué | Dónde vive |
|---|---|---|
| `AC…` — **Account SID** | Identifica la cuenta | `TWILIO_ACCOUNT_SID` |
| `SK…` — **API Key SID** | Usuario de las llamadas salientes | `TWILIO_API_KEY` |
| **API Key Secret** | Contraseña de ese usuario | `TWILIO_API_SECRET` |
| **Auth Token** | Valida la firma de los webhooks | `TWILIO_AUTH_TOKEN` |

El **Auth Token** está en `Console → Account → General → Auth Token`. El
secret de la API Key y el Auth Token **se muestran una sola vez**: hay que
copiarlos en el momento.

Por qué dos credenciales y no una:

- El **Auth Token** solo se usa para **comparar firmas** de los webhooks. No
  sale de la API en ningún momento y no da acceso a la API REST.
- Las **API Keys** son las que hablan con la API REST (enviar mensajes,
  descargar media). Se pueden **revocar** y limitar por recurso, cosa que el
  Auth Token no permite. Por eso el envío usa las Keys y no el Auth Token.

> Las API Keys son lo que Twilio recomienda para producción: se pueden
> revocar y limitar por recurso. El Auth Token no da acceso a la API REST.

---

## 4. La URL pública del webhook

Twilio entrega los mensajes entrantes a una **URL pública**. Sin ella no hay
entrada; y la firma se valida contra esa URL exacta, así que la URL con la
que se registra el webhook y la que se configura en el servidor tienen que
ser **la misma cadena**.

La app espera dos rutas:

| Ruta | Qué recibe |
|---|---|
| `POST https://<host>/api/webhooks/twilio` | Mensajes entrantes |
| `POST https://<host>/api/webhooks/twilio/status` | Estados de entrega |

Cómo obtener `<host>`:

- **Para probar (túnel)**: `cloudflared tunnel --url http://localhost:3000`,
  `ngrok http 3000`, o `twilio` CLI. La URL cambia en cada arranque: hay que
  volver a registrarla en la consola.
- **Para producción (despliegue)**: un dominio propio con TLS. Es lo único que
  aguanta: la URL es fija y el certificado es válido.

`WEBHOOK_BASE_URL` en el servidor es **la raíz**, sin ruta: la app le añade
`/api/webhooks/twilio` y `/api/webhooks/twilio/status`.

---

## 5. Registrar los webhooks en la consola

`Console → Phone Numbers → +1 205 894 6147 → Configuration`:

- **A message comes in** → `https://<host>/api/webhooks/twilio` (POST).
- **Status callback** → `https://<host>/api/webhooks/twilio/status` (POST).

### Los overrides de reintento (recomendado)

Por defecto Twilio **reintenta una sola vez** y solo ante fallo de conexión
(`rc=1`, `rp=ct`). Para que también reintente ante un 5xx o un timeout
—que es el caso real de una caída de la API—, hay que añadir el fragmento:

```
https://<host>/api/webhooks/twilio#rc=3&rp=5xx,ct,rt
```

El fragmento **no forma parte de la firma**: la app lo ignora al validar, y
por eso puede ir ahí sin romper nada.

### El estado de entrega, opcional

El `Status callback` es lo que hace que el CRM marque un mensaje como
`delivered`, `read` o `failed`. Si no se registra, el envío sigue funcionando:
el mensaje queda en `queued` y no se reporta el estado.

---

## 6. Sandbox (solo para prototipar)

En la consola **legacy**, `Messaging → Try it Out → Sandbox` da un número
compartido (`+1 415 523 8886`) para probar la API sin registrar nada. El
cliente tiene que mandar el texto de activación `join <palabra clave>` al
número del sandbox.

Sirve para probar la **mecánica** del envío y del webhook. **No sirve** para
el número real: el sandbox expira a los 3 días y nunca se puede usar en
producción. El número de la sección 2 es el que vale.

---

## 7. Qué hay que entregar

Estos seis valores, en un mensaje o en un archivo **fuera del repo**:

```
TWILIO_ACCOUNT_SID=AC...
TWILIO_API_KEY=SK...
TWILIO_API_SECRET=...
TWILIO_AUTH_TOKEN=...
WEBHOOK_BASE_URL=https://<host>
```

`TWILIO_WHATSAPP_FROM=whatsapp:+12058946147` ya está puesto en
`apps/api/.env` (gitignored, 600) y no hay que cambiarlo.

> **Nunca** pegar un secreto en un chat de equipo, en un issue, en un commit
> ni en un log. Se pega en `apps/api/.env`, que está fuera de git.

---

## 8. Qué hace el servidor con eso

1. Escribe las variables en `apps/api/.env` (permisos 600).
2. Levanta la API y comprueba la firma: un webhook de prueba con la firma
   mal calculada tiene que responder **403**, y con la firma correcta
   **200**.
3. Manda un mensaje de prueba al número propio y comprueba que sale en el
   `MessageSid` y que el estado llega por el status callback.
4. Deja el resultado en la bitácora.

---

## 9. Errores que se ven en producción

El CRM **nombra** el fallo: cada motivo tiene su propio código, y el texto que
ve el agente dice la verdad sobre la causa. El error crudo de Twilio (código y
mensaje) queda además en el log del servidor, con el prefijo
`[whatsapp-outbound]`.

| Código de Twilio | Qué significa | Código del CRM | HTTP |
|---|---|---|---|
| `63016` | Fuera de la ventana de atención de 24 h: hace falta plantilla aprobada | `window_closed` | 409 |
| `8001`, `8005`, `20003` | La API Key no autentica | `twilio_unauthorized` | 503 |
| `21211`, `13126`, `21617` | El número no es un remitente de WhatsApp registrado | `sender_not_registered` | 502 |
| `21408`, `21610`, `21614` | El remitente no puede escribir a ese destinatario | `sender_not_allowed` | 502 |
| `22371`, `63051` | Límite de la cuenta, o Meta desactivó el remitente por falta de tráfico | `account_limit` | 502 |
| `20249` / `133016` | Demasiados registros del mismo número en 72 h | `send_failed` | 502 |
| — | Twilio no está configurado | `twilio_not_configured` | 503 |
| — | Cualquier otro rechazo | `send_failed` | 502 |

En los **webhooks** (entrada y estado) el idioma es otro: un `403` con
firma inválida quiere decir que `WEBHOOK_BASE_URL` no es la misma URL con la
que se registró el webhook, y un `503` quiere decir que falta
`TWILIO_AUTH_TOKEN` o `WEBHOOK_BASE_URL` en el entorno.

> El texto que se leía antes —"Revisa el estado del remitente y los límites de
> la cuenta"— es el mensaje de `send_failed`, el que sale cuando el fallo **no
> se pudo clasificar**. Antes era también el mensaje de una credencial
> inválida, y mandaba a investigar la consola de Twilio cuando el problema
> estaba en el par API Key/Secret.

### 9.1 · "actor doesn't have any assertions" (código 8001)

Este es el fallo de credenciales de Twilio, y **no** tiene nada que ver con el
remitente ni con los límites de la cuenta. Pasa cuando el par
`TWILIO_API_KEY` / `TWILIO_API_SECRET` no autentica.

Cómo se reconoce, sin adivinar:

- **En Twilio no hay ningún mensaje saliente.** El registro del mensaje se
  crea *después* de que Twilio acepte la llamada, así que un rechazo de
  credenciales deja la cuenta **sin rastro**: ni enviado, ni fallido, ni
  error. En la base del CRM, en cambio, la fila queda con
  `direction='out'`, `twilio_status='failed'` y `twilio_sid=NULL`.
- **La misma credencial falla en una lectura.** Con la API Key basta con
  pedir la cuenta para saber si vale:

  ```bash
  curl -u "$TWILIO_API_KEY:$TWILIO_API_SECRET" \
    "https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID.json"
  ```

  Un `200` quiere decir que la credencial sirve; un `401` con `8001` quiere
  decir que no. El `Auth Token` de la misma cuenta puede responder `200`
  mientras la API Key responde `401`: no es un problema de la cuenta.

**La causa casi siempre es una copia.** Twilio muestra el secreto de una API
Key **una sola vez**, al crearla. Si el secreto guardado no corresponde a la
clave, todo lo demás sigue pareciendo bien (la clave existe, la cuenta está
activa, el número recibe mensajes) y solo el envío falla.

La salida es crear una API Key nueva y volver a guardar el par completo:

```
TWILIO_API_KEY=SK...
TWILIO_API_SECRET=...
```

Las dos variables van juntas en `apps/api/.env` (fuera de git) y en las
variables de entorno de Vercel. El `Auth Token` no cambia: solo valida
firmas.

### 9.2 · Comprobar el estado del remitente

```bash
# El número y lo que puede hacer (SMS, WhatsApp).
curl -u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN" \
  "https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID/Addresses.json?PhoneNumber=%2B12058946147"

# Los últimos mensajes (con su código de error, si lo tuvieron).
curl -u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN" \
  "https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID/Messages.json?PageSize=10"
```

El `Auth Token` sirve aquí para leer; la API Key no siempre tiene permiso de
lectura, y eso no significa que esté rota para enviar.


## Inicio de conversación saliente

Configurar `TWILIO_START_TEMPLATE_SID` en el entorno **API** con el Content SID HX de una plantilla de texto fijo, sin variables ni contenido adicional, aprobada para WhatsApp en la cuenta Twilio. La aplicación comprueba el contenido y el estado de aprobación antes de mostrar y enviar la plantilla. No se habilita por defecto sin SID y no se crea ni solicita aprobación de plantillas automáticamente. El agente confirma que tiene autorización del destinatario para escribirle. Debe tomar el chat antes de enviarlo; la plantilla no abre por sí sola la ventana de 24 horas. No pegar texto libre en variables. Referencia: https://www.twilio.com/docs/api/errors/63016
