import nodemailer from 'nodemailer'
export const mailConfigured = () => !!(process.env.CRM_SMTP_HOST && process.env.CRM_SMTP_USER && process.env.CRM_SMTP_PASSWORD && process.env.CRM_MAIL_FROM)
export async function deliver(email: string, link: string) {
  if (!mailConfigured()) throw new Error('Private recovery mail not configured')
  const smtp = nodemailer.createTransport({ host: process.env.CRM_SMTP_HOST, port: 465, secure: true,
    auth: { user: process.env.CRM_SMTP_USER, pass: process.env.CRM_SMTP_PASSWORD }, connectionTimeout: 5000,
    greetingTimeout:5000, socketTimeout:10000, disableFileAccess: true, disableUrlAccess:true })
  await smtp.sendMail({ from: process.env.CRM_MAIL_FROM, to: {name:'',address:email}, subject:'Recupera tu acceso al CRM',
    text:'Abre este enlace para cambiar tu contraseña. Vence en 15 minutos. Si no lo solicitaste, ignora este correo.\n\n'+link })
}
