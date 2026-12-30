import { expect, test } from '@playwright/test'

test('envía PDF sin perder el borrador y descarga los adjuntos del chat', async ({ page }) => {
  const conversation = {
    id: 'chat-1', status: 'open', assigned_agent_id: 'operator', unread_count: 0, assignment_version: 1,
    contact: { name: 'Cliente de prueba', whatsapp_number: '+52000000000' },
  }
  const incoming = {
    id: 'message-1', conversation_id: conversation.id, direction: 'in', body: 'Adjuntos',
    media_urls: ['photo', 'video', 'document'], created_at: '2026-12-10T12:00:00.000Z',
  }
  const pdf = Buffer.from('%PDF-1.7\n%%EOF')
  const media = [
    { type: 'image/png', filename: 'adjunto-1.png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX/0AAAAASUVORK5CYII=', 'base64') },
    { type: 'video/mp4', filename: 'adjunto-2.mp4', body: Buffer.from('mp4 fixture') },
    { type: 'application/pdf', filename: 'adjunto-3.pdf', body: pdf },
  ]
  let submitted: { type: string; caption: FormDataEntryValue | null; filename: string; bytes: string } | undefined
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const match = /^\/api\/messages\/message-1\/media\/(\d)$/.exec(path)
    const asset = match ? media[Number(match[1])] : undefined
    if (asset) return route.fulfill({
      contentType: asset.type, body: asset.body,
      headers: { 'Content-Disposition': `attachment; filename="${asset.filename}"` },
    })
    if (path === '/api/conversations/chat-1/messages' && request.method() === 'POST') {
      const type = request.headers()['content-type'] ?? ''
      const form = await new Response(new Uint8Array(request.postDataBuffer()!), {
        headers: { 'Content-Type': type },
      }).formData()
      const file = form.get('file') as File
      submitted = { type, caption: form.get('body'), filename: file.name, bytes: await file.text() }
      return route.fulfill({ status: 201, json: { data: { ...incoming, id: 'sent-1', direction: 'out', body: 'Archivo multimedia', media_urls: [] } } })
    }
    return route.fulfill({ json: { data: path === '/api/me'
      ? { id: 'operator', display_name: 'Operador', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read', 'conversation.assign'] }
      : path === '/api/conversations' ? [conversation]
      : path === '/api/conversations/chat-1' ? { conversation, messages: [incoming] } : [] } })
  })

  await page.goto('/inbox/chat-1')
  await expect(page.getByRole('img', { name: 'Imagen de la conversación' })).toBeVisible()
  await expect(page.locator('video')).toHaveCount(1)
  await expect(page.getByText('Documento PDF', { exact: true })).toBeVisible()
  for (const { filename } of media) {
    const event = page.waitForEvent('download')
    await page.getByRole('link', { name: `Descargar ${filename}`, exact: true }).click()
    const file = await event
    expect(file.suggestedFilename()).toBe(filename)
    expect(await file.failure()).toBeNull()
  }
  const composer = page.getByRole('textbox', { name: 'Escribe tu respuesta' })
  await composer.fill('Conserva este borrador')
  const input = page.locator('input[type=file]')
  await expect(input).toHaveAttribute('accept', /application\/pdf/)
  const dropZone = page.locator('[data-chat-drop-target]')
  const dropped = await page.evaluateHandle((bytes) => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(bytes)], 'guia.pdf', { type: 'application/pdf' }))
    return data
  }, Array.from(pdf))
  await dropZone.dispatchEvent('dragenter', { dataTransfer: dropped })
  await expect(page.getByText('Suelta el archivo para adjuntarlo')).toBeVisible()
  await dropZone.dispatchEvent('drop', { dataTransfer: dropped })
  await expect(page.getByText('guia.pdf', { exact: true })).toBeVisible()
  expect(submitted).toBeUndefined()
  await page.getByRole('button', { name: 'Quitar' }).click()
  await expect(page.getByText('guia.pdf', { exact: true })).toHaveCount(0)
  const invalid = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(['text'], 'invalid.txt', { type: 'text/plain' }))
    return data
  })
  await dropZone.dispatchEvent('drop', { dataTransfer: invalid })
  await expect(page.getByText('Formato no admitido. Elige una imagen, video, audio o PDF.')).toBeVisible()
  expect(submitted).toBeUndefined()
  await dropZone.dispatchEvent('drop', { dataTransfer: dropped })
  await expect(page.getByText('guia.pdf', { exact: true })).toBeVisible()
  expect(submitted).toBeUndefined()
  await page.getByRole('button', { name: 'Enviar PDF', exact: true }).click()
  await expect.poll(() => submitted).toMatchObject({
    type: expect.stringMatching(/^multipart\/form-data/),
    caption: '', filename: 'guia.pdf', bytes: pdf.toString(),
  })
  await expect(page.getByRole('button', { name: 'Enviar PDF', exact: true })).toHaveCount(0)
  await expect(composer).toHaveValue('Conserva este borrador')
  await input.setInputFiles({ name: 'selector.pdf', mimeType: 'application/pdf', buffer: pdf })
  await expect(page.getByText('selector.pdf', { exact: true })).toBeVisible()
})
